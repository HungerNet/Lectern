//! Finds entries across many logs. A client sends a few files at a time, which bounds the work of
//! each request and lets it show progress and stop early.

use crate::{
    parser::{Assembler, Entry, EventKind, Level, Step},
    reader::LineReader,
};
use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use tokio::io::AsyncBufRead;

pub const MAX_FILES: usize = 8;
const MAX_QUERY_CHARS: usize = 200;
const MAX_REGEX_BYTES: usize = 1024 * 1024;
const MAX_MATCHES: usize = 100;
const MAX_MATCH_BYTES: usize = 512 * 1024;
const MAX_TRACE_LINES: usize = 50;

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct SearchFilter {
    pub query: String,
    pub regex: bool,
    pub case_sensitive: bool,
    pub levels: Vec<Level>,
    pub events: Vec<EventKind>,
    pub player: Option<String>,
}

pub struct Matcher {
    query: Option<Regex>,
    player: Option<(String, Regex)>,
    levels: Vec<Level>,
    events: Vec<EventKind>,
}

impl Matcher {
    pub fn new(filter: &SearchFilter) -> Result<Self, &'static str> {
        if filter.query.chars().count() > MAX_QUERY_CHARS {
            return Err("search text must not exceed 200 characters");
        }

        let query = if filter.query.is_empty() {
            None
        } else {
            let pattern = if filter.regex {
                filter.query.clone()
            } else {
                regex::escape(&filter.query)
            };
            let query = RegexBuilder::new(&pattern)
                .case_insensitive(!filter.case_sensitive)
                .size_limit(MAX_REGEX_BYTES)
                .build()
                .map_err(|_| "search pattern is not a valid regular expression")?;
            Some(query)
        };
        let player = match filter.player.as_deref().filter(|name| !name.is_empty()) {
            Some(name) if name.chars().count() > 32 => return Err("player name is too long"),
            Some(name) => {
                let name_in_text = format!(r"(?:^|\W){}(?:\W|$)", regex::escape(name));
                let pattern = Regex::new(&name_in_text).map_err(|_| "player name is not valid")?;
                Some((name.to_owned(), pattern))
            }
            None => None,
        };

        if query.is_none()
            && player.is_none()
            && filter.levels.is_empty()
            && filter.events.is_empty()
        {
            return Err("enter something to search for");
        }

        Ok(Self {
            query,
            player,
            levels: filter.levels.clone(),
            events: filter.events.clone(),
        })
    }

    pub fn matches(&self, entry: &Entry) -> bool {
        (self.levels.is_empty()
            || entry
                .level
                .is_some_and(|level| self.levels.contains(&level)))
            && (self.events.is_empty()
                || entry
                    .event
                    .is_some_and(|event| self.events.contains(&event)))
            && self.player.as_ref().is_none_or(|(name, pattern)| {
                entry.player.as_ref() == Some(name) || pattern.is_match(&entry.message)
            })
            && self.query.as_ref().is_none_or(|query| {
                query.is_match(&entry.message)
                    || entry
                        .source
                        .as_ref()
                        .is_some_and(|text| query.is_match(text))
                    || entry.trace.iter().any(|line| query.is_match(line))
            })
    }
}

#[derive(Debug, Default, Serialize)]
pub struct FileMatches {
    pub file: String,
    pub matches: Vec<Entry>,
    /// How many entries matched, including those left out of `matches`.
    pub total: u64,
    /// The log could not be read, or was too big to read to its end.
    pub incomplete: bool,
}

pub async fn search_log<R: AsyncBufRead + Unpin>(
    file: String,
    mut reader: LineReader<R>,
    mut assembler: Assembler,
    matcher: &Matcher,
) -> FileMatches {
    let mut found = FileMatches {
        file,
        ..Default::default()
    };
    let mut bytes = 0;
    let mut check = |entry: Entry, found: &mut FileMatches| {
        if !matcher.matches(&entry) {
            return;
        }
        found.total += 1;
        if found.matches.len() >= MAX_MATCHES || bytes >= MAX_MATCH_BYTES {
            return;
        }

        let mut entry = entry;
        entry.trace.truncate(MAX_TRACE_LINES);
        bytes += entry.message.len() + entry.trace.iter().map(String::len).sum::<usize>();
        found.matches.push(entry);
    };

    loop {
        match reader.next_line().await {
            Ok(Some(line)) => {
                if let Step::Opened(Some(entry)) = assembler.push(&line) {
                    check(entry, &mut found);
                }
            }
            Ok(None) => break,
            Err(_) => {
                found.incomplete = true;
                break;
            }
        }
    }
    if let Some(entry) = assembler.finish() {
        check(entry, &mut found);
    }
    found.incomplete |= reader.hit_scan_limit();

    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::BufReader;

    const LOG: &str = "\
[12:00:00] [Server thread/INFO]: Steve[/203.0.113.7:5] logged in with entity id 1
[12:00:01] [Server thread/INFO]: Steve joined the game
[12:00:02] [Server thread/ERROR]: [Shop] Could not save
java.sql.SQLException: Disk Full
[12:00:03] [Server thread/INFO]: <Alex> hi Steve
[12:00:04] [Server thread/INFO]: <Alex> hi Stevenson
";

    async fn search(filter: SearchFilter, mask: bool) -> Vec<u64> {
        let matcher = Matcher::new(&filter).unwrap();
        let reader = LineReader::new(BufReader::new(LOG.as_bytes()), u64::MAX);
        let assembler = Assembler::new(false, mask);
        let found = search_log("x".into(), reader, assembler, &matcher).await;
        assert_eq!(found.total as usize, found.matches.len());
        found.matches.iter().map(|entry| entry.line).collect()
    }

    fn query(query: &str) -> SearchFilter {
        SearchFilter {
            query: query.into(),
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn searches_messages_sources_and_traces() {
        assert_eq!(search(query("disk full"), false).await, [3]);
        assert_eq!(search(query("SHOP"), false).await, [3]);
        assert!(search(query("joined.*game"), false).await.is_empty());
        let regex = SearchFilter {
            regex: true,
            ..query("joined.*game")
        };
        assert_eq!(search(regex, false).await, [2]);
        let case_sensitive = SearchFilter {
            case_sensitive: true,
            ..query("disk full")
        };
        assert!(search(case_sensitive, false).await.is_empty());
    }

    #[tokio::test]
    async fn combines_filters() {
        let player = SearchFilter {
            player: Some("Steve".into()),
            ..Default::default()
        };
        assert_eq!(search(player, false).await, [1, 2, 5]);
        let chat = SearchFilter {
            events: vec![EventKind::Chat],
            player: Some("Steve".into()),
            ..Default::default()
        };
        assert_eq!(search(chat, false).await, [5]);
        let errors = SearchFilter {
            levels: vec![Level::Error],
            ..Default::default()
        };
        assert_eq!(search(errors, false).await, [3]);
    }

    #[tokio::test]
    async fn cannot_be_used_to_guess_hidden_addresses() {
        assert_eq!(search(query("203.0.113.7"), false).await, [1]);
        assert!(search(query("203.0.113.7"), true).await.is_empty());
        assert!(search(query("203"), true).await.is_empty());
    }

    #[test]
    fn refuses_bad_filters() {
        assert!(Matcher::new(&SearchFilter::default()).is_err());
        assert!(Matcher::new(&query(&"x".repeat(201))).is_err());
        let regex = SearchFilter {
            regex: true,
            ..query("(")
        };
        assert!(Matcher::new(&regex).is_err());
    }
}
