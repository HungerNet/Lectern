//! Changes single lines of a log. Works on bytes, so that no other line changes, whatever is in it.

use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, VecDeque},
    fmt::Write,
    hash::{DefaultHasher, Hash, Hasher},
    ops::Range,
};

/// Neighboring lines, counted from 1 like in the viewer.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
pub struct LineRange {
    pub line: u64,
    pub count: u64,
}

impl LineRange {
    fn end(&self) -> Option<u64> {
        self.line.checked_add(self.count)
    }
}

/// Whether the ranges are in order and do not overlap.
pub fn is_sorted(ranges: &[LineRange]) -> bool {
    ranges
        .iter()
        .all(|range| range.line > 0 && range.count > 0 && range.end().is_some())
        && ranges
            .windows(2)
            .all(|pair| pair[0].end().is_some_and(|end| end <= pair[1].line))
}

/// Finds where lines are, or returns `None` if the log does not have all of them. Expects ranges
/// that are sorted.
pub fn find_lines(content: &[u8], ranges: &[LineRange]) -> Option<Vec<Range<usize>>> {
    let mut position = 0;
    let mut line = 1;
    let mut skip_to = |target: u64| {
        while line < target {
            if position == content.len() {
                return None;
            }
            position = memchr::memchr(b'\n', &content[position..])
                .map_or(content.len(), |newline| position + newline + 1);
            line += 1;
        }
        Some(position)
    };

    ranges
        .iter()
        .map(|range| {
            let start = skip_to(range.line)?;
            let end = skip_to(range.end()?)?;
            (start < end).then_some(start..end)
        })
        .collect()
}

/// Splits a part of a log into its lines, without their line endings.
pub fn split_lines(part: &[u8]) -> impl Iterator<Item = &[u8]> {
    part.split_inclusive(|byte| *byte == b'\n').map(|line| {
        let line = line.strip_suffix(b"\n").unwrap_or(line);
        line.strip_suffix(b"\r").unwrap_or(line)
    })
}

/// Joins ranges that touch each other.
pub fn merge(spans: Vec<Range<usize>>) -> Vec<Range<usize>> {
    let mut merged: Vec<Range<usize>> = Vec::with_capacity(spans.len());
    for span in spans {
        match merged.last_mut() {
            Some(last) if last.end == span.start => last.end = span.end,
            _ => merged.push(span),
        }
    }

    merged
}

/// The bytes for the new text of some lines. Lines that did not change keep theirs, which may not
/// even be text.
pub fn rewrite(old: &[u8], text: &str) -> Vec<u8> {
    let mut known: HashMap<_, VecDeque<&[u8]>> = HashMap::new();
    for line in old.split_inclusive(|byte| *byte == b'\n') {
        let line = line.strip_suffix(b"\n").unwrap_or(line);
        let shown = String::from_utf8_lossy(line.strip_suffix(b"\r").unwrap_or(line));
        known.entry(shown).or_default().push_back(line);
    }

    let first = &old[..memchr::memchr(b'\n', old).unwrap_or(old.len())];
    let ends_with_return = first.ends_with(b"\r");
    let text = text.replace(['\r', '\0'], "");
    let mut new = Vec::with_capacity(text.len() + 1);

    for (index, line) in text.split('\n').enumerate() {
        if index > 0 {
            new.push(b'\n');
        }
        if let Some(line) = known.get_mut(line).and_then(VecDeque::pop_front) {
            new.extend_from_slice(line);
        } else {
            new.extend_from_slice(line.as_bytes());
            if ends_with_return {
                new.push(b'\r');
            }
        }
    }
    if old.ends_with(b"\n") {
        new.push(b'\n');
    } else if !old.ends_with(b"\r") && new.ends_with(b"\r") {
        // The end of a log that does not end with a line ending.
        new.pop();
    }

    new
}

pub fn fingerprint(content: &[u8]) -> u64 {
    let mut hasher = DefaultHasher::new();
    content.hash(&mut hasher);
    hasher.finish()
}

/// A part of a log that was replaced.
#[derive(Debug, PartialEq, Deserialize, Serialize)]
struct Splice {
    /// Where the new part starts in the changed log.
    start: usize,
    inserted: usize,
    removed: usize,
}

/// What it takes to turn a changed log back into the original.
#[derive(Debug, PartialEq, Deserialize, Serialize)]
pub struct Undo {
    /// The fingerprint of the changed log. Nothing else can be turned back.
    after: u64,
    splices: Vec<Splice>,
    /// All removed parts in a row, which are kept apart because they are not text.
    #[serde(skip)]
    pub removed: Vec<u8>,
}

/// Puts the same bytes in place of each span, which is nothing to delete them.
pub fn replace(content: &[u8], spans: &[Range<usize>], new: &[u8]) -> (Vec<u8>, Undo) {
    let removed: usize = spans.iter().map(|span| span.len()).sum();
    let mut changed = Vec::with_capacity(content.len() - removed + new.len() * spans.len());
    let mut undo = Undo {
        after: 0,
        splices: Vec::with_capacity(spans.len()),
        removed: Vec::with_capacity(removed),
    };
    let mut copied = 0;

    for span in spans {
        changed.extend_from_slice(&content[copied..span.start]);
        undo.splices.push(Splice {
            start: changed.len(),
            inserted: new.len(),
            removed: span.len(),
        });
        undo.removed.extend_from_slice(&content[span.clone()]);
        changed.extend_from_slice(new);
        copied = span.end;
    }
    changed.extend_from_slice(&content[copied..]);
    undo.after = fingerprint(&changed);

    (changed, undo)
}

impl Undo {
    /// The original log, or `None` if this is not the log that the change left behind.
    pub fn revert(&self, changed: &[u8]) -> Option<Vec<u8>> {
        if fingerprint(changed) != self.after {
            return None;
        }

        let mut content = Vec::with_capacity(changed.len() + self.removed.len());
        let mut removed = self.removed.as_slice();
        let mut copied = 0;
        for splice in &self.splices {
            let (part, rest) = removed.split_at_checked(splice.removed)?;
            content.extend_from_slice(changed.get(copied..splice.start)?);
            content.extend_from_slice(part);
            removed = rest;
            copied = splice.start.checked_add(splice.inserted)?;
        }
        content.extend_from_slice(changed.get(copied..)?);

        Some(content)
    }
}

/// Names lines for the activity log, such as `12-19, 25`.
pub fn describe(ranges: &[LineRange]) -> String {
    const MAX_LENGTH: usize = 200;

    let mut merged: Vec<(u64, u64)> = Vec::new();
    for range in ranges {
        let last = range.line + range.count - 1;
        match merged.last_mut() {
            Some((_, end)) if *end + 1 == range.line => *end = last,
            _ => merged.push((range.line, last)),
        }
    }

    let mut text = String::new();
    for (index, (first, last)) in merged.iter().enumerate() {
        if text.len() > MAX_LENGTH {
            text.push_str(", …");
            break;
        }
        if index > 0 {
            text.push_str(", ");
        }
        _ = write!(text, "{first}");
        if last > first {
            _ = write!(text, "-{last}");
        }
    }

    text
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::reader::{LineReader, line_text};
    use tokio::io::BufReader;

    const fn at(line: u64, count: u64) -> LineRange {
        LineRange { line, count }
    }

    /// Replaces or deletes lines, and checks that the change can be undone.
    fn change(content: &[u8], ranges: &[LineRange], text: Option<&str>) -> Vec<u8> {
        let spans = merge(find_lines(content, ranges).unwrap());
        let new = text.map_or_else(Vec::new, |text| {
            assert_eq!(spans.len(), 1);
            rewrite(&content[spans[0].clone()], text)
        });
        let (changed, undo) = replace(content, &spans, &new);
        assert_eq!(undo.revert(&changed).as_deref(), Some(content));

        changed
    }

    #[tokio::test]
    async fn counts_lines_like_the_viewer() {
        let long = "x".repeat(200_000);
        for content in [
            "one\ntwo\n\nfour".as_bytes(),
            b"one\r\n\r\nthree\r\n",
            b"\n\n",
            b"a\xff\xfe\nb\rc\n",
            b"",
            format!("a\n{long}\nb").as_bytes(),
        ] {
            let mut reader = LineReader::new(BufReader::with_capacity(7, content), u64::MAX);
            let mut count = 0;
            while let Some(line) = reader.next_line().await.unwrap() {
                count += 1;
                let span = find_lines(content, &[at(line.number, 1)])
                    .unwrap()
                    .remove(0);
                let part = &content[span];
                assert_eq!(
                    line.text,
                    line_text(part.strip_suffix(b"\n").unwrap_or(part))
                );
                assert_eq!(line.complete, part.ends_with(b"\n"));
            }
            assert_eq!(find_lines(content, &[at(count + 1, 1)]), None);
            assert_eq!(find_lines(content, &[at(count.max(1), 2)]), None);
        }
    }

    #[test]
    fn checks_ranges() {
        assert!(is_sorted(&[at(1, 1), at(2, 3), at(9, 1)]));
        for ranges in [
            &[at(0, 1)][..],
            &[at(1, 0)],
            &[at(u64::MAX, 1)],
            &[at(2, 1), at(1, 1)],
            &[at(1, 2), at(2, 1)],
        ] {
            assert!(!is_sorted(ranges), "{ranges:?}");
        }
    }

    #[test]
    fn deletes_lines() {
        let content = b"1\n2\n3\n4\n5";
        assert_eq!(change(content, &[at(1, 1)], None), b"2\n3\n4\n5");
        assert_eq!(change(content, &[at(2, 2)], None), b"1\n4\n5");
        assert_eq!(change(content, &[at(5, 1)], None), b"1\n2\n3\n4\n");
        assert_eq!(change(content, &[at(1, 5)], None), b"");
        assert_eq!(
            change(content, &[at(1, 1), at(2, 1), at(4, 1)], None),
            b"3\n5"
        );
    }

    #[test]
    fn changes_lines() {
        let content = b"1\n2\n3\n4";
        assert_eq!(change(content, &[at(2, 1)], Some("two")), b"1\ntwo\n3\n4");
        assert_eq!(change(content, &[at(2, 1)], Some("a\nb")), b"1\na\nb\n3\n4");
        assert_eq!(change(content, &[at(1, 1), at(2, 2)], Some("a")), b"a\n4");
        assert_eq!(change(content, &[at(2, 1)], Some("")), b"1\n\n3\n4");
        assert_eq!(change(content, &[at(4, 1)], Some("a\nb")), b"1\n2\n3\na\nb");
        assert_eq!(change(content, &[at(2, 2)], Some("2\n3")), content);
    }

    #[test]
    fn keeps_line_endings() {
        let content = b"1\r\n2\r\n3";
        assert_eq!(
            change(content, &[at(1, 1)], Some("a\r\nb")),
            b"a\r\nb\r\n2\r\n3"
        );
        assert_eq!(change(content, &[at(2, 2)], Some("2\nx")), b"1\r\n2\r\nx");
        assert_eq!(change(content, &[at(2, 2)], Some("2\n3")), content);
        assert_eq!(
            change(b"1\n2\n", &[at(1, 1)], Some("a\r\nb\0")),
            b"a\nb\n2\n"
        );
    }

    #[test]
    fn leaves_bytes_that_are_not_text_alone() {
        let content = b"a\xff\nb\nc\xfe\r\nd\n";
        assert_eq!(change(content, &[at(2, 1)], None), b"a\xff\nc\xfe\r\nd\n");
        assert_eq!(
            change(content, &[at(1, 3)], Some("new\na\u{fffd}\nc\u{fffd}")),
            b"new\na\xff\nc\xfe\r\nd\n"
        );
    }

    #[test]
    fn undoes_only_the_last_change() {
        let content = b"1\n2\n3\n";
        let (once, first) = replace(content, &find_lines(content, &[at(1, 1)]).unwrap(), b"");
        let (twice, second) = replace(&once, &find_lines(&once, &[at(1, 1)]).unwrap(), b"");

        assert_eq!(first.revert(&twice), None);
        assert_eq!(second.revert(&twice).as_ref(), Some(&once));
        assert_eq!(first.revert(&once).unwrap(), content);
        assert_eq!(first.revert(b"2\n3\n4\n"), None);
    }

    #[test]
    fn names_lines() {
        assert_eq!(describe(&[at(12, 1), at(13, 7), at(25, 1)]), "12-19, 25");
        let many: Vec<_> = (1..10_000).map(|line| at(line * 2, 1)).collect();
        let text = describe(&many);
        assert!(text.len() < 250 && text.ends_with(", …"));
    }
}
