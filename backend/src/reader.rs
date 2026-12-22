//! Reads log lines from a stream without trusting its size: archives are compressed, so a small
//! file can expand to far more than the panel should hold in memory.

use std::collections::VecDeque;
use tokio::io::{AsyncBufRead, AsyncBufReadExt};

/// Longer lines are cut in the viewer and in search results. Downloads always contain all of it.
const MAX_LINE_BYTES: usize = 64 * 1024;

#[derive(Debug, PartialEq, Eq)]
pub struct Line {
    pub number: u64,
    pub text: String,
    /// Whether the line ended with a newline, so nothing more will be added to it.
    pub complete: bool,
}

pub struct LineReader<R> {
    reader: R,
    number: u64,
    scanned: u64,
    max_scan: u64,
}

impl<R: AsyncBufRead + Unpin> LineReader<R> {
    pub fn new(reader: R, max_scan: u64) -> Self {
        Self {
            reader,
            number: 0,
            scanned: 0,
            max_scan,
        }
    }

    pub fn hit_scan_limit(&self) -> bool {
        self.scanned >= self.max_scan
    }

    pub async fn next_line(&mut self) -> std::io::Result<Option<Line>> {
        if self.hit_scan_limit() {
            return Ok(None);
        }

        let mut bytes = Vec::new();
        let mut cut = false;
        let mut read_any = false;
        let mut complete = false;

        while !complete && !self.hit_scan_limit() {
            let buffer = self.reader.fill_buf().await?;
            if buffer.is_empty() {
                break;
            }
            read_any = true;

            let newline = memchr::memchr(b'\n', buffer);
            let content = &buffer[..newline.unwrap_or(buffer.len())];
            let take = content.len().min(MAX_LINE_BYTES - bytes.len());
            bytes.extend_from_slice(&content[..take]);
            cut |= take < content.len();
            complete = newline.is_some();

            let consumed = content.len() + usize::from(complete);
            self.reader.consume(consumed);
            self.scanned += consumed as u64;
        }

        if !read_any {
            return Ok(None);
        }
        self.number += 1;

        Ok(Some(Line {
            number: self.number,
            text: decode(&bytes, cut),
            complete,
        }))
    }
}

fn decode(bytes: &[u8], cut: bool) -> String {
    let bytes = bytes.strip_suffix(b"\r").unwrap_or(bytes);
    let mut text = String::from_utf8_lossy(bytes).into_owned();
    if cut {
        text.push('…');
    }

    text
}

/// The text that a `LineReader` returns for a line.
pub fn line_text(line: &[u8]) -> String {
    let shown = &line[..line.len().min(MAX_LINE_BYTES)];
    decode(shown, shown.len() < line.len())
}

/// Which part of a log to return when it is too big to send whole.
#[derive(Clone, Copy, Debug)]
pub enum Anchor {
    End,
    Line(u64),
}

/// How many lines before a requested line are kept for context.
const LINES_BEFORE_ANCHOR: u64 = 2_000;

#[derive(Debug, Default)]
pub struct Window {
    pub lines: Vec<Line>,
    pub cut_start: bool,
    pub cut_end: bool,
}

pub async fn read_window<R: AsyncBufRead + Unpin>(
    reader: &mut LineReader<R>,
    anchor: Anchor,
    max_bytes: usize,
) -> std::io::Result<Window> {
    let mut lines: VecDeque<Line> = VecDeque::new();
    let mut bytes = 0;
    let mut cut_start = false;
    let mut cut_end = false;

    while let Some(line) = reader.next_line().await? {
        bytes += line.text.len() + 1;
        lines.push_back(line);

        while bytes > max_bytes && lines.len() > 1 {
            let keep_from = match anchor {
                Anchor::End => u64::MAX,
                Anchor::Line(line) => line.saturating_sub(LINES_BEFORE_ANCHOR),
            };
            if lines.front().is_some_and(|line| line.number >= keep_from) {
                cut_end = true;
                break;
            }
            if let Some(line) = lines.pop_front() {
                bytes -= line.text.len() + 1;
                cut_start = true;
            }
        }
        if cut_end {
            break;
        }
    }

    Ok(Window {
        lines: lines.into(),
        cut_start,
        cut_end: cut_end || reader.hit_scan_limit(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::BufReader;

    fn numbered(count: u64) -> String {
        (1..=count).map(|n| format!("line {n:05}\n")).collect()
    }

    async fn window(text: &str, anchor: Anchor, max_bytes: usize) -> Window {
        let mut reader = LineReader::new(BufReader::with_capacity(7, text.as_bytes()), u64::MAX);
        read_window(&mut reader, anchor, max_bytes).await.unwrap()
    }

    #[tokio::test]
    async fn splits_lines_across_buffers() {
        let window = window("a long first line\r\n\nlast", Anchor::End, 1000).await;
        let lines: Vec<_> = window
            .lines
            .iter()
            .map(|line| (line.number, line.text.as_str(), line.complete))
            .collect();
        assert_eq!(
            lines,
            [
                (1, "a long first line", true),
                (2, "", true),
                (3, "last", false)
            ]
        );
        assert!(!window.cut_start && !window.cut_end);
    }

    #[tokio::test]
    async fn keeps_the_end_of_a_big_log() {
        let window = window(&numbered(100), Anchor::End, 55).await;
        assert_eq!(window.lines.first().unwrap().number, 96);
        assert_eq!(window.lines.last().unwrap().number, 100);
        assert!(window.cut_start && !window.cut_end);
    }

    #[tokio::test]
    async fn keeps_the_lines_around_an_anchor() {
        let window = window(&numbered(9_000), Anchor::Line(5_000), 11 * 3_000).await;
        assert_eq!(window.lines.first().unwrap().number, 3_000);
        assert!(window.lines.iter().any(|line| line.number == 5_000));
        assert!(window.cut_start && window.cut_end);
    }

    #[tokio::test]
    async fn anchor_past_the_end_still_returns_the_end() {
        let window = window(&numbered(100), Anchor::Line(90_000), 55).await;
        assert_eq!(window.lines.last().unwrap().number, 100);
    }

    #[tokio::test]
    async fn stops_at_the_scan_limit_and_cuts_long_lines() {
        let text = "x".repeat(MAX_LINE_BYTES * 3);
        let mut reader = LineReader::new(BufReader::new(text.as_bytes()), u64::MAX);
        let line = reader.next_line().await.unwrap().unwrap();
        assert_eq!(line.text.chars().count(), MAX_LINE_BYTES + 1);
        assert_eq!(reader.next_line().await.unwrap(), None);

        let text = numbered(1000);
        let mut reader = LineReader::new(BufReader::with_capacity(16, text.as_bytes()), 64);
        while reader.next_line().await.unwrap().is_some() {}
        assert!(reader.hit_scan_limit() && reader.number < 10);
    }
}
