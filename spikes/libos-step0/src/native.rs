use super::*;
use std::{
    panic::{catch_unwind, AssertUnwindSafe},
    sync::{Condvar, Mutex},
    thread,
};

pub(super) struct Join<T>(thread::JoinHandle<Result<T, ThreadError>>);

impl<T> Join<T> {
    pub(super) fn join(self) -> Result<T, ThreadError> {
        self.0.join().expect("Native 门面未捕获线程 panic")
    }
}

pub(super) fn spawn<T: Send + 'static>(
    world: World,
    id: NonZeroU64,
    task: impl FnOnce() -> T + Send + 'static,
) -> Result<Join<T>, ThreadError> {
    thread::Builder::new()
        .spawn(move || {
            match catch_unwind(AssertUnwindSafe(|| enter(id, &TlsTable::default(), task))) {
                Ok(output) => match world.fault() {
                    Some(fault) => Err(ThreadError::Aborted(fault)),
                    None => Ok(output),
                },
                Err(_reported_by_panic_hook) => Err(ThreadError::Aborted(world.abort(id))),
            }
        })
        .map(Join)
        .map_err(|_| ThreadError::HostSpawn)
}

pub(super) struct Word {
    pub atom: AtomicU32,
    mutex: Mutex<()>,
    changed: Condvar,
}

impl Word {
    pub const fn new(value: u32) -> Self {
        Self {
            atom: AtomicU32::new(value),
            mutex: Mutex::new(()),
            changed: Condvar::new(),
        }
    }

    pub fn wait(&self, expected: u32, timeout_ns: i64) -> Result<i32, ThreadError> {
        assert_eq!(timeout_ns, -1);
        let guard = self.mutex.lock().unwrap();
        if self.atom.load(Acquire) != expected {
            return Ok(1);
        }
        drop(self.changed.wait(guard).unwrap());
        Ok(0)
    }

    pub fn wake(&self, count: u32) {
        let _guard = self.mutex.lock().unwrap();
        if count == 1 {
            self.changed.notify_one();
        } else {
            self.changed.notify_all();
        }
    }
}
