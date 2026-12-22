//! Recognizes what players did from the messages the server logs.

use crate::parser::{EventKind, Level};
use regex::Regex;
use std::sync::LazyLock;

/// A Java name, or a Bedrock name with the prefix Floodgate adds.
const NAME: &str = r"(?P<player>[.*!]?[A-Za-z0-9_]{2,16})";

macro_rules! pattern {
    ($name:ident, $($part:expr),+) => {
        static $name: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(&[$($part),+].concat()).expect("valid regex"));
    };
}

pattern!(
    CHAT,
    r"^(?:\[Not Secure\] )?<(?:[^>]* )?",
    NAME,
    r">(?: |$)"
);
pattern!(COMMAND, "^", NAME, r" issued server command: /");
pattern!(FEEDBACK, r"^\[", NAME, r": [A-Z].*\]$");
pattern!(
    JOIN,
    "^(?:",
    NAME,
    r"(?: \(formerly known as [^)]+\))? joined the game$|\[connected player\] (?P<proxied>[.*!]?\w{2,16}) .*has connected$)"
);
pattern!(
    LEAVE,
    "^(?:",
    NAME,
    r" left the game$|\[connected player\] (?P<proxied>[.*!]?\w{2,16}) .*has disconnected)"
);
pattern!(
    ADVANCEMENT,
    "^",
    NAME,
    r" has (?:made the advancement|completed the challenge|reached the goal|just earned the achievement) \["
);
pattern!(
    DEATH,
    "^",
    NAME,
    concat!(
        r" (?:",
        r"was (?:slain|shot|pummeled|blown up|killed|fireballed|impaled|skewered|squashed|squished|",
        r"struck by lightning|pricked to death|stung to death|burned to a crisp|burnt to a crisp|",
        r"obliterated|roasted in dragon|poked to death|doomed to fall|frozen to death|smashed|",
        r"spitballed|shot off|speared|too soft for this world)",
        r"|drowned|died|blew up|withered away|starved to death|burned to death|froze to death|",
        r"suffocated in a wall|went up in flames|walked into|tried to swim in lava|",
        r"hit the ground too hard|experienced kinetic energy|discovered the floor was lava|",
        r"fell (?:from a high place|off|out of the w|while climbing|too far)|",
        r"left the confines of this world|didn't want to live in the same world|",
        r"went off with a bang)",
    )
);
static LIFECYCLE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^(?:Starting minecraft server version |Done \([0-9.,]+m?s\)! |Stopping (?:the )?server$|Listening on /|Booting up Velocity |Closing listener )",
    )
    .expect("valid regex")
});

#[derive(Debug, PartialEq, Eq)]
pub struct Event {
    pub kind: EventKind,
    pub player: Option<String>,
}

pub fn detect(message: &str, level: Level, thread: Option<&str>) -> Option<Event> {
    if level != Level::Info {
        return None;
    }

    let patterns = [
        (EventKind::Chat, &*CHAT),
        (EventKind::Command, &*COMMAND),
        (EventKind::Join, &*JOIN),
        (EventKind::Leave, &*LEAVE),
        (EventKind::Advancement, &*ADVANCEMENT),
        (EventKind::Death, &*DEATH),
        (EventKind::Command, &*FEEDBACK),
    ];
    for (kind, pattern) in patterns {
        if let Some(captures) = pattern.captures(message) {
            let player = captures
                .name("player")
                .or_else(|| captures.name("proxied"))
                .map(|name| name.as_str().to_owned());
            return Some(Event { kind, player });
        }
    }

    // Chat plugins change the format, but Bukkit always handles chat on these threads.
    if thread.is_some_and(|thread| thread.starts_with("Async Chat Thread")) {
        return Some(Event {
            kind: EventKind::Chat,
            player: None,
        });
    }

    let player = LOGIN
        .captures(message)
        .map(|captures| captures["player"].to_owned());
    if player.is_some() {
        return Some(Event {
            kind: EventKind::Join,
            player,
        });
    }

    LIFECYCLE.is_match(message).then_some(Event {
        kind: EventKind::Lifecycle,
        player: None,
    })
}

pattern!(LOGIN, "^", NAME, r"\[/.*\] logged in with entity id ");

#[cfg(test)]
mod tests {
    use super::*;

    fn detect_info(message: &str) -> Option<(EventKind, Option<String>)> {
        detect(message, Level::Info, Some("Server thread")).map(|event| (event.kind, event.player))
    }

    #[test]
    fn recognizes_player_events() {
        use EventKind::*;

        for (message, kind) in [
            ("<Steve> hello", Chat),
            ("[Not Secure] <Steve> hello", Chat),
            ("<[Admin] Steve> hello", Chat),
            ("Steve issued server command: /tp 0 64 0", Command),
            ("[Steve: Set the time to 1000]", Command),
            ("Steve joined the game", Join),
            (
                "Steve[/203.0.113.7:5] logged in with entity id 1 at (0, 0, 0)",
                Join,
            ),
            (
                "[connected player] Steve (/203.0.113.7:5) has connected",
                Join,
            ),
            ("Steve left the game", Leave),
            (
                "[connected player] Steve (/203.0.113.7:5) has disconnected",
                Leave,
            ),
            ("Steve was slain by Zombie", Death),
            ("Steve fell from a high place", Death),
            ("Steve hit the ground too hard", Death),
            ("Steve has made the advancement [Stone Age]", Advancement),
        ] {
            assert_eq!(
                detect_info(message),
                Some((kind, Some("Steve".into()))),
                "{message}"
            );
        }
        assert_eq!(
            detect_info(".Bedrock_1 joined the game"),
            Some((Join, Some(".Bedrock_1".into())))
        );
    }

    #[test]
    fn recognizes_formatted_chat_and_the_server_lifecycle() {
        let event = detect(
            "Admin Steve » hi",
            Level::Info,
            Some("Async Chat Thread - #0"),
        );
        assert_eq!(event.unwrap().kind, EventKind::Chat);
        for message in [
            "Starting minecraft server version 1.21.4",
            "Done (3.123s)! For help, type \"help\"",
            "Stopping server",
        ] {
            assert_eq!(detect_info(message), Some((EventKind::Lifecycle, None)));
        }
    }

    #[test]
    fn ignores_ordinary_lines() {
        for message in [
            "Preparing spawn area: 84%",
            "Loading libraries, please wait...",
            "Villager Villager['Villager'/12] died, message: 'Villager was slain by Zombie'",
            "UUID of player Steve is 00000000-0000-0000-0000-000000000000",
            "",
        ] {
            assert_eq!(detect_info(message), None, "{message}");
        }
        assert_eq!(detect("Steve died", Level::Warn, None), None);
    }
}
