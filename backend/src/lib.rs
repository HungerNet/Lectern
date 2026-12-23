use serde::{Deserialize, Serialize};
use shared::{
    State,
    extensions::{
        Extension, ExtensionPermissionsBuilder, ExtensionRouteBuilder,
        settings::{
            ExtensionSettings, ExtensionSettingsDeserializer, SettingsDeserializeExt,
            SettingsDeserializer, SettingsSerializeExt, SettingsSerializer,
        },
    },
    models::server::{ApiServer, Server},
    permissions::PermissionGroup,
};
use std::sync::Arc;
use utoipa::ToSchema;

mod archive;
mod edit;
mod events;
mod files;
mod limits;
mod mask;
mod parser;
mod reader;
mod routes;
mod search;

pub const PACKAGE_NAME: &str = "dev.hungernet.lectern";

pub const PERMISSION_READ: &str = "logs.read";
pub const PERMISSION_READ_IPS: &str = "logs.read-ips";
pub const PERMISSION_DOWNLOAD: &str = "logs.download";
pub const PERMISSION_DELETE: &str = "logs.delete";
pub const PERMISSION_EDIT: &str = "logs.edit";

/// The egg feature that makes the panel offer Minecraft's EULA prompt.
const MINECRAFT_FEATURE: &str = "eula";

#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(default)]
pub struct LecternSettings {
    /// Eggs that show logs although they were not recognized as Minecraft.
    pub included_eggs: Vec<uuid::Uuid>,
    /// Eggs that never show logs. Wins over `included_eggs`.
    pub excluded_eggs: Vec<uuid::Uuid>,
}

impl LecternSettings {
    fn allows(&self, egg: uuid::Uuid, features: &[compact_str::CompactString]) -> bool {
        !self.excluded_eggs.contains(&egg)
            && (self.included_eggs.contains(&egg)
                || features.iter().any(|feature| feature == MINECRAFT_FEATURE))
    }
}

struct LecternSettingsDeserializer;

#[async_trait::async_trait]
impl SettingsSerializeExt for LecternSettings {
    async fn serialize(
        &self,
        serializer: SettingsSerializer,
    ) -> Result<SettingsSerializer, anyhow::Error> {
        Ok(serializer.write_serde_setting("config", self)?)
    }
}

#[async_trait::async_trait]
impl SettingsDeserializeExt for LecternSettingsDeserializer {
    async fn deserialize_boxed(
        &self,
        deserializer: SettingsDeserializer<'_>,
    ) -> Result<ExtensionSettings, anyhow::Error> {
        // Settings that fail to deserialize would leave the settings page unable to repair them.
        let settings = deserializer
            .read_raw_setting("config")
            .map(|raw| {
                serde_json::from_str::<LecternSettings>(raw).unwrap_or_else(|error| {
                    tracing::error!("stored Lectern settings are unreadable, resetting: {error}");
                    LecternSettings::default()
                })
            })
            .unwrap_or_default();

        Ok(Box::new(settings))
    }
}

pub async fn is_available(state: &State, server: &Server) -> bool {
    let settings = state
        .settings
        .get_as(|settings| {
            settings
                .get_extension_settings::<LecternSettings>(PACKAGE_NAME)
                .cloned()
        })
        .await
        .flatten()
        .unwrap_or_else(|error| {
            tracing::error!("failed to load Lectern settings: {error:#}");
            LecternSettings::default()
        });

    settings.allows(server.egg.uuid, &server.egg.features)
}

/// Tells the frontend whether to show the page for a server.
#[derive(Serialize, ToSchema)]
struct ServerExtension {
    lectern: ServerFlags,
}

#[derive(Serialize, ToSchema)]
struct ServerFlags {
    enabled: bool,
}

#[derive(Default)]
pub struct ExtensionStruct;

#[async_trait::async_trait]
impl Extension for ExtensionStruct {
    async fn initialize(&mut self, _state: State) {
        ApiServer::extend(
            |server, state| Box::pin(async move { Ok(is_available(state, server).await) }),
            |_, enabled, _| ServerExtension {
                lectern: ServerFlags { enabled },
            },
        );
    }

    async fn initialize_router(
        &mut self,
        _state: State,
        builder: ExtensionRouteBuilder,
    ) -> ExtensionRouteBuilder {
        builder
            .add_client_server_api_router(routes::server_router)
            .add_admin_api_router(routes::admin_router)
    }

    async fn initialize_permissions(
        &mut self,
        _state: State,
        builder: ExtensionPermissionsBuilder,
    ) -> ExtensionPermissionsBuilder {
        builder.add_server_permission_group(
            "logs",
            PermissionGroup {
                description: "Permissions that control access to this server's Minecraft logs. None of them require file permissions.",
                permissions: indexmap::IndexMap::from([
                    (
                        "read",
                        "Allows viewing and searching Minecraft logs and crash reports. Player IP addresses stay hidden.",
                    ),
                    (
                        "read-ips",
                        "Allows seeing player IP addresses in Minecraft logs.",
                    ),
                    (
                        "download",
                        "Allows downloading Minecraft logs and crash reports.",
                    ),
                    (
                        "delete",
                        "Allows deleting Minecraft logs and crash reports.",
                    ),
                    (
                        "edit",
                        "Allows changing and deleting single lines of Minecraft logs and crash reports.",
                    ),
                ]),
            },
        )
    }

    async fn settings_deserializer(&self, _state: State) -> ExtensionSettingsDeserializer {
        Arc::new(LecternSettingsDeserializer)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_minecraft_and_applies_overrides() {
        let (minecraft, other) = (uuid::Uuid::from_u128(1), uuid::Uuid::from_u128(2));
        let eula = [compact_str::CompactString::from("eula")];

        let mut settings = LecternSettings::default();
        assert!(settings.allows(minecraft, &eula));
        assert!(!settings.allows(other, &[]));

        settings.included_eggs = vec![other];
        settings.excluded_eggs = vec![minecraft];
        assert!(!settings.allows(minecraft, &eula));
        assert!(settings.allows(other, &[]));

        settings.included_eggs.push(minecraft);
        assert!(!settings.allows(minecraft, &eula));
    }
}
