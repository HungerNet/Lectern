//! Keeps single users, and connections that are slow or gone, from using up what all share.

use std::{
    collections::HashMap,
    hash::Hash,
    io::{self, Write},
    sync::Arc,
    time::Duration,
};
use tokio::{
    io::{AsyncWrite, AsyncWriteExt},
    runtime::Handle,
    sync::Semaphore,
};

/// Hands out a number of permits to each user.
pub struct PerUser<K = uuid::Uuid> {
    permits: usize,
    users: parking_lot::Mutex<Option<HashMap<K, Arc<Semaphore>>>>,
}

impl<K: Eq + Hash> PerUser<K> {
    pub const fn new(permits: usize) -> Self {
        Self {
            permits,
            users: parking_lot::Mutex::new(None),
        }
    }

    pub fn of(&self, user: K) -> Arc<Semaphore> {
        let mut users = self.users.lock();
        let users = users.get_or_insert_default();
        // A permit in use holds on to its semaphore, so nobody needs the others.
        users.retain(|_, semaphore| Arc::strong_count(semaphore) > 1);

        users
            .entry(user)
            .or_insert_with(|| Arc::new(Semaphore::new(self.permits)))
            .clone()
    }
}

/// Writes to a connection from a blocking thread, and gives up if the other side does not take
/// what was written in time.
pub struct TimedWriter<W> {
    /// Dropped once it fails, because a ZIP archive that is dropped tries to write its end, which
    /// would wait again.
    writer: Option<W>,
    runtime: Handle,
    timeout: Duration,
}

impl<W> TimedWriter<W> {
    pub fn new(writer: W, runtime: Handle, timeout: Duration) -> Self {
        Self {
            writer: Some(writer),
            runtime,
            timeout,
        }
    }
}

impl<W: AsyncWrite + Unpin> TimedWriter<W> {
    fn in_time(&mut self, work: impl AsyncFnOnce(&mut W) -> io::Result<()>) -> io::Result<()> {
        let mut writer = self.writer.take().ok_or(io::ErrorKind::BrokenPipe)?;
        self.runtime.block_on(async {
            tokio::time::timeout(self.timeout, work(&mut writer))
                .await
                .unwrap_or_else(|_| Err(io::ErrorKind::TimedOut.into()))
        })?;
        self.writer = Some(writer);

        Ok(())
    }
}

impl<W: AsyncWrite + Unpin> Write for TimedWriter<W> {
    /// Writes everything, because single bytes would be enough to keep a connection open forever.
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.in_time(async |writer| writer.write_all(bytes).await)?;

        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        self.in_time(async |writer| writer.flush().await)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncReadExt;

    #[test]
    fn users_do_not_take_permits_from_each_other() {
        let limit = PerUser::new(1);
        let first = limit.of(1).try_acquire_owned().unwrap();
        assert!(limit.of(1).try_acquire_owned().is_err());
        assert!(limit.of(2).try_acquire_owned().is_ok());

        drop(first);
        assert!(limit.of(1).try_acquire_owned().is_ok());
        limit.of(3);
        assert_eq!(limit.users.lock().as_ref().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn gives_up_on_a_connection_that_takes_nothing() {
        let (mut reader, writer) = tokio::io::duplex(4);
        let mut writer = TimedWriter::new(writer, Handle::current(), Duration::from_millis(50));
        let written = tokio::task::spawn_blocking(move || {
            writer.write_all(b"1234").unwrap();
            [b"5678", b"9012"].map(|bytes| writer.write_all(bytes).unwrap_err().kind())
        });
        assert_eq!(
            written.await.unwrap(),
            [io::ErrorKind::TimedOut, io::ErrorKind::BrokenPipe]
        );

        let mut read = Vec::new();
        reader.read_to_end(&mut read).await.unwrap();
        assert_eq!(read, b"1234");
    }
}
