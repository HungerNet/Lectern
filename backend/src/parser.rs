//! Turns raw log lines into entries. Covers the formats of Vanilla, Paper and its forks, Fabric,
//! Forge, NeoForge, Velocity and BungeeCord.

use crate::{events, mask, reader::Line};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::{borrow::Cow, sync::LazyLock};

/// Stops a file without any recognizable line from collapsing into one huge entry.
const MAX_TRACE_LINES: usize = 500;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Level {
    Error,
    Warn,
    Info,
    Debug,
}

impl Level {
    fn parse(level: &str) -> Option<Self> {
        Some(match level {
            "ERROR" | "FATAL" | "SEVERE" => Self::Error,
            "WARN" | "WARNING" => Self::Warn,
            "INFO" | "CONFIG" => Self::Info,
            "DEBUG" | "TRACE" | "FINE" | "FINER" | "FINEST" => Self::Debug,
            _ => return None,
        })
    }
}

/// What a line reports about the server or a player.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EventKind {
    Chat,
    Command,
    Join,
    Leave,
    Death,
    Advancement,
    /// The server started or stopped.
    Lifecycle,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Entry {
    pub line: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub time: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub level: Option<Level>,
    /// The plugin, mod or logger that wrote the line.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thread: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub event: Option<EventKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub player: Option<String>,
    pub message: String,
    /// The message with its color codes, when it has any.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub styled: Option<String>,
    /// Lines that belong to this one, such as a stack trace.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub trace: Vec<String>,
}

/// ANSI sequences and Minecraft's `§` codes. `§x` is followed by six more codes, which match one
/// by one.
static COLOR_CODE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\x1b\[[0-9;?]*[A-Za-z]|§[0-9A-FK-ORXa-fk-orx]").expect("valid regex")
});

pub fn strip_colors(text: &str) -> Cow<'_, str> {
    if memchr::memchr2(0x1b, 0xc2, text.as_bytes()).is_none() {
        return Cow::Borrowed(text);
    }
    COLOR_CODE.replace_all(text, "")
}

/// Drops the part of `raw` that shows the first `visible` bytes of its stripped text.
fn skip_visible(raw: &str, visible: usize) -> &str {
    let mut seen = 0;
    let mut position = 0;

    for code in COLOR_CODE.find_iter(raw) {
        let text = code.start() - position;
        if seen + text >= visible {
            break;
        }
        seen += text;
        position = code.end();
    }

    raw.get(position + (visible - seen)..).unwrap_or_default()
}

/// `[12:34:56] [Server thread/INFO]: ...`, with the date and logger Forge adds, and the logger in
/// parentheses that Fabric adds.
static BRACKETED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"^\[(?:\d{1,2}[A-Za-z]{3}\d{4} )?(?P<time>\d{2}:\d{2}:\d{2})(?:[.,]\d+)?\] ",
        r"\[(?P<thread>[^\]]*)/(?P<level>[A-Z]+)\]",
        r"(?: ?\[(?P<logger>[^\]]*)\]| ?\((?P<name>[^)]*)\))?:? ?",
    ))
    .expect("valid regex")
});
/// `[12:34:56 INFO]: ...`, used by the Paper console and by Velocity.
static SHORT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"^\[(?P<time>\d{2}:\d{2}:\d{2}) (?P<level>[A-Z]+)\]",
        r"(?: ?\[(?P<logger>[^\]]*)\])?:? ?",
    ))
    .expect("valid regex")
});
/// `12:34:56 [INFO] ...`, used by BungeeCord and, with a date, by servers older than 1.7.
static LEGACY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:\d{4}-\d{2}-\d{2} )?(?P<time>\d{2}:\d{2}:\d{2}) \[(?P<level>[A-Z]+)\]:? ?")
        .expect("valid regex")
});
/// The `[Plugin] ` prefix Bukkit puts in front of a plugin's messages.
static PLUGIN_PREFIX: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^\[(?P<name>[A-Za-z][A-Za-z0-9_.+' -]{1,39})\] ").expect("valid regex")
});
/// Prefixes that look like a plugin's but come from the server itself.
const SERVER_PREFIXES: [&str; 3] = ["Not Secure", "Server", "Rcon"];

/// `net.minecraft.server.MinecraftServer/` becomes `MinecraftServer`.
fn short_logger(logger: &str) -> Option<String> {
    let name = logger.trim_end_matches('/');
    let name = name.rsplit('/').next().unwrap_or(name);
    let name = name.rsplit('.').next().unwrap_or(name).trim();

    (!name.is_empty()).then(|| name.to_owned())
}

/// Reads a line that starts an entry, or returns `None` for a line that continues one.
fn parse_head(number: u64, raw: &str, plain: &str) -> Option<Entry> {
    let (captures, thread) = match plain.as_bytes().first()? {
        b'[' => match BRACKETED.captures(plain) {
            Some(captures) => {
                let thread = captures["thread"].to_owned();
                (captures, Some(thread))
            }
            None => (SHORT.captures(plain)?, None),
        },
        b'0'..=b'9' => (LEGACY.captures(plain)?, None),
        _ => return None,
    };
    let level = Level::parse(&captures["level"])?;
    let mut source = captures
        .name("logger")
        .or_else(|| captures.name("name"))
        .and_then(|logger| short_logger(logger.as_str()));

    let mut start = captures[0].len();
    if let Some(prefix) = PLUGIN_PREFIX.captures(&plain[start..])
        && !SERVER_PREFIXES.contains(&&prefix["name"])
    {
        source = Some(prefix["name"].to_owned());
        start += prefix[0].len();
    }

    let message = &plain[start..];
    let styled = (raw.len() != plain.len()).then(|| skip_visible(raw, start).to_owned());
    let event = events::detect(message, level, thread.as_deref());

    Some(Entry {
        line: number,
        time: Some(captures["time"].to_owned()),
        level: Some(level),
        source,
        thread,
        event: event.as_ref().map(|event| event.kind),
        player: event.and_then(|event| event.player),
        message: message.to_owned(),
        styled,
        trace: Vec::new(),
    })
}

/// The time in front of a line, in the time zone of the server.
pub fn time_of(line: &Line) -> Option<String> {
    parse_head(line.number, &line.text, &strip_colors(&line.text))?.time
}

/// Groups lines into entries as they arrive.
pub struct Assembler {
    /// Crash reports have no log lines, so each of their lines is an entry.
    plain: bool,
    mask_addresses: bool,
    current: Option<Entry>,
}

pub enum Step {
    /// The line was added to the entry that is still open.
    Continued,
    /// The line opened a new entry, which completed this one.
    Opened(Option<Entry>),
}

impl Assembler {
    pub fn new(plain: bool, mask_addresses: bool) -> Self {
        Self {
            plain,
            mask_addresses,
            current: None,
        }
    }

    fn parse(&self, line: &Line) -> (Entry, bool) {
        let plain = strip_colors(&line.text);
        let head = (!self.plain)
            .then(|| parse_head(line.number, &line.text, &plain))
            .flatten();
        let is_head = head.is_some();
        let mut entry = head.unwrap_or_else(|| Entry {
            line: line.number,
            message: plain.clone().into_owned(),
            ..Default::default()
        });

        if self.mask_addresses {
            // An address could be split by color codes, so a masked message loses its colors.
            if let Cow::Owned(masked) = mask::mask_addresses(&entry.message) {
                entry.message = masked;
                entry.styled = None;
            }
            // RCON names its threads after the address that connected.
            for field in [&mut entry.thread, &mut entry.source].into_iter().flatten() {
                if let Cow::Owned(masked) = mask::mask_addresses(field) {
                    *field = masked;
                }
            }
        }

        (entry, is_head)
    }

    /// What the viewer shows of a line that starts an entry.
    pub fn shown_head(&self, line: &Line) -> String {
        let (entry, _) = self.parse(line);
        format!("{} {}", entry.time.unwrap_or_default(), entry.message)
    }

    /// What the viewer shows of a line that continues an entry.
    pub fn shown_trace(&self, line: &Line) -> String {
        self.parse(line).0.message
    }

    pub fn push(&mut self, line: &Line) -> Step {
        let (entry, is_head) = self.parse(line);

        if !is_head
            && !self.plain
            && let Some(current) = &mut self.current
            && current.level.is_some()
            && current.trace.len() < MAX_TRACE_LINES
        {
            current.trace.push(entry.message);
            return Step::Continued;
        }

        Step::Opened(self.current.replace(entry))
    }

    pub fn finish(self) -> Option<Entry> {
        self.current
    }
}

/// Parses the lines of a log. The first list holds lines that continue an entry from before
/// `lines`, which only happens when following a log.
pub fn parse_lines(
    lines: &[Line],
    plain: bool,
    mask_addresses: bool,
    follows_entry: bool,
) -> (Vec<String>, Vec<Entry>) {
    let mut assembler = Assembler::new(plain, mask_addresses);
    let mut continuation = Vec::new();
    let mut entries = Vec::new();

    for line in lines {
        if follows_entry && assembler.current.is_none() {
            let (entry, is_head) = assembler.parse(line);
            if !is_head {
                continuation.push(entry.message);
                continue;
            }
            assembler.current = Some(entry);
            continue;
        }
        if let Step::Opened(Some(entry)) = assembler.push(line) {
            entries.push(entry);
        }
    }
    entries.extend(assembler.finish());

    (continuation, entries)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lines(text: &str) -> Vec<Line> {
        text.lines()
            .zip(1..)
            .map(|(text, number)| Line {
                number,
                text: text.to_owned(),
                complete: true,
            })
            .collect()
    }

    fn parse(text: &str) -> Vec<Entry> {
        parse_lines(&lines(text), false, false, false).1
    }

    fn head(text: &str) -> (Option<String>, Option<Level>, Option<String>, String) {
        let entry = parse(text).remove(0);
        (entry.time, entry.level, entry.source, entry.message)
    }

    #[test]
    fn reads_every_supported_format() {
        let cases = [
            (
                "[12:34:56] [Server thread/INFO]: Done (3.1s)!",
                Level::Info,
                None,
                "Done (3.1s)!",
            ),
            (
                "[12:34:56] [Server thread/WARN]: [Essentials] Outdated",
                Level::Warn,
                Some("Essentials"),
                "Outdated",
            ),
            (
                "[12:34:56 ERROR]: [Essentials] Broken",
                Level::Error,
                Some("Essentials"),
                "Broken",
            ),
            (
                "[12:34:56 INFO] [viaversion]: Loaded",
                Level::Info,
                Some("viaversion"),
                "Loaded",
            ),
            (
                "[12:34:56] [main/INFO] [com.velocitypowered.proxy.VelocityServer]: Booting",
                Level::Info,
                Some("VelocityServer"),
                "Booting",
            ),
            (
                "[02Dec2026 12:34:56.789] [Server thread/FATAL] [net.minecraftforge.common.ForgeMod/LOADING]: No",
                Level::Error,
                Some("LOADING"),
                "No",
            ),
            (
                "[02Dec2026 12:34:56.789] [main/DEBUG] [mixin/]: Preparing",
                Level::Debug,
                Some("mixin"),
                "Preparing",
            ),
            (
                "[12:34:56] [main/INFO] (FabricLoader) Loading 42 mods",
                Level::Info,
                Some("FabricLoader"),
                "Loading 42 mods",
            ),
            (
                "12:34:56 [SEVERE] Broken pipe",
                Level::Error,
                None,
                "Broken pipe",
            ),
            (
                "2012-03-01 12:34:56 [INFO] Starting",
                Level::Info,
                None,
                "Starting",
            ),
        ];

        for (text, level, source, message) in cases {
            assert_eq!(
                head(text),
                (
                    Some("12:34:56".into()),
                    Some(level),
                    source.map(Into::into),
                    message.into()
                ),
                "{text}"
            );
        }
    }

    #[test]
    fn keeps_server_prefixes_in_the_message() {
        let entry =
            parse("[12:34:56] [Server thread/INFO]: [Not Secure] <Steve> hi there").remove(0);
        assert_eq!(entry.source, None);
        assert_eq!(entry.message, "[Not Secure] <Steve> hi there");
        assert_eq!(entry.event, Some(EventKind::Chat));
        assert_eq!(entry.player.as_deref(), Some("Steve"));
    }

    #[test]
    fn reads_the_time_of_a_line() {
        let times: Vec<_> =
            lines("[09:05:00] [ServerMain/INFO]: Hi\n\u{1b}[32m[09:06:00 INFO]: Hi\nno time here")
                .iter()
                .map(time_of)
                .collect();
        assert_eq!(
            times,
            [
                Some("09:05:00".to_owned()),
                Some("09:06:00".to_owned()),
                None
            ]
        );
    }

    #[test]
    fn attaches_stack_traces() {
        let entries = parse(
            "stray\n[12:34:56] [Server thread/ERROR]: Boom\njava.lang.X: no\n\tat a.B.c(D.java:1)\n[12:34:57] [Server thread/INFO]: ok",
        );
        assert_eq!(entries.len(), 3);
        assert_eq!((entries[0].line, entries[0].level), (1, None));
        assert_eq!(
            entries[1].trace,
            ["java.lang.X: no", "\tat a.B.c(D.java:1)"]
        );
        assert_eq!(entries[2].line, 5);
    }

    #[test]
    fn keeps_colors_only_where_they_exist() {
        let entry =
            parse("\x1b[33m[12:34:56] [Server thread/INFO]: [Shop] \x1b[32mBought\x1b[0m §6gold")
                .remove(0);
        assert_eq!(entry.source.as_deref(), Some("Shop"));
        assert_eq!(entry.message, "Bought gold");
        assert_eq!(
            entry.styled.as_deref(),
            Some("\x1b[32mBought\x1b[0m §6gold")
        );
        assert_eq!(
            parse("[12:34:56] [Server thread/INFO]: ünïcode")[0].styled,
            None
        );
    }

    #[test]
    fn masks_everywhere_an_address_can_appear() {
        let text = "[12:34:56] [Server thread/INFO]: §aSteve[/203.0.\x1b[1m113.7:5] logged in with entity id 1 at (0, 0, 0)\nfrom 203.0.113.7";
        let (_, entries) = parse_lines(&lines(text), false, true, false);
        let json = serde_json::to_string(&entries).unwrap();
        assert!(!json.contains("203") && !json.contains("113.7"), "{json}");
        assert_eq!(entries[0].player.as_deref(), Some("Steve"));

        let (_, plain) = parse_lines(&lines("IP: 203.0.113.7"), true, true, false);
        assert_eq!(plain[0].message, "IP: [IP hidden]");
    }

    #[test]
    fn masks_rcon_thread_names() {
        let text = "[12:34:56] [RCON Client /203.0.113.7 #3/INFO]: Thread started";
        let (_, entries) = parse_lines(&lines(text), false, true, false);
        assert_eq!(
            entries[0].thread.as_deref(),
            Some("RCON Client /[IP hidden] #3")
        );
    }

    #[test]
    fn separates_lines_that_continue_an_earlier_chunk() {
        let text = "\tat a.B.c(D.java:2)\n[12:34:57] [Server thread/INFO]: ok\nmore";
        let (continuation, entries) = parse_lines(&lines(text), false, false, true);
        assert_eq!(continuation, ["\tat a.B.c(D.java:2)"]);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].trace, ["more"]);
    }

    #[test]
    fn keeps_crash_report_lines_separate() {
        let (_, entries) = parse_lines(
            &lines("---- Minecraft Crash Report ----\n\nTime: x"),
            true,
            false,
            false,
        );
        assert_eq!(entries.len(), 3);
    }
}
