#![cfg_attr(target_arch = "wasm32", feature(stdarch_wasm_atomic_wait))]

use std::{
    any::Any,
    cell::{Cell, RefCell},
    num::NonZeroU64,
    sync::{
        atomic::{AtomicU32, AtomicU64, Ordering::*},
        Arc, OnceLock,
    },
};

#[cfg(not(target_arch = "wasm32"))]
mod native;
#[cfg(target_arch = "wasm32")]
mod scenarios;
#[cfg(target_arch = "wasm32")]
mod wasm;

#[cfg(not(target_arch = "wasm32"))]
use native as platform;
#[cfg(target_arch = "wasm32")]
use wasm as platform;

mod wake_probe;
pub use wake_probe::wake_probe;

const FAULT_BIT: u32 = 1 << 31;
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

fn next_id() -> NonZeroU64 {
    NonZeroU64::new(NEXT_ID.fetch_add(1, Relaxed)).expect("逻辑线程 ID 耗尽")
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Fault {
    pub thread_id: NonZeroU64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum ThreadError {
    BlockingForbiddenOnHostMainThread = 1,
    Aborted(Fault) = 2,
    SelfJoin = 3,
    HostSpawn = 4,
}

#[derive(Clone, Default)]
pub struct World(Arc<FaultState>);

#[derive(Default)]
struct FaultState {
    first: AtomicU64,
    barrier: OnceLock<Arc<PhaseBarrier>>,
}

impl World {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn watch(&self, barrier: &Arc<PhaseBarrier>) {
        assert!(
            self.0.barrier.set(barrier.clone()).is_ok(),
            "小样每个 World 只登记一个屏障"
        );
        if let Some(fault) = self.fault() {
            barrier.abort(fault);
        }
    }

    fn fault(&self) -> Option<Fault> {
        NonZeroU64::new(self.0.first.load(Acquire)).map(|thread_id| Fault { thread_id })
    }

    fn abort(&self, id: NonZeroU64) -> Fault {
        let first = self.0.first.compare_exchange(0, id.get(), AcqRel, Acquire);
        let fault = Fault {
            thread_id: first.err().and_then(NonZeroU64::new).unwrap_or(id),
        };
        if let Some(barrier) = self.0.barrier.get() {
            barrier.abort(fault);
        }
        fault
    }

    pub fn spawn<T: Send + 'static>(
        &self,
        task: impl FnOnce() -> T + Send + 'static,
    ) -> Result<JoinHandle<T>, ThreadError> {
        if let Some(fault) = self.fault() {
            return Err(ThreadError::Aborted(fault));
        }
        let id = next_id();
        Ok(JoinHandle {
            id,
            inner: platform::spawn(self.clone(), id, task)?,
        })
    }
}

pub struct JoinHandle<T> {
    id: NonZeroU64,
    inner: platform::Join<T>,
}

impl<T: Send + 'static> JoinHandle<T> {
    pub fn id(&self) -> NonZeroU64 {
        self.id
    }

    pub fn join(self) -> Result<T, ThreadError> {
        if CURRENT_ID.get() == self.id.get() {
            return Err(ThreadError::SelfJoin);
        }
        self.inner.join()
    }
}

#[doc(hidden)]
#[derive(Default)]
pub struct TlsTable(RefCell<Vec<(usize, Box<dyn Any + Send>)>>);

impl Drop for TlsTable {
    fn drop(&mut self) {
        while let Some((_, value)) = self.0.get_mut().pop() {
            drop(value);
        }
    }
}

std::thread_local! {
    static CURRENT_ID: Cell<u64> = const { Cell::new(0) };
    static CURRENT_TLS: Cell<*const TlsTable> = const { Cell::new(std::ptr::null()) };
}

fn enter<T>(id: NonZeroU64, table: &TlsTable, run: impl FnOnce() -> T) -> T {
    struct Reset;
    impl Drop for Reset {
        fn drop(&mut self) {
            CURRENT_TLS.set(std::ptr::null());
            CURRENT_ID.set(0);
        }
    }
    assert_eq!(CURRENT_ID.replace(id.get()), 0);
    let _reset = Reset;
    CURRENT_TLS.set(table);
    let output = run();
    loop {
        let entry = table.0.borrow_mut().pop();
        let Some((_, value)) = entry else { break };
        drop(value);
    }
    output
}

pub struct LocalKey<T>(pub std::marker::PhantomData<fn() -> T>, pub AtomicU64);

#[macro_export]
macro_rules! local_key {
    (static $name:ident: $ty:ty) => {
        static $name: $crate::LocalKey<$ty> = $crate::LocalKey(
            std::marker::PhantomData,
            std::sync::atomic::AtomicU64::new(0),
        );
    };
}

impl<T: Send + 'static> LocalKey<T> {
    pub fn set(&'static self, value: T) -> Result<(), &'static str> {
        let address = &self.1 as *const AtomicU64 as usize;
        let table = unsafe { CURRENT_TLS.get().as_ref() }.ok_or("LocalKey 缺少当前逻辑线程")?;
        let mut entries = table.0.borrow_mut();
        if entries.iter().any(|(key, _)| *key == address) {
            return Err("小样 LocalKey 每个逻辑线程只初始化一次");
        }
        entries.push((address, Box::new(value)));
        Ok(())
    }
}

// 小样以单次相位覆盖等待、完成与熔断三个路径。
pub struct PhaseBarrier {
    arrivals: platform::Word,
    phase: platform::Word,
    done: platform::Word,
    remaining: AtomicU32,
    fault_id: AtomicU64,
}

impl Default for PhaseBarrier {
    fn default() -> Self {
        Self::new()
    }
}

impl PhaseBarrier {
    pub const fn new() -> Self {
        Self {
            arrivals: platform::Word::new(0),
            phase: platform::Word::new(0),
            done: platform::Word::new(0),
            remaining: AtomicU32::new(0),
            fault_id: AtomicU64::new(0),
        }
    }

    fn abort(&self, fault: Fault) {
        let _ = self
            .fault_id
            .compare_exchange(0, fault.thread_id.get(), AcqRel, Acquire);
        for word in [&self.phase, &self.arrivals, &self.done] {
            word.atom.fetch_or(FAULT_BIT, AcqRel);
            word.wake(u32::MAX);
        }
    }

    fn wait_until(
        &self,
        word: &platform::Word,
        reached: impl Fn(u32) -> bool,
    ) -> Result<(), Fault> {
        loop {
            let value = word.atom.load(Acquire);
            if value & FAULT_BIT != 0 {
                return Err(Fault {
                    thread_id: NonZeroU64::new(self.fault_id.load(Acquire)).unwrap(),
                });
            }
            if reached(value) {
                return Ok(());
            }
            word.wait(value, -1).expect("参与屏障的线程必须允许阻塞");
        }
    }

    pub fn participate(&self, run: impl FnOnce()) -> Result<(), Fault> {
        self.arrivals.atom.fetch_add(1, AcqRel);
        self.arrivals.wake(1);
        self.wait_until(&self.phase, |phase| phase > 0)?;
        run();
        if self.remaining.fetch_sub(1, AcqRel) == 1 {
            self.done.atom.fetch_or(1, AcqRel);
            self.done.wake(1);
        }
        self.wait_until(&self.phase, |phase| phase == 3)
    }

    pub fn coordinate(&self, count: u32) -> Result<(), Fault> {
        self.coordinate_with(count, || {})
    }

    fn coordinate_with(&self, count: u32, all_arrived: impl FnOnce()) -> Result<(), Fault> {
        self.wait_until(&self.arrivals, |arrivals| arrivals == count)?;
        all_arrived();
        self.remaining.store(count, Release);
        self.phase.atom.fetch_or(1, AcqRel);
        self.phase.wake(u32::MAX);
        self.wait_until(&self.done, |done| done == 1)?;
        let prev = self.phase.atom.fetch_or(2, AcqRel);
        assert_eq!(prev, 1);
        self.phase.wake(u32::MAX);
        Ok(())
    }

    #[cfg(target_arch = "wasm32")]
    fn arrived(&self) -> u32 {
        self.arrivals.atom.load(Acquire) & !FAULT_BIT
    }
}
