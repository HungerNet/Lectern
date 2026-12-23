//! Which files count as logs. Every path a client sends is checked against this list, so the
//! extension can never be used to read anything else on the server.

use chrono::NaiveDate;
use regex::Regex;
use serde::Serialize;
use std::sync::LazyLock;

pub const LOGS_DIRECTORY: &str = "/logs";
pub const CRASH_REPORTS_DIRECTORY: &str = "/crash-reports";
pub const ROOT_DIRECTORY: &str = "/";
pub const DIRECTORIES: [&str; 3] = [LOGS_DIRECTORY, CRASH_REPORTS_DIRECTORY, ROOT_DIRECTORY];

static DATE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(\d{4}-\d{2}-\d{2})(?:-(\d+))?").expect("valid regex"));
static ROOT_LOG: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?:server\.log|proxy\.log\.\d+)$").expect("valid regex"));

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LogKind {
    /// The log the running server writes to.
    Latest,
    Archive,
    Debug,
    Crash,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LogPath {
    pub directory: &'static str,
    pub name: String,
    pub kind: LogKind,
}

impl LogPath {
    /// Parses a path relative to the server root, such as `logs/latest.log`.
    pub fn parse(path: &str) -> Option<Self> {
        let path = path.strip_prefix('/').unwrap_or(path);

        match path.split_once('/') {
            Some(("logs", name)) => Self::in_directory(LOGS_DIRECTORY, name),
            Some(("crash-reports", name)) => Self::in_directory(CRASH_REPORTS_DIRECTORY, name),
            Some(_) => None,
            None => Self::in_directory(ROOT_DIRECTORY, path),
        }
    }

    pub fn in_directory(directory: &'static str, name: &str) -> Option<Self> {
        if name.is_empty()
            || name.len() > 255
            || name.starts_with('.')
            || name
                .chars()
                .any(|c| c == '/' || c == '\\' || c.is_control())
        {
            return None;
        }

        let kind = match directory {
            LOGS_DIRECTORY => {
                let stem = name.strip_suffix(".gz").unwrap_or(name);
                let stem = stem.strip_suffix(".log")?;
                if name == "latest.log" {
                    LogKind::Latest
                } else if stem.starts_with("debug") {
                    LogKind::Debug
                } else {
                    LogKind::Archive
                }
            }
            CRASH_REPORTS_DIRECTORY => {
                name.strip_suffix(".txt")?;
                LogKind::Crash
            }
            _ if ROOT_LOG.is_match(name) => {
                if name == "server.log" || name == "proxy.log.0" {
                    LogKind::Latest
                } else {
                    LogKind::Archive
                }
            }
            _ => return None,
        };

        Some(Self {
            directory,
            name: name.to_owned(),
            kind,
        })
    }

    pub fn path(&self) -> String {
        self.sibling(&self.name)
    }

    /// Whether a running server may write to this log. It would go on writing to a log that was
    /// deleted or replaced, so everything up to its next start would be lost.
    ///
    /// Plugins name their logs as they like, so only a compressed log or the date of an earlier
    /// day shows that a log is finished. The server may be up to a day behind or ahead of `today`.
    pub fn is_written_to(&self, today: NaiveDate) -> bool {
        match self.directory {
            LOGS_DIRECTORY => {
                !self.name.ends_with(".gz")
                    && self
                        .date()
                        .0
                        .is_none_or(|date| today.signed_duration_since(date).num_days() < 2)
            }
            _ => self.kind == LogKind::Latest,
        }
    }

    /// The path of another file in the same directory.
    pub fn sibling(&self, name: &str) -> String {
        format!("{}/{name}", self.directory.trim_matches('/'))
            .trim_start_matches('/')
            .to_owned()
    }

    /// The date and sequence number log4j puts in the name of a rotated log.
    pub fn date(&self) -> (Option<NaiveDate>, u32) {
        let Some(found) = DATE.captures(&self.name) else {
            return (None, 0);
        };
        let index = match self.kind {
            // Crash reports carry a time of day after the date, not a sequence number.
            LogKind::Crash => None,
            _ => found.get(2).and_then(|index| index.as_str().parse().ok()),
        };

        (found[1].parse().ok(), index.unwrap_or(0))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kind(path: &str) -> Option<LogKind> {
        LogPath::parse(path).map(|path| path.kind)
    }

    #[test]
    fn recognizes_logs() {
        assert_eq!(kind("logs/latest.log"), Some(LogKind::Latest));
        assert_eq!(kind("/logs/latest.log"), Some(LogKind::Latest));
        assert_eq!(kind("logs/2026-12-01-3.log.gz"), Some(LogKind::Archive));
        assert_eq!(kind("logs/debug-1.log.gz"), Some(LogKind::Debug));
        assert_eq!(
            kind("crash-reports/crash-2026-12-01_10.11.12-server.txt"),
            Some(LogKind::Crash)
        );
        assert_eq!(kind("proxy.log.0"), Some(LogKind::Latest));
        assert_eq!(kind("proxy.log.3"), Some(LogKind::Archive));
    }

    #[test]
    fn knows_which_logs_are_in_use() {
        let today = NaiveDate::from_ymd_opt(2026, 12, 5).unwrap();
        let is_written_to = |path| LogPath::parse(path).unwrap().is_written_to(today);

        for path in [
            "logs/latest.log",
            "logs/debug.log",
            "logs/chat.log",
            "logs/chat-2026-12-04.log",
            "logs/2026-12-05-1.log",
            "logs/2026-12-06.log",
            "server.log",
            "proxy.log.0",
        ] {
            assert!(is_written_to(path), "{path}");
        }
        for path in [
            "logs/2026-12-01-3.log.gz",
            "logs/2026-12-05-1.log.gz",
            "logs/2026-12-03-1.log",
            "logs/debug-1.log.gz",
            "crash-reports/crash-2026-12-05_10.11.12-server.txt",
            "proxy.log.1",
        ] {
            assert!(!is_written_to(path), "{path}");
        }
    }

    #[test]
    fn refuses_everything_else() {
        for path in [
            "",
            "/",
            "server.properties",
            "logs",
            "logs/",
            "logs/../server.properties",
            "logs/../ops.log",
            "logs/sub/latest.log",
            "logs/..\\x.log",
            "logs/.hidden.log",
            "logs/notes.txt",
            "logs/x.log\0",
            "crash-reports/world.zip",
            "plugins/a.log",
            "//logs/latest.log",
        ] {
            assert_eq!(kind(path), None, "{path:?}");
        }
    }

    #[test]
    fn reads_dates_and_round_trips_paths() {
        let archive = LogPath::parse("logs/2026-12-01-3.log.gz").unwrap();
        assert_eq!(archive.date(), (NaiveDate::from_ymd_opt(2026, 12, 1), 3));
        assert_eq!(archive.path(), "logs/2026-12-01-3.log.gz");

        let crash = LogPath::parse("crash-reports/crash-2026-12-01_10.11.12-server.txt").unwrap();
        assert_eq!(crash.date(), (NaiveDate::from_ymd_opt(2026, 12, 1), 0));
        assert_eq!(LogPath::parse("proxy.log.0").unwrap().path(), "proxy.log.0");
        assert_eq!(archive.sibling("x"), "logs/x");
    }
}
