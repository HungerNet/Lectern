//! Packs logs into a ZIP archive.

use crate::files::LogPath;
use chrono::{DateTime, Datelike, Local, Timelike};
use std::{
    collections::HashSet,
    io::{Read, Write},
};
use zip::{ZipWriter, write::SimpleFileOptions};

/// Writes an archive in one go, so it can be sent while it is packed. An error leaves behind an
/// archive that opens but lacks some logs, which the caller has to keep from passing as complete.
pub fn pack<R: Read>(
    writer: impl Write,
    logs: impl IntoIterator<Item = (LogPath, DateTime<Local>)>,
    mut open: impl FnMut(&LogPath) -> Result<R, anyhow::Error>,
) -> Result<(), anyhow::Error> {
    let mut archive = ZipWriter::new_stream(writer);
    let mut names = HashSet::new();

    for (log, modified) in logs {
        let mut contents = open(&log)?;
        let mut options = SimpleFileOptions::default();
        if let Some(modified) = to_zip_time(modified) {
            options = options.last_modified_time(modified);
        }

        archive.start_file(entry_name(&log, &mut names), options)?;
        std::io::copy(&mut contents, &mut archive)?;
    }
    archive.finish()?.flush()?;

    Ok(())
}

/// Logs are packed without their own compression. Without it, two of them may share a name.
fn entry_name(log: &LogPath, names: &mut HashSet<String>) -> String {
    let path = log.path();
    let mut name = path.strip_suffix(".gz").unwrap_or(&path).to_owned();
    while !names.insert(name.clone()) {
        name = format!("{name}.1");
    }

    name
}

/// ZIP archives know no time zones, and no time before 1980.
fn to_zip_time(time: DateTime<Local>) -> Option<zip::DateTime> {
    zip::DateTime::from_date_and_time(
        time.year().try_into().ok()?,
        time.month().try_into().ok()?,
        time.day().try_into().ok()?,
        time.hour().try_into().ok()?,
        time.minute().try_into().ok()?,
        time.second().try_into().ok()?,
    )
    .ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn logs(paths: &[&str]) -> Vec<(LogPath, DateTime<Local>)> {
        paths
            .iter()
            .map(|path| (LogPath::parse(path).unwrap(), Local::now()))
            .collect()
    }

    #[test]
    fn packs_every_log() {
        let mut bytes = Vec::new();
        let logs = logs(&[
            "logs/latest.log",
            "logs/debug.log",
            "logs/debug.log.gz",
            "crash-reports/crash-1.txt",
        ]);
        pack(&mut bytes, logs, |log| Ok(Cursor::new(log.path()))).unwrap();

        let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        let mut packed = Vec::new();
        for index in 0..archive.len() {
            let mut file = archive.by_index(index).unwrap();
            let mut contents = String::new();
            file.read_to_string(&mut contents).unwrap();
            packed.push((
                String::from_utf8_lossy(file.name_raw()).into_owned(),
                contents,
            ));
        }
        assert_eq!(
            packed,
            [
                ("logs/latest.log", "logs/latest.log"),
                ("logs/debug.log", "logs/debug.log"),
                ("logs/debug.log.1", "logs/debug.log.gz"),
                ("crash-reports/crash-1.txt", "crash-reports/crash-1.txt"),
            ]
            .map(|(name, contents)| (name.to_owned(), contents.to_owned()))
        );
    }

    #[test]
    fn fails_when_a_log_cannot_be_read() {
        let logs = logs(&["logs/latest.log", "logs/debug.log"]);
        let packed = pack(Vec::new(), logs, |log| match log.name.as_str() {
            "debug.log" => Err(anyhow::anyhow!("gone")),
            _ => Ok(Cursor::new("text")),
        });
        assert!(packed.is_err());
    }
}
