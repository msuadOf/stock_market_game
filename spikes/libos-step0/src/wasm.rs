use super::*;
use std::{
    arch::wasm32::{memory_atomic_notify, memory_atomic_wait32},
    cell::UnsafeCell,
    collections::VecDeque,
    marker::PhantomData,
    sync::{atomic::AtomicUsize, Mutex},
};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = globalThis, js_name = stackGate)]
    fn stack_gate();
    #[wasm_bindgen(js_namespace = globalThis, js_name = canBlock)]
    fn can_block() -> bool;
    #[wasm_bindgen(js_namespace = globalThis, js_name = growTo)]
    fn grow_to(target: u32);
    #[wasm_bindgen(js_namespace = globalThis, js_name = workerReady)]
    fn worker_ready();
    #[wasm_bindgen(js_namespace = globalThis, js_name = localTimeNs)]
    fn local_time_ns() -> f64;
}

pub(super) struct Word {
    pub atom: AtomicU32,
}

impl Word {
    pub const fn new(value: u32) -> Self {
        Self {
            atom: AtomicU32::new(value),
        }
    }

    pub fn wait(&self, expected: u32, timeout_ns: i64) -> Result<i32, ThreadError> {
        if !can_block() {
            return Err(ThreadError::BlockingForbiddenOnHostMainThread);
        }
        Ok(unsafe { memory_atomic_wait32(self.atom.as_ptr().cast(), expected as i32, timeout_ns) })
    }

    pub fn wake(&self, count: u32) {
        unsafe { memory_atomic_notify(self.atom.as_ptr().cast(), count) };
    }
}

static CLOCK: AtomicU64 = AtomicU64::new(0);

pub(super) fn now() -> u64 {
    let local = local_time_ns() as u64;
    local.max(CLOCK.fetch_max(local, Relaxed))
}

const QUEUED: u32 = 0;
const RUNNING: u32 = 1;
const COMPLETED: u32 = 2;
const ABORTED: u32 = 3;
type Output = Box<dyn Any + Send>;
type Task = Box<dyn FnMut() -> Output + Send>;

struct Tcb {
    id: NonZeroU64,
    state: Word,
    world: World,
    task: UnsafeCell<Task>,
    output: Mutex<Option<Output>>,
    tls: UnsafeCell<TlsTable>,
}

// 只有完成 Queued → Running 的执行者能访问 TlsTable，终结状态发布前结束访问。
unsafe impl Sync for Tcb {}

impl Drop for Tcb {
    fn drop(&mut self) {
        RELEASED.atom.fetch_add(1, AcqRel);
        RELEASED.wake(1);
    }
}

pub(super) struct Join<T>(Arc<Tcb>, PhantomData<T>);

impl<T: Send + 'static> Join<T> {
    pub(super) fn join(self) -> Result<T, ThreadError> {
        if !can_block() {
            return Err(ThreadError::BlockingForbiddenOnHostMainThread);
        }
        loop {
            let state = self.0.state.atom.load(Acquire);
            match state {
                COMPLETED => {
                    let value = self
                        .0
                        .output
                        .lock()
                        .unwrap()
                        .take()
                        .expect("Completed 缺少 output");
                    return Ok(*value.downcast::<T>().expect("output 类型与 Join 不匹配"));
                }
                ABORTED => return Err(ThreadError::Aborted(self.0.world.fault().unwrap())),
                _ => {
                    self.0.state.wait(state, -1)?;
                }
            }
        }
    }
}

const DORMANT: u32 = 0;
const IDLE_SLEEPING: u32 = 1;
const ASSIGNED_DIRECT: u32 = 2;
const ASSIGNED_READY: u32 = 3;
const RETIRING: u32 = 4;
const POISONED: u32 = 5;
pub(super) const BASELINE: u32 = 16;
const SLOT_COUNT: usize = 4096;

pub(super) struct WorkerSlot {
    doorbell: Word,
    direct_tcb: AtomicUsize,
    active_tcb: AtomicUsize,
    next_idle: AtomicU32,
    idle_since: AtomicU64,
    first_ready: AtomicU64,
}

impl WorkerSlot {
    const fn new(state: u32) -> Self {
        Self {
            doorbell: Word::new(state),
            direct_tcb: AtomicUsize::new(0),
            active_tcb: AtomicUsize::new(0),
            next_idle: AtomicU32::new(0),
            idle_since: AtomicU64::new(0),
            first_ready: AtomicU64::new(0),
        }
    }

    pub(super) const fn race_candidate() -> Self {
        Self::new(IDLE_SLEEPING)
    }

    pub(super) fn try_assign(&self) -> bool {
        self.doorbell
            .atom
            .compare_exchange(IDLE_SLEEPING, ASSIGNED_DIRECT, AcqRel, Acquire)
            .is_ok()
    }

    pub(super) fn try_retire(&self) -> bool {
        self.doorbell
            .atom
            .compare_exchange(IDLE_SLEEPING, RETIRING, AcqRel, Acquire)
            .is_ok()
    }

    pub(super) fn take_assignment(&self) -> usize {
        loop {
            let state = self.doorbell.atom.load(Acquire);
            match state {
                ASSIGNED_READY => return self.direct_tcb.swap(0, AcqRel),
                ASSIGNED_DIRECT => self.doorbell.wait(state, -1).unwrap(),
                _ => panic!("竞争槽缺少已获胜的分派"),
            };
        }
    }
}

static SLOTS: [WorkerSlot; SLOT_COUNT] = [const { WorkerSlot::new(DORMANT) }; SLOT_COUNT];
static IDLE: AtomicU64 = AtomicU64::new(0);
static QUEUE: Mutex<VecDeque<usize>> = Mutex::new(VecDeque::new());
static QUEUED_COUNT: AtomicU32 = AtomicU32::new(0);
static DEMAND: AtomicU32 = AtomicU32::new(1);
pub(super) static COMPLETED_COUNT: AtomicU32 = AtomicU32::new(0);
pub(super) static RELEASED: Word = Word::new(0);
pub(super) static CANARY_FAULTS: AtomicU32 = AtomicU32::new(0);
static ACTIVE: AtomicU32 = AtomicU32::new(0);
static POISONED_COUNT: AtomicU32 = AtomicU32::new(0);
pub(super) static SINGLE_USE: AtomicU32 = AtomicU32::new(0);
pub(super) const TTL_NS: u64 = 300_000_000;

std::thread_local! {
    static SLOT_ID: Cell<u32> = const { Cell::new(0) };
    static CANARY: Cell<u32> = const { Cell::new(0) };
}

pub(super) fn current_slot() -> u32 {
    SLOT_ID.get()
}

fn slot(id: u32) -> &'static WorkerSlot {
    &SLOTS[id as usize]
}

fn idle_since(id: u32) -> u64 {
    slot(id).idle_since.load(Acquire)
}

pub(super) fn first_ready(id: u32) -> u64 {
    slot(id).first_ready.load(Acquire)
}

fn next_head(head: u64, id: u32) -> u64 {
    ((head >> 32).wrapping_add(1) << 32) | u64::from(id)
}

fn claim() -> Option<&'static WorkerSlot> {
    let mut head = IDLE.load(SeqCst);
    while head as u32 != 0 {
        let worker = slot(head as u32);
        // CAS 前槽位存活。只有头部带相同 ABA 序号时才采纳 next_idle。
        let next = worker.next_idle.load(Relaxed);
        match IDLE.compare_exchange_weak(head, next_head(head, next), SeqCst, SeqCst) {
            Ok(_) => {
                if worker.try_assign() {
                    return Some(worker);
                }
                head = IDLE.load(SeqCst);
            }
            Err(actual) => head = actual,
        }
    }
    None
}

pub(super) fn assign(worker: &WorkerSlot, task: usize) {
    worker.direct_tcb.store(task, Relaxed);
    worker.doorbell.atom.store(ASSIGNED_READY, Release);
    worker.doorbell.wake(1);
}

fn pump_pending() {
    if QUEUED_COUNT.load(SeqCst) == 0 {
        return;
    }
    let mut queue = QUEUE.lock().unwrap();
    while !queue.is_empty() {
        let Some(worker) = claim() else { break };
        let task = queue.pop_front().unwrap();
        QUEUED_COUNT.fetch_sub(1, SeqCst);
        assign(worker, task);
    }
}

fn publish(id: u32) {
    let worker = slot(id);
    let time = now();
    let _ = worker
        .first_ready
        .compare_exchange(0, time, Release, Relaxed);
    worker.idle_since.store(time, Release);
    worker.doorbell.atom.store(IDLE_SLEEPING, Release);
    let mut head = IDLE.load(SeqCst);
    loop {
        worker.next_idle.store(head as u32, Relaxed);
        match IDLE.compare_exchange_weak(head, next_head(head, id), SeqCst, SeqCst) {
            Ok(_) => break,
            Err(actual) => head = actual,
        }
    }
    // 入睡方先发布 Idle，入队方先发布 Pending，双方再重查对方。
    pump_pending();
}

fn new_tcb(world: World, id: NonZeroU64, task: Task) -> Arc<Tcb> {
    Arc::new(Tcb {
        id,
        state: Word::new(QUEUED),
        world,
        task: UnsafeCell::new(task),
        output: Mutex::new(None),
        tls: UnsafeCell::new(TlsTable::default()),
    })
}

pub(super) fn spawn<T: Send + 'static>(
    world: World,
    id: NonZeroU64,
    task: impl FnOnce() -> T + Send + 'static,
) -> Result<Join<T>, ThreadError> {
    let mut task = Some(task);
    let tcb = new_tcb(
        world,
        id,
        Box::new(move || Box::new(task.take().unwrap()())),
    );
    let task = Arc::into_raw(tcb.clone()) as usize;
    DEMAND.fetch_add(1, AcqRel);
    if let Some(worker) = claim() {
        assign(worker, task);
    } else {
        {
            let mut queue = QUEUE.lock().unwrap();
            queue.push_back(task);
            QUEUED_COUNT.fetch_add(1, SeqCst);
        }
        pump_pending();
        if QUEUED_COUNT.load(SeqCst) > 0 {
            grow_to(DEMAND.load(Acquire));
        }
    }
    Ok(Join(tcb, PhantomData))
}

#[wasm_bindgen]
pub fn demand_address() -> u32 {
    DEMAND.as_ptr() as u32
}

#[wasm_bindgen]
pub fn slot_state(id: u32) -> u32 {
    slot(id).doorbell.atom.load(Acquire)
}

#[wasm_bindgen]
pub fn configure(single_use: bool) {
    SINGLE_USE.store(u32::from(single_use), Release);
}

pub(super) fn snapshot(key: u32) -> u32 {
    match key {
        0 => ACTIVE.load(Acquire),
        1 => QUEUED_COUNT.load(Acquire),
        2 => RELEASED.atom.load(Acquire),
        3 => POISONED_COUNT.load(Acquire),
        _ => panic!("未知计数器"),
    }
}

fn canary_byte(id: u32, index: u32) -> u8 {
    ((0xc0de_dead_beef_cafe_u64 ^ u64::from(id)) >> (8 * (index % 8))) as u8
}

#[wasm_bindgen]
pub fn init_slot(id: u32, stack_low: u32) {
    SLOT_ID.set(id);
    CANARY.set(stack_low);
    for index in 0..64 {
        unsafe { ((stack_low + index) as *mut u8).write_volatile(canary_byte(id, index)) };
    }
}

#[wasm_bindgen]
pub fn canary_intact() -> bool {
    let id = SLOT_ID.get();
    let low = CANARY.get();
    (0..64).all(|i| unsafe { ((low + i) as *const u8).read_volatile() } == canary_byte(id, i))
}

#[wasm_bindgen]
pub fn stack_pattern(seed: u32) -> u32 {
    let mut bytes = std::mem::MaybeUninit::<[u8; 1024 * 1024]>::uninit();
    let address = bytes.as_mut_ptr().cast::<u8>();
    for offset in 0..1024 * 1024 {
        unsafe {
            address
                .add(offset)
                .write_volatile((seed as u8) ^ (offset as u8))
        };
    }
    stack_gate();
    for offset in 0..1024 * 1024 {
        assert_eq!(
            unsafe { address.add(offset).read_volatile() },
            (seed as u8) ^ (offset as u8)
        );
    }
    address as u32
}

fn finish(tcb: Arc<Tcb>, result: u32) {
    if result == COMPLETED {
        COMPLETED_COUNT.fetch_add(1, AcqRel);
    }
    assert_eq!(tcb.state.atom.swap(result, AcqRel), RUNNING);
    tcb.state.wake(if result == ABORTED { u32::MAX } else { 1 });
}

fn execute(id: u32, reuse: bool, borrowed: bool) {
    let worker = slot(id);
    let ptr = worker.direct_tcb.swap(0, AcqRel) as *const Tcb;
    assert!(!ptr.is_null());
    worker.active_tcb.store(ptr as usize, Release);
    ACTIVE.fetch_add(1, AcqRel);
    // active_tcb 持有调度方的 Arc。trap 时由恢复入口接管，栈上只借用。
    let tcb = unsafe { &*ptr };
    assert_eq!(tcb.state.atom.swap(RUNNING, AcqRel), QUEUED);
    let result = if tcb.world.fault().is_none() {
        let output = enter(tcb.id, unsafe { &*tcb.tls.get() }, unsafe {
            &mut *tcb.task.get()
        });
        *tcb.output.lock().unwrap() = Some(output);
        if !canary_intact() {
            CANARY_FAULTS.fetch_add(1, AcqRel);
            core::arch::wasm32::unreachable();
        }
        if tcb.world.fault().is_some() {
            ABORTED
        } else {
            COMPLETED
        }
    } else {
        ABORTED
    };
    worker.active_tcb.store(0, Release);
    ACTIVE.fetch_sub(1, AcqRel);
    DEMAND.fetch_sub(1, AcqRel);
    if borrowed {
        worker.doorbell.atom.store(DORMANT, Release);
    } else if reuse {
        publish(id);
    } else {
        worker.doorbell.atom.store(RETIRING, Release);
    }
    finish(unsafe { Arc::from_raw(ptr) }, result);
}

#[wasm_bindgen]
pub fn worker_loop(id: u32, overflow: bool) {
    let reuse = SINGLE_USE.load(Acquire) == 0;
    let worker = slot(id);
    publish(id);
    worker_ready();
    loop {
        let state = worker.doorbell.atom.load(Acquire);
        if state == ASSIGNED_READY {
            execute(id, reuse, false);
            if !reuse {
                return;
            }
        } else if overflow && state == IDLE_SLEEPING {
            let deadline = idle_since(id) + TTL_NS;
            let remaining = deadline.saturating_sub(now());
            if worker.doorbell.wait(state, remaining as i64).unwrap() == 2 && worker.try_retire() {
                return;
            }
        } else {
            assert!(matches!(state, ASSIGNED_DIRECT | IDLE_SLEEPING));
            worker.doorbell.wait(state, -1).unwrap();
        }
    }
}

pub(super) fn reserve_root() {
    // 测试协调者只在 A1/A4 短暂把自己的物理槽借给逻辑线程。
    DEMAND.fetch_sub(1, AcqRel);
    publish(current_slot());
}

pub(super) fn run_reserved_root() {
    let id = current_slot();
    let worker = slot(id);
    assert_eq!(worker.doorbell.atom.load(Acquire), ASSIGNED_READY);
    execute(id, true, true);
    DEMAND.fetch_add(1, AcqRel);
}

#[wasm_bindgen]
pub fn report_trap(id: u32) -> u32 {
    let frame = 0_u8;
    let worker = slot(id);
    let ptr = worker.active_tcb.swap(0, AcqRel) as *const Tcb;
    assert!(!ptr.is_null(), "trap 发生在逻辑线程之外");
    worker.doorbell.atom.store(POISONED, Release);
    POISONED_COUNT.fetch_add(1, AcqRel);
    let tcb = unsafe { Arc::from_raw(ptr) };
    tcb.world.abort(tcb.id);
    ACTIVE.fetch_sub(1, AcqRel);
    DEMAND.fetch_sub(1, AcqRel);
    finish(tcb, ABORTED);
    std::hint::black_box(&frame) as *const u8 as u32
}

#[wasm_bindgen]
pub fn alloc_emergency(size: u32) -> u32 {
    let layout = std::alloc::Layout::from_size_align(size as usize, 16).unwrap();
    let address = unsafe { std::alloc::alloc(layout) };
    assert!(!address.is_null());
    address as u32
}

#[wasm_bindgen]
pub fn free_emergency(address: u32, size: u32) {
    let layout = std::alloc::Layout::from_size_align(size as usize, 16).unwrap();
    unsafe { std::alloc::dealloc(address as *mut u8, layout) };
}

#[wasm_bindgen]
pub fn main_join_probe() -> u32 {
    let id = next_id();
    let tcb = new_tcb(World::new(), id, Box::new(|| Box::new(0_u32)));
    let handle = JoinHandle {
        id,
        inner: Join::<u32>(tcb, PhantomData),
    };
    u32::from(handle.join() == Err(ThreadError::BlockingForbiddenOnHostMainThread))
}

#[wasm_bindgen]
pub fn main_wait_probe() -> u32 {
    u32::from(Word::new(0).wait(0, 0) == Err(ThreadError::BlockingForbiddenOnHostMainThread))
}
