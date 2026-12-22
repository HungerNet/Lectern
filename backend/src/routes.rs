use crate::{
    LecternSettings, PACKAGE_NAME, PERMISSION_DELETE, PERMISSION_DOWNLOAD, PERMISSION_EDIT,
    PERMISSION_READ, PERMISSION_READ_IPS, archive,
    edit::{self, LineRange, Undo},
    files::{DIRECTORIES, LogKind, LogPath},
    is_available, mask,
    parser::{self, Assembler, Entry},
    reader::{self, Anchor, Line, LineReader},
    search::{self, FileMatches, Matcher, SearchFilter},
};
use axum::{
    Json,
    body::Body,
    extract::Query,
    http::StatusCode,
    routing::{get, post},
};
use futures_util::{StreamExt, TryStreamExt};
use serde::{Deserialize, Serialize};
use shared::{
    ApiError, GetState, State,
    models::{
        server::{GetServer, GetServerActivityLogger, Server},
        user::{GetPermissionManager, PermissionManager},
    },
    response::{ApiResponse, ApiResponseResult},
};
use std::{
    borrow::Cow,
    collections::HashMap,
    hash::{DefaultHasher, Hash, Hasher},
    io::Write,
    ops::Range,
    sync::LazyLock,
    time::{Duration, Instant},
};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, BufReader};
use tokio_util::io::{ReaderStream, StreamReader, SyncIoBridge};
use utoipa_axum::router::OpenApiRouter;
use wings_api::client::{ApiHttpError, AsyncRequestReader, WingsClient};

/// The most log text sent at once. Anything bigger is cut to its end, or to the lines around the
/// requested one.
const MAX_VIEW_BYTES: usize = 8 * 1024 * 1024;
/// How far a compressed log may expand before the extension stops reading it.
const MAX_SCAN_BYTES: u64 = 512 * 1024 * 1024;
/// Wings rereads a log from its start to follow it, and refuses to beyond 64 MiB.
const MAX_LIVE_BYTES: u64 = 60 * 1024 * 1024;
const MAX_TAIL_LINES: u64 = 5_000;
const BUFFER_BYTES: usize = 64 * 1024;
const MAX_STARTS: usize = 20;
/// A log names its start within its first lines, so there is no need to read further.
const MAX_START_BYTES: u64 = 16 * 1024;

/// The most logs that are downloaded or deleted at once.
const MAX_SELECTED: usize = 1_000;

/// Bounds how many archives are packed at once across the whole panel.
static ARCHIVE_PERMITS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);

/// The largest log whose lines can be changed, because all of it is held in memory.
const MAX_EDIT_BYTES: usize = 64 * 1024 * 1024;
/// The most text that is changed at once, old and new.
const MAX_CHANGE_BYTES: usize = 1024 * 1024;
const MAX_CHANGED_RANGES: usize = 10_000;
/// How long a node may take to read or write a log that is changed.
const EDIT_TIMEOUT: Duration = Duration::from_secs(60);

/// Bounds how many logs are held in memory to change them across the whole panel.
static EDIT_PERMITS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);

/// Bounds how many logs are searched or opened for their start at once across the whole panel.
static SEARCH_PERMITS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(8);

pub fn server_router(router: OpenApiRouter<State>) -> OpenApiRouter<State> {
    router
        .route("/lectern/files", get(list_files))
        .route("/lectern/starts", post(read_starts))
        .route("/lectern/content", get(read_content))
        .route("/lectern/tail", get(read_tail))
        .route("/lectern/search", post(search_files))
        .route("/lectern/download", get(download_file).post(download_files))
        .route("/lectern/delete", post(delete_files))
        .route("/lectern/restore", post(restore_files))
        .route("/lectern/lines", post(read_lines))
        .route("/lectern/edit", post(edit_lines))
        .route("/lectern/undo-edit", post(undo_edit))
}

pub fn admin_router(router: OpenApiRouter<State>) -> OpenApiRouter<State> {
    router.route(
        "/extensions/dev.hungernet.lectern/settings",
        get(get_settings).put(update_settings),
    )
}

/// A server whose logs the user may read.
struct LogAccess {
    server: Server,
    client: WingsClient,
    mask_addresses: bool,
}

impl LogAccess {
    async fn new(
        state: &State,
        permissions: &PermissionManager,
        server: GetServer,
    ) -> Result<Self, ApiResponse> {
        permissions.has_server_permission(PERMISSION_READ)?;
        if !is_available(state, &server.0).await {
            return Err(not_found("logs are not available for this server"));
        }

        Ok(Self {
            client: server
                .0
                .node
                .fetch_cached(&state.database)
                .await?
                .api_client(&state.database)
                .await?,
            mask_addresses: permissions
                .has_server_permission(PERMISSION_READ_IPS)
                .is_err(),
            server: server.0,
        })
    }

    /// Checks a path from the client. Log permissions replace file permissions, but files hidden
    /// from this subuser specifically stay hidden.
    fn resolve(&mut self, path: &str) -> Result<LogPath, ApiResponse> {
        LogPath::parse(path)
            .filter(|log| !self.server.is_ignored(log.path(), false))
            .ok_or_else(|| not_found("log not found"))
    }

    /// Checks the paths of several logs that the user selected.
    fn resolve_selected(&mut self, paths: &[String]) -> Result<Vec<LogPath>, ApiResponse> {
        if paths.is_empty() || paths.len() > MAX_SELECTED {
            return Err(ApiResponse::error("select between 1 and 1,000 logs"));
        }
        let mut logs = Vec::<LogPath>::with_capacity(paths.len());
        for path in paths {
            let log = self.resolve(path)?;
            if !logs.contains(&log) {
                logs.push(log);
            }
        }

        Ok(logs)
    }

    async fn size(&self, log: &LogPath) -> Result<u64, ApiResponse> {
        let stat = self
            .client
            .post_servers_server_files_stat(
                self.server.uuid,
                &wings_api::servers_server_files_stat::post::RequestBody {
                    root: log.directory.into(),
                    files: vec![log.name.as_str().into()],
                },
            )
            .await
            .map_err(wings_error)?;

        stat.entries
            .first()
            .filter(|entry| entry.file)
            .map(|entry| entry.size)
            .ok_or_else(|| not_found("log not found"))
    }

    /// Opens a log. Wings decompresses it on the way.
    async fn open(
        &self,
        log: &LogPath,
    ) -> Result<impl AsyncRead + Send + Unpin + 'static, ApiHttpError> {
        self.client
            .get_servers_server_files_contents(
                self.server.uuid,
                &wings_api::servers_server_files_contents::get::Query {
                    file: Some(log.path().into()),
                    ignored: self.server.subuser_ignored_files.clone(),
                    ..Default::default()
                },
            )
            .await
    }

    fn assembler(&self, log: &LogPath) -> Assembler {
        Assembler::new(log.kind == LogKind::Crash, self.mask_addresses)
    }

    /// The server goes on writing where it was, whatever happens to its log meanwhile.
    async fn check_not_in_use(&self, logs: &[LogPath]) -> Result<(), ApiResponse> {
        if !logs.iter().any(LogPath::is_written_to) {
            return Ok(());
        }

        let server = self
            .client
            .get_servers_server(self.server.uuid)
            .await
            .map_err(wings_error)?;
        if !matches!(server.state, wings_api::ServerState::Offline) {
            return Err(conflict("the server is writing to this log, stop it first"));
        }

        Ok(())
    }

    async fn read_whole(&self, log: &LogPath) -> Result<Vec<u8>, ApiResponse> {
        let content = in_time(async {
            // Also makes sure that this is a file and not a link to one.
            self.size(log).await?;
            let mut content = Vec::new();
            self.open(log)
                .await
                .map_err(wings_error)?
                .take(MAX_EDIT_BYTES as u64 + 1)
                .read_to_end(&mut content)
                .await
                .map_err(anyhow::Error::from)?;
            Ok(content)
        })
        .await?;
        if content.len() > MAX_EDIT_BYTES {
            return Err(too_large(
                "this log is too large to change, the limit is 64 MiB",
            ));
        }

        Ok(content)
    }

    async fn write(
        &self,
        log: &LogPath,
        user: uuid::Uuid,
        content: Vec<u8>,
    ) -> Result<(), ApiResponse> {
        // Wings decompresses logs when it reads them, but writes what it gets.
        let content = if log.name.ends_with(".gz") {
            tokio::task::spawn_blocking(move || {
                let mut encoder =
                    flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
                encoder.write_all(&content)?;
                encoder.finish()
            })
            .await
            .map_err(anyhow::Error::from)?
            .map_err(anyhow::Error::from)?
        } else {
            content
        };

        in_time(async {
            self.client
                .post_servers_server_files_write(
                    self.server.uuid,
                    AsyncRequestReader::new(std::io::Cursor::new(content)),
                    &wings_api::servers_server_files_write::post::Query {
                        file: Some(log.path().into()),
                        user: Some(user),
                        ignored: self.server.subuser_ignored_files.clone(),
                        ..Default::default()
                    },
                )
                .await
                .map_err(wings_error)?;
            Ok(())
        })
        .await
    }

    /// Replaces the content of a log. Wings empties a log before it writes to it, so the old
    /// content is put back if that fails.
    async fn overwrite(
        &self,
        log: &LogPath,
        user: uuid::Uuid,
        old: Vec<u8>,
        new: Vec<u8>,
    ) -> Result<(), ApiResponse> {
        let result = self.write(log, user, new).await;
        if result.is_err() && self.write(log, user, old).await.is_err() {
            tracing::error!(
                server = %self.server.uuid,
                file = log.path(),
                "failed to change a log and to put its old content back"
            );
        }

        result
    }
}

/// Keeps a node that hangs from blocking all other changes.
async fn in_time<T>(work: impl Future<Output = Result<T, ApiResponse>>) -> Result<T, ApiResponse> {
    tokio::time::timeout(EDIT_TIMEOUT, work)
        .await
        .unwrap_or_else(|_| {
            Err(ApiResponse::error("the node took too long to answer")
                .with_status(StatusCode::GATEWAY_TIMEOUT))
        })
}

fn not_found(message: &str) -> ApiResponse {
    ApiResponse::error(message).with_status(StatusCode::NOT_FOUND)
}

fn conflict(message: &str) -> ApiResponse {
    ApiResponse::error(message).with_status(StatusCode::CONFLICT)
}

fn too_large(message: &str) -> ApiResponse {
    ApiResponse::error(message).with_status(StatusCode::PAYLOAD_TOO_LARGE)
}

fn wings_error(error: ApiHttpError) -> ApiResponse {
    match error {
        ApiHttpError::Http(
            status @ (StatusCode::NOT_FOUND
            | StatusCode::EXPECTATION_FAILED
            | StatusCode::PAYLOAD_TOO_LARGE),
            error,
        ) => ApiResponse::new_serialized(ApiError::new_wings_value(error)).with_status(status),
        error => anyhow::Error::from(error).into(),
    }
}

/// Reopening a log or continuing a search is not worth another line in the activity log.
fn is_repeated(activity: impl Hash) -> bool {
    const WINDOW: Duration = Duration::from_secs(10 * 60);
    static RECENT: LazyLock<parking_lot::Mutex<HashMap<u64, Instant>>> =
        LazyLock::new(Default::default);

    let mut hasher = DefaultHasher::new();
    activity.hash(&mut hasher);
    let now = Instant::now();
    let mut recent = RECENT.lock();
    recent.retain(|_, logged| now.duration_since(*logged) < WINDOW);

    recent.insert(hasher.finish(), now).is_some()
}

#[derive(Serialize)]
struct LogFile {
    path: String,
    name: String,
    kind: LogKind,
    date: Option<chrono::NaiveDate>,
    index: u32,
    size: u64,
    modified: chrono::DateTime<chrono::Utc>,
}

async fn list_files(
    state: GetState,
    permissions: GetPermissionManager,
    server: GetServer,
) -> ApiResponseResult {
    let access = LogAccess::new(&state, &permissions, server).await?;
    let access = &access;

    let directories = DIRECTORIES.map(|directory| async move {
        let list = access
            .client
            .get_servers_server_files_list(
                access.server.uuid,
                &wings_api::servers_server_files_list::get::Query {
                    directory: Some(directory.into()),
                    ignored: access.server.subuser_ignored_files.clone(),
                    ..Default::default()
                },
            )
            .await;

        match list {
            Ok(list) => Ok((directory, list.entries)),
            // A new server has no logs yet, and most servers never write a crash report.
            Err(ApiHttpError::Http(StatusCode::NOT_FOUND | StatusCode::EXPECTATION_FAILED, _)) => {
                Ok((directory, Vec::new()))
            }
            Err(error) => Err(wings_error(error)),
        }
    });

    let mut files = Vec::new();
    for (directory, entries) in futures_util::future::try_join_all(directories).await? {
        files.extend(
            entries
                .into_iter()
                .filter(|entry| entry.file)
                .filter_map(|entry| {
                    let log = LogPath::in_directory(directory, &entry.name)?;
                    let (date, index) = log.date();

                    Some(LogFile {
                        path: log.path(),
                        kind: log.kind,
                        date,
                        index,
                        size: entry.size,
                        modified: entry.modified.to_utc(),
                        name: log.name,
                    })
                }),
        );
    }
    files.sort_by_cached_key(|file| {
        std::cmp::Reverse((
            file.kind == LogKind::Latest,
            file.date.unwrap_or_else(|| file.modified.date_naive()),
            file.index,
            file.modified,
        ))
    });

    #[derive(Serialize)]
    struct Response {
        files: Vec<LogFile>,
    }

    ApiResponse::new_serialized(Response { files }).ok()
}

/// A position in a log that is still being written.
#[derive(Debug, PartialEq, Deserialize, Serialize)]
struct Cursor {
    /// The last complete line that was read, or 0 for an empty log.
    line: u64,
    /// Identifies the text of that line, to notice when the log was replaced by a new one.
    check: String,
}

impl Cursor {
    fn new(last: Option<&Line>) -> Self {
        Self {
            line: last.map_or(0, |line| line.number),
            check: last.map(|line| Self::check(&line.text)).unwrap_or_default(),
        }
    }

    /// Always computed without addresses, which could otherwise be guessed from it.
    fn check(text: &str) -> String {
        let mut hasher = DefaultHasher::new();
        mask::mask_addresses(&parser::strip_colors(text)).hash(&mut hasher);
        format!("{:016x}", hasher.finish())
    }
}

#[derive(Deserialize)]
struct ContentQuery {
    file: String,
    line: Option<u64>,
}

async fn read_content(
    state: GetState,
    permissions: GetPermissionManager,
    server: GetServer,
    activity_logger: GetServerActivityLogger,
    Query(query): Query<ContentQuery>,
) -> ApiResponseResult {
    let mut access = LogAccess::new(&state, &permissions, server).await?;
    let log = access.resolve(&query.file)?;
    let size = access.size(&log).await?;
    let contents = access.open(&log).await.map_err(wings_error)?;

    let mut reader = LineReader::new(
        BufReader::with_capacity(BUFFER_BYTES, contents),
        MAX_SCAN_BYTES,
    );
    let anchor = query.line.map_or(Anchor::End, Anchor::Line);
    let mut window = reader::read_window(&mut reader, anchor, MAX_VIEW_BYTES)
        .await
        .map_err(anyhow::Error::from)?;

    // The server may still be writing the last line, so leave it for the next update.
    if log.kind == LogKind::Latest && !window.cut_end {
        window.lines.pop_if(|line| !line.complete);
    }
    let is_live = log.kind == LogKind::Latest && !window.cut_end && size <= MAX_LIVE_BYTES;
    let cursor = is_live.then(|| Cursor::new(window.lines.last()));
    let (_, entries) = parser::parse_lines(
        &window.lines,
        log.kind == LogKind::Crash,
        access.mask_addresses,
        false,
    );

    if !is_repeated((
        "read",
        access.server.uuid,
        permissions.user_uuid(),
        log.path(),
    )) {
        activity_logger
            .log(
                "server:logs.read",
                serde_json::json!({ "file": log.path() }),
            )
            .await;
    }

    #[derive(Serialize)]
    struct Response {
        entries: Vec<Entry>,
        cut_start: bool,
        cut_end: bool,
        size: u64,
        /// Where to continue from, for a log that can be followed.
        cursor: Option<Cursor>,
    }

    ApiResponse::new_serialized(Response {
        entries,
        cut_start: window.cut_start,
        cut_end: window.cut_end,
        size,
        cursor,
    })
    .ok()
}

#[derive(Deserialize)]
struct TailQuery {
    file: String,
    line: u64,
    check: String,
    size: u64,
}

#[derive(Default, Serialize)]
struct TailResponse {
    /// The log was replaced, so the client has to load it again.
    reset: bool,
    /// Lines that belong to the last entry the client has.
    continuation: Vec<String>,
    entries: Vec<Entry>,
    size: u64,
    cursor: Option<Cursor>,
    /// Whether more lines are already waiting.
    more: bool,
}

async fn read_tail(
    state: GetState,
    permissions: GetPermissionManager,
    server: GetServer,
    Query(query): Query<TailQuery>,
) -> ApiResponseResult {
    let mut access = LogAccess::new(&state, &permissions, server).await?;
    let log = access.resolve(&query.file)?;
    if log.kind != LogKind::Latest {
        return ApiResponse::error("only the current log can be followed").ok();
    }

    let size = access.size(&log).await?;
    let cursor = Cursor {
        line: query.line,
        check: query.check,
    };
    let reset = |size| {
        ApiResponse::new_serialized(TailResponse {
            reset: true,
            size,
            ..Default::default()
        })
        .ok()
    };

    if size == query.size {
        return ApiResponse::new_serialized(TailResponse {
            size,
            cursor: Some(cursor),
            ..Default::default()
        })
        .ok();
    }
    if size < query.size || size > MAX_LIVE_BYTES {
        return reset(size);
    }

    let start = cursor.line.max(1);
    let lines = access
        .client
        .get_servers_server_files_lines(
            access.server.uuid,
            &wings_api::servers_server_files_lines::get::Query {
                file: Some(log.path().into()),
                start_line: Some(start),
                end_line: Some(start.saturating_add(MAX_TAIL_LINES)),
                ignored: access.server.subuser_ignored_files.clone(),
                ..Default::default()
            },
        )
        .await;
    let (content, eof) = match lines {
        Ok(lines) => (lines.content, lines.eof),
        // Too much was written at once, or the new lines are not UTF-8. A full read handles both.
        Err(ApiHttpError::Http(
            StatusCode::PAYLOAD_TOO_LARGE | StatusCode::EXPECTATION_FAILED,
            _,
        )) => return reset(size),
        Err(error) => return Err(wings_error(error)),
    };

    let mut lines = read_tail_lines(&content, start);
    if cursor.line > 0 {
        if lines.is_empty() || Cursor::check(&lines[0].text) != cursor.check {
            return reset(size);
        }
        lines.remove(0);
    }

    let next = if lines.is_empty() {
        cursor
    } else {
        Cursor::new(lines.last())
    };
    let (continuation, entries) = parser::parse_lines(
        &lines,
        false,
        access.mask_addresses,
        next.line > 0 && query.line > 0,
    );

    ApiResponse::new_serialized(TailResponse {
        reset: false,
        continuation,
        entries,
        // An unchanged size skips the next read, so only report it once everything was read.
        size: if eof { size } else { 0 },
        cursor: Some(next),
        more: !eof,
    })
    .ok()
}

/// Splits what Wings returned into lines, leaving out one that is still being written.
fn read_tail_lines(content: &str, start: u64) -> Vec<Line> {
    content
        .split_inclusive('\n')
        .zip(start..)
        .filter_map(|(text, number)| {
            let text = text.strip_suffix('\n')?;
            Some(Line {
                number,
                text: text.strip_suffix('\r').unwrap_or(text).to_owned(),
                complete: true,
            })
        })
        .collect()
}

#[derive(Deserialize)]
struct StartsPayload {
    files: Vec<String>,
}

/// Reads when logs begin, which only the logs themselves say. Their modification time is when they
/// were archived, and is in the time zone of the user instead of the server.
async fn read_starts(
    state: GetState,
    permissions: GetPermissionManager,
    server: GetServer,
    shared::Payload(payload): shared::Payload<StartsPayload>,
) -> ApiResponseResult {
    let mut access = LogAccess::new(&state, &permissions, server).await?;
    if payload.files.is_empty() || payload.files.len() > MAX_STARTS {
        return ApiResponse::error("ask for between 1 and 20 logs at a time").ok();
    }
    let logs = payload
        .files
        .iter()
        .map(|file| access.resolve(file))
        .collect::<Result<Vec<_>, _>>()?;

    let access = &access;
    let starts: Vec<Option<String>> = futures_util::stream::iter(logs)
        .map(|log| async move {
            let _permit = SEARCH_PERMITS.acquire().await;
            let contents = access.open(&log).await.ok()?;
            let mut reader = LineReader::new(BufReader::new(contents), MAX_START_BYTES);

            while let Ok(Some(line)) = reader.next_line().await {
                if let Some(time) = parser::time_of(&line) {
                    return Some(time);
                }
            }
            None
        })
        .buffered(4)
        .collect()
        .await;

    #[derive(Serialize)]
    struct Response {
        starts: Vec<Option<String>>,
    }

    ApiResponse::new_serialized(Response { starts }).ok()
}

#[derive(Deserialize)]
struct SearchPayload {
    files: Vec<String>,
    #[serde(flatten)]
    filter: SearchFilter,
}

async fn search_files(
    state: GetState,
    permissions: GetPermissionManager,
    server: GetServer,
    activity_logger: GetServerActivityLogger,
    shared::Payload(payload): shared::Payload<SearchPayload>,
) -> ApiResponseResult {
    let mut access = LogAccess::new(&state, &permissions, server).await?;
    if payload.files.is_empty() || payload.files.len() > search::MAX_FILES {
        return ApiResponse::error("search between 1 and 8 logs at a time").ok();
    }
    let matcher = Matcher::new(&payload.filter).map_err(ApiResponse::error)?;
    let logs = payload
        .files
        .iter()
        .map(|file| access.resolve(file))
        .collect::<Result<Vec<_>, _>>()?;

    let filter = &payload.filter;
    if !is_repeated((
        "search",
        access.server.uuid,
        permissions.user_uuid(),
        (
            &filter.query,
            &filter.player,
            &filter.levels,
            &filter.events,
        ),
    )) {
        activity_logger
            .log(
                "server:logs.search",
                serde_json::json!({ "query": filter.query, "player": filter.player }),
            )
            .await;
    }

    let (access, matcher) = (&access, &matcher);
    let results: Vec<FileMatches> = futures_util::stream::iter(logs)
        .map(|log| async move {
            let _permit = SEARCH_PERMITS.acquire().await;
            let path = log.path();

            match access.open(&log).await {
                Ok(contents) => {
                    let reader = LineReader::new(
                        BufReader::with_capacity(BUFFER_BYTES, contents),
                        MAX_SCAN_BYTES,
                    );
                    search::search_log(path, reader, access.assembler(&log), matcher).await
                }
                // One log that was rotated away should not end the search.
                Err(error) => {
                    tracing::debug!(file = path, "failed to search log: {error:?}");
                    FileMatches {
                        file: path,
                        incomplete: true,
                        ..Default::default()
                    }
                }
            }
        })
        .buffered(4)
        .collect()
        .await;

    #[derive(Serialize)]
    struct Response {
        results: Vec<FileMatches>,
    }

    ApiResponse::new_serialized(Response { results }).ok()
}

#[derive(Deserialize)]
struct DownloadQuery {
    file: String,
}

async fn download_file(
    state: GetState,
    permissions: GetPermissionManager,
    server: GetServer,
    activity_logger: GetServerActivityLogger,
    Query(query): Query<DownloadQuery>,
) -> ApiResponseResult {
    permissions.has_server_permission(PERMISSION_DOWNLOAD)?;
    let mut access = LogAccess::new(&state, &permissions, server).await?;
    let log = access.resolve(&query.file)?;
    let contents = access.open(&log).await.map_err(wings_error)?;

    activity_logger
        .log(
            "server:logs.download",
            serde_json::json!({ "file": log.path() }),
        )
        .await;

    let response = if access.mask_addresses {
        ApiResponse::new(Body::from_stream(masked_stream(contents)))
    } else {
        ApiResponse::new_stream(contents)
    };

    response
        .with_header("Content-Type", "text/plain; charset=utf-8")
        .with_header("Content-Disposition", "attachment")
        .with_header("Content-Security-Policy", "sandbox")
        .with_header("X-Content-Type-Options", "nosniff")
        .ok()
}

#[derive(Deserialize)]
struct SelectedPayload {
    files: Vec<String>,
}

/// Sends several logs as one ZIP archive, which is packed while it is sent.
async fn download_files(
    state: GetState,
    permissions: GetPermissionManager,
    server: GetServer,
    activity_logger: GetServerActivityLogger,
    shared::Payload(payload): shared::Payload<SelectedPayload>,
) -> ApiResponseResult {
    permissions.has_server_permission(PERMISSION_DOWNLOAD)?;
    let mut access = LogAccess::new(&state, &permissions, server).await?;
    let logs = access.resolve_selected(&payload.files)?;

    // Once the archive is on its way, a log that is gone could only end it early.
    let stat = access
        .client
        .post_servers_server_files_stat(
            access.server.uuid,
            &wings_api::servers_server_files_stat::post::RequestBody {
                root: "/".into(),
                files: logs.iter().map(|log| log.path().into()).collect(),
            },
        )
        .await
        .map_err(wings_error)?;
    if stat.entries.iter().filter(|entry| entry.file).count() < logs.len() {
        return Err(not_found("some of these logs no longer exist"));
    }

    let paths: Vec<_> = logs.iter().map(LogPath::path).collect();
    activity_logger
        .log(
            "server:logs.download",
            serde_json::json!({ "files": paths }),
        )
        .await;

    let modified = stat.entries.into_iter().map(|entry| entry.modified);
    let logs: Vec<_> = logs.into_iter().zip(modified).collect();
    let permit = ARCHIVE_PERMITS.acquire().await;
    let runtime = tokio::runtime::Handle::current();
    let (reader, writer) = tokio::io::duplex(BUFFER_BYTES);
    let (complete, completed) = tokio::sync::oneshot::channel();

    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let writer = SyncIoBridge::new_with_handle(writer, runtime.clone());
        let packed = archive::pack(writer, logs, |log| {
            let contents = runtime.block_on(access.open(log))?;
            let contents: Box<dyn AsyncRead + Send + Unpin> = if access.mask_addresses {
                let stream = masked_stream(contents).map_ok(std::io::Cursor::new);
                Box::new(StreamReader::new(Box::pin(stream)))
            } else {
                Box::new(contents)
            };

            Ok(SyncIoBridge::new_with_handle(contents, runtime.clone()))
        });

        match packed {
            Ok(()) => _ = complete.send(()),
            Err(error) => tracing::debug!("failed to pack logs: {error:?}"),
        }
    });

    // Ends the response with an error if a log is missing, so that the download fails as well.
    let end = futures_util::stream::once(async {
        completed
            .await
            .map(|()| Default::default())
            .map_err(std::io::Error::other)
    });

    ApiResponse::new(Body::from_stream(ReaderStream::new(reader).chain(end)))
        .with_header("Content-Type", "application/zip")
        .with_header("Content-Disposition", "attachment")
        .with_header("X-Content-Type-Options", "nosniff")
        .ok()
}

#[derive(Deserialize)]
struct DeletePayload {
    files: Vec<String>,
    /// Skips the trash of the server, if it has one.
    #[serde(default)]
    permanent: bool,
}

async fn delete_files(
    state: GetState,
    permissions: GetPermissionManager,
    server: GetServer,
    activity_logger: GetServerActivityLogger,
    shared::Payload(payload): shared::Payload<DeletePayload>,
) -> ApiResponseResult {
    permissions.has_server_permission(PERMISSION_DELETE)?;
    let mut access = LogAccess::new(&state, &permissions, server).await?;
    let logs = access.resolve_selected(&payload.files)?;

    access.check_not_in_use(&logs).await?;

    let trash = !payload.permanent
        && access
            .server
            .effective_trash(&*state.settings.get().await?)
            .retention
            .is_some();
    let client = access
        .client
        .ignoring(access.server.subuser_ignored_files.unwrap_or_default());
    let server = access.server.uuid;
    let files: Vec<compact_str::CompactString> = logs.iter().map(|log| log.path().into()).collect();

    #[derive(Serialize)]
    struct Response {
        deleted: u64,
        /// What can be restored from the trash.
        entries: Vec<uuid::Uuid>,
    }

    // Logs that are gone have to show up in the activity log, even if the user leaves meanwhile.
    tokio::spawn(async move {
        let (entries, files) = if trash {
            let trashed = client
                .post_servers_server_files_trash(
                    server,
                    &wings_api::servers_server_files_trash::post::RequestBody {
                        root: "/".into(),
                        files,
                    },
                )
                .await
                .map_err(wings_error)?;
            if !trashed.entries.is_empty() {
                let files: Vec<_> = trashed.entries.iter().map(|entry| &entry.path).collect();
                activity_logger
                    .log("server:logs.trash", serde_json::json!({ "files": files }))
                    .await;
            }

            // Logs on another file system cannot be moved to the trash.
            (trashed.entries, trashed.skipped)
        } else {
            (Vec::new(), files)
        };

        let mut deleted = entries.len() as u64;
        if !files.is_empty() {
            let request = wings_api::servers_server_files_delete::post::RequestBody {
                root: "/".into(),
                files,
            };
            let gone = client
                .post_servers_server_files_delete(server, &request)
                .await
                .map_err(wings_error)?
                .deleted;
            if gone > 0 {
                activity_logger
                    .log(
                        "server:logs.delete",
                        serde_json::json!({ "files": request.files }),
                    )
                    .await;
            }
            deleted += gone;
        }

        ApiResponse::new_serialized(Response {
            deleted,
            entries: entries.into_iter().map(|entry| entry.uuid).collect(),
        })
        .ok()
    })
    .await?
}

#[derive(Deserialize)]
struct RestorePayload {
    entries: Vec<uuid::Uuid>,
}

/// Brings deleted logs back from the trash. Anything else in there needs file permissions.
async fn restore_files(
    state: GetState,
    permissions: GetPermissionManager,
    server: GetServer,
    activity_logger: GetServerActivityLogger,
    shared::Payload(payload): shared::Payload<RestorePayload>,
) -> ApiResponseResult {
    permissions.has_server_permission(PERMISSION_DELETE)?;
    let mut access = LogAccess::new(&state, &permissions, server).await?;
    if payload.entries.is_empty() || payload.entries.len() > MAX_SELECTED {
        return ApiResponse::error("select between 1 and 1,000 logs").ok();
    }

    let (client, server) = (&access.client, access.server.uuid);
    let trashed: Vec<_> = futures_util::stream::iter(payload.entries)
        .map(|entry| async move {
            client
                .get_servers_server_files_trash_entry(server, entry, &Default::default())
                .await
        })
        .buffered(8)
        .collect()
        .await;

    let mut entries = Vec::with_capacity(trashed.len());
    for trashed in trashed {
        let entry = trashed.map_err(wings_error)?.entry;
        access.resolve(&entry.path)?;
        entries.push(
            wings_api::servers_server_files_trash_restore::post::RequestBodyEntries {
                uuid: entry.uuid,
                path: None,
            },
        );
    }

    let client = access
        .client
        .ignoring(access.server.subuser_ignored_files.unwrap_or_default());
    #[derive(Serialize)]
    struct Response {
        restored: usize,
    }

    tokio::spawn(async move {
        let restored = client
            .post_servers_server_files_trash_restore(
                server,
                &wings_api::servers_server_files_trash_restore::post::RequestBody {
                    entries,
                    overwrite: false,
                },
            )
            .await
            .map_err(wings_error)?
            .restored;
        if !restored.is_empty() {
            let files: Vec<_> = restored.iter().map(|entry| &entry.path).collect();
            activity_logger
                .log("server:logs.restore", serde_json::json!({ "files": files }))
                .await;
        }

        ApiResponse::new_serialized(Response {
            restored: restored.len(),
        })
        .ok()
    })
    .await?
}

const LOG_HAS_CHANGED: &str = "the log has changed, load it again";

/// Finds the lines to change, which have to be few enough to show and to undo.
fn find_changed(content: &[u8], ranges: &[LineRange]) -> Result<Vec<Range<usize>>, ApiResponse> {
    let spans = edit::find_lines(content, ranges).ok_or_else(|| conflict(LOG_HAS_CHANGED))?;
    if spans.iter().map(Range::len).sum::<usize>() > MAX_CHANGE_BYTES {
        return Err(too_large(
            "select less text, at most 1 MiB is changed at once",
        ));
    }

    Ok(spans)
}

fn check_ranges(ranges: &[LineRange]) -> Result<(), ApiResponse> {
    if ranges.is_empty() || ranges.len() > MAX_CHANGED_RANGES || !edit::is_sorted(ranges) {
        return Err(ApiResponse::error(
            "select between 1 and 10,000 parts of a log, in order",
        ));
    }

    Ok(())
}

/// The text of some lines, as it is in the log.
fn raw_lines<'a>(content: &'a [u8], spans: &[Range<usize>]) -> Vec<Cow<'a, str>> {
    spans
        .iter()
        .flat_map(|span| edit::split_lines(&content[span.clone()]))
        .map(String::from_utf8_lossy)
        .collect()
}

/// A line without its addresses and colors, if it has an address to hide.
fn hide_addresses(line: &str) -> Option<String> {
    match mask::mask_addresses(&parser::strip_colors(line)) {
        Cow::Owned(masked) => Some(masked),
        Cow::Borrowed(_) => None,
    }
}

#[derive(Deserialize)]
struct PickedEntry {
    #[serde(flatten)]
    range: LineRange,
    /// What the user sees of it.
    text: String,
}

#[derive(Deserialize)]
struct LinesPayload {
    file: String,
    lines: Vec<PickedEntry>,
}

/// Reads the exact text of some lines to change them, if they are still what the user sees.
async fn read_lines(
    state: GetState,
    permissions: GetPermissionManager,
    server: GetServer,
    shared::Payload(payload): shared::Payload<LinesPayload>,
) -> ApiResponseResult {
    permissions.has_server_permission(PERMISSION_EDIT)?;
    let mut access = LogAccess::new(&state, &permissions, server).await?;
    let log = access.resolve(&payload.file)?;
    let ranges: Vec<_> = payload.lines.iter().map(|entry| entry.range).collect();
    check_ranges(&ranges)?;

    let _permit = EDIT_PERMITS.acquire().await;
    let content = access.read_whole(&log).await?;
    let spans = find_changed(&content, &ranges)?;

    let assembler = access.assembler(&log);
    for (entry, span) in payload.lines.iter().zip(&spans) {
        let shown: Vec<String> = content[span.clone()]
            .split_inclusive(|byte| *byte == b'\n')
            .zip(entry.range.line..)
            .map(|(line, number)| {
                let line = Line {
                    number,
                    text: reader::line_text(line.strip_suffix(b"\n").unwrap_or(line)),
                    complete: true,
                };
                if number == entry.range.line {
                    assembler.shown_head(&line)
                } else {
                    assembler.shown_trace(&line)
                }
            })
            .collect();
        if shown.join("\n") != entry.text {
            return Err(conflict(LOG_HAS_CHANGED));
        }
    }

    let mut lines = raw_lines(&content, &spans);
    let check = Cursor::check(&lines.join("\n"));
    let mut hidden = false;
    if access.mask_addresses {
        for line in &mut lines {
            if let Some(masked) = hide_addresses(line) {
                *line = masked.into();
                hidden = true;
            }
        }
    }

    #[derive(Serialize)]
    struct Response {
        text: String,
        /// Identifies the lines, to notice when they change before the user is done.
        check: String,
        /// Whether addresses were hidden, so the text is not what the log says.
        hidden: bool,
    }

    ApiResponse::new_serialized(Response {
        text: lines.join("\n"),
        check,
        hidden,
    })
    .ok()
}

/// Lets only one change to the logs of a server happen at a time.
async fn lock_logs(
    state: &State,
    server: uuid::Uuid,
) -> Result<shared::cache::CacheLock, ApiResponse> {
    const HOLD_SECONDS: u64 = 5 * 60;
    const WAIT_MILLISECONDS: u64 = 30_000;

    state
        .cache
        .lock(
            format!("lectern::edit::{server}"),
            Some(HOLD_SECONDS),
            Some(WAIT_MILLISECONDS),
        )
        .await
        .map_err(|_| conflict("another change to these logs is still running, try again"))
}

/// Everything needed to undo a change. The client keeps it, encrypted because the old lines may
/// hold addresses that are hidden from the user.
#[derive(Deserialize, Serialize)]
struct UndoToken {
    purpose: String,
    server: uuid::Uuid,
    file: String,
    lines: String,
    undo: Undo,
}

impl UndoToken {
    const PURPOSE: &str = "lectern-undo-edit";

    async fn encrypt(&self, state: &State) -> Result<String, anyhow::Error> {
        let mut data = serde_json::to_vec(self)?;
        data.push(b'\n');
        data.extend_from_slice(&self.undo.removed);

        Ok(state.database.encrypt_base64(data).await?.into())
    }

    async fn decrypt(state: &State, token: String) -> Option<Self> {
        let data = state.database.decrypt_base64_raw(token).await.ok()?;
        let (header, removed) = data.split_at_checked(memchr::memchr(b'\n', &data)?)?;
        let mut token: Self = serde_json::from_slice(header).ok()?;
        token.undo.removed = removed[1..].to_vec();

        (token.purpose == Self::PURPOSE).then_some(token)
    }
}

#[derive(Deserialize)]
struct EditPayload {
    file: String,
    lines: Vec<LineRange>,
    check: String,
    /// The new text of the lines, or `None` to delete them, which a request has to say.
    #[serde(deserialize_with = "Option::deserialize")]
    text: Option<String>,
}

async fn edit_lines(
    state: GetState,
    permissions: GetPermissionManager,
    server: GetServer,
    activity_logger: GetServerActivityLogger,
    shared::Payload(payload): shared::Payload<EditPayload>,
) -> ApiResponseResult {
    permissions.has_server_permission(PERMISSION_EDIT)?;
    let mut access = LogAccess::new(&state, &permissions, server).await?;
    let log = access.resolve(&payload.file)?;
    check_ranges(&payload.lines)?;
    let user = permissions.user_uuid();

    #[derive(Serialize)]
    struct Response {
        /// Turns the change back, or `None` if nothing changed.
        undo: Option<String>,
    }

    // A log must not stay empty because the user leaves while it is written.
    tokio::spawn(async move {
        let _lock = lock_logs(&state, access.server.uuid).await?;
        let _permit = EDIT_PERMITS.acquire().await;
        let content = access.read_whole(&log).await?;
        in_time(access.check_not_in_use(std::slice::from_ref(&log))).await?;

        let spans = find_changed(&content, &payload.lines)?;
        let lines = raw_lines(&content, &spans);
        if Cursor::check(&lines.join("\n")) != payload.check {
            return Err(conflict(LOG_HAS_CHANGED));
        }

        let spans = edit::merge(spans);
        let new = match &payload.text {
            None => Vec::new(),
            Some(text) => {
                let [span] = spans.as_slice() else {
                    return Err(ApiResponse::error(
                        "only neighboring lines can be changed together",
                    ));
                };
                if span.len() + text.len() > MAX_CHANGE_BYTES {
                    return Err(too_large(
                        "this is too much text, at most 1 MiB is changed at once",
                    ));
                }
                if access.mask_addresses && lines.iter().any(|line| hide_addresses(line).is_some())
                {
                    return Err(ApiResponse::error(
                        "these lines contain hidden IP addresses, so they can only be deleted",
                    )
                    .with_status(StatusCode::FORBIDDEN));
                }

                let new = edit::rewrite(&content[span.clone()], text);
                if new == content[span.clone()] {
                    return ApiResponse::new_serialized(Response { undo: None }).ok();
                }
                new
            }
        };
        drop(lines);

        let (changed, undo) = edit::replace(&content, &spans, &new);
        let token = UndoToken {
            purpose: UndoToken::PURPOSE.to_owned(),
            server: access.server.uuid,
            file: log.path(),
            lines: edit::describe(&payload.lines),
            undo,
        };
        let undo = token.encrypt(&state).await?;
        access.overwrite(&log, user, content, changed).await?;

        activity_logger
            .log(
                if payload.text.is_some() {
                    "server:logs.edit-lines"
                } else {
                    "server:logs.delete-lines"
                },
                serde_json::json!({ "file": token.file, "lines": token.lines }),
            )
            .await;

        ApiResponse::new_serialized(Response { undo: Some(undo) }).ok()
    })
    .await?
}

#[derive(Deserialize)]
struct UndoEditPayload {
    undo: String,
}

/// Puts back what a change removed, as long as nothing else happened to the log since.
async fn undo_edit(
    state: GetState,
    permissions: GetPermissionManager,
    server: GetServer,
    activity_logger: GetServerActivityLogger,
    shared::Payload(payload): shared::Payload<UndoEditPayload>,
) -> ApiResponseResult {
    permissions.has_server_permission(PERMISSION_EDIT)?;
    let mut access = LogAccess::new(&state, &permissions, server).await?;
    let token = UndoToken::decrypt(&state, payload.undo)
        .await
        .filter(|token| token.server == access.server.uuid)
        .ok_or_else(|| ApiResponse::error("this change cannot be undone"))?;
    let log = access.resolve(&token.file)?;
    let user = permissions.user_uuid();

    #[derive(Serialize)]
    struct Response {}

    tokio::spawn(async move {
        let _lock = lock_logs(&state, access.server.uuid).await?;
        let _permit = EDIT_PERMITS.acquire().await;
        let changed = access.read_whole(&log).await?;
        in_time(access.check_not_in_use(std::slice::from_ref(&log))).await?;

        let content = token
            .undo
            .revert(&changed)
            .ok_or_else(|| conflict("the log has changed since, so this cannot be undone"))?;
        access.overwrite(&log, user, changed, content).await?;

        activity_logger
            .log(
                "server:logs.restore-lines",
                serde_json::json!({ "file": token.file, "lines": token.lines }),
            )
            .await;

        ApiResponse::new_serialized(Response {}).ok()
    })
    .await?
}

/// Streams a log with its addresses hidden, holding only a small part of it in memory.
fn masked_stream<R: AsyncRead + Send + Unpin + 'static>(
    reader: R,
) -> impl futures_util::Stream<Item = std::io::Result<Vec<u8>>> + Send {
    const CHUNK_BYTES: usize = 64 * 1024;

    let reader = BufReader::with_capacity(BUFFER_BYTES, reader);
    futures_util::stream::try_unfold(
        (reader, Vec::new()),
        |(mut reader, mut bytes): (_, Vec<u8>)| async move {
            let mut ended = false;
            while bytes.len() < CHUNK_BYTES {
                let read = (&mut reader)
                    .take(CHUNK_BYTES as u64)
                    .read_until(b'\n', &mut bytes)
                    .await?;
                if read == 0 {
                    ended = true;
                    break;
                }
            }
            if bytes.is_empty() {
                return Ok(None);
            }

            // Never cut inside a line where an address could be, unless the line has no gaps.
            let end = if ended {
                bytes.len()
            } else {
                bytes
                    .iter()
                    .rposition(u8::is_ascii_whitespace)
                    .map_or(bytes.len(), |position| position + 1)
            };
            let rest = bytes.split_off(end);
            let text = String::from_utf8_lossy(&bytes);
            let masked = mask::mask_addresses(&parser::strip_colors(&text)).into_owned();

            Ok(Some((masked.into_bytes(), (reader, rest))))
        },
    )
    .into_stream()
}

async fn get_settings(state: GetState, permissions: GetPermissionManager) -> ApiResponseResult {
    permissions.has_admin_permission("extensions.manage")?;
    let settings = state.settings.get().await?;

    ApiResponse::new_serialized(settings.get_extension_settings::<LecternSettings>(PACKAGE_NAME)?)
        .ok()
}

async fn update_settings(
    state: GetState,
    permissions: GetPermissionManager,
    Json(mut settings): Json<LecternSettings>,
) -> ApiResponseResult {
    permissions.has_admin_permission("extensions.manage")?;
    for eggs in [&mut settings.included_eggs, &mut settings.excluded_eggs] {
        eggs.sort_unstable();
        eggs.dedup();
        if eggs.len() > 1_000 {
            return ApiResponse::error("select at most 1,000 eggs").ok();
        }
    }

    let mut current = state.settings.get_mut().await?;
    *current.get_mut_extension_settings::<LecternSettings>(PACKAGE_NAME)? = settings.clone();
    current.save().await?;

    ApiResponse::new_serialized(settings).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tail_lines_leave_out_an_unfinished_line() {
        let lines = read_tail_lines("one\r\ntwo\nthr", 7);
        assert_eq!(
            lines
                .iter()
                .map(|line| (line.number, line.text.as_str()))
                .collect::<Vec<_>>(),
            [(7, "one"), (8, "two")]
        );
    }

    #[test]
    fn cursor_does_not_depend_on_addresses() {
        assert_eq!(
            Cursor::check("Steve[/203.0.113.7:5]"),
            Cursor::check("Steve[/198.51.100.1:5]")
        );
        assert_ne!(Cursor::check("a"), Cursor::check("b"));
        assert_eq!(Cursor::new(None).line, 0);
    }

    #[tokio::test]
    async fn masked_download_hides_addresses_across_chunks() {
        let line = "[12:00:00] [Server thread/INFO]: Steve[/203.0.113.7:51234] logged in\n";
        let text = line.repeat(5_000);
        let chunks: Vec<Vec<u8>> = masked_stream(std::io::Cursor::new(text.clone().into_bytes()))
            .try_collect()
            .await
            .unwrap();
        assert!(chunks.len() > 1);
        assert_eq!(
            String::from_utf8(chunks.concat()).unwrap(),
            text.replace("203.0.113.7", mask::PLACEHOLDER)
        );
    }
}
