use super::{wasm::*, *};
use std::collections::BTreeSet;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = globalThis, js_name = resultMetric)]
    fn metric(key: u32, value: f64);
    #[wasm_bindgen(js_namespace = globalThis, js_name = scenarioProgress)]
    fn progress(stage: &str, completed: u32, expected: u32);
    #[wasm_bindgen(js_namespace = globalThis, js_name = resultSamples)]
    fn samples(data: &[u32]);
    #[wasm_bindgen(js_namespace = globalThis, js_name = requestBusy)]
    fn request_busy();
    #[wasm_bindgen(js_namespace = globalThis, js_name = liveWorkerCount)]
    fn live_worker_count() -> u32;
}

fn record(key: u32, value: u32) {
    metric(key, f64::from(value));
}
fn record_time(key: u32, ns: u64) {
    metric(key, ns as f64 / 1_000_000.0);
}

fn wait_value(word: &Word, target: u32) {
    loop {
        let value = word.atom.load(Acquire);
        if value >= target {
            return;
        }
        word.wait(value, -1).unwrap();
    }
}

fn wait_ns(ns: u64) {
    let word = Word::new(0);
    let _ = word.wait(0, ns as i64).unwrap();
}

fn wait_workers(expected: u32) {
    while live_worker_count() != expected {
        wait_ns(1_000_000);
    }
}

fn reuse(world: &World, width: usize) {
    let single = SINGLE_USE.load(Acquire) != 0;
    let mut delays = Vec::with_capacity(1000);
    let mut ready_after_submit = 0;
    let mut physical_slots = BTreeSet::new();
    let mut arrived_together = 0;
    let mut previous = 0;
    let mut next_progress = 100;
    progress("a1-spawn-join", 0, 1000);
    for start in (0..1000).step_by(width) {
        let count = width.min(1000 - start);
        let gate = Arc::new(Word::new(0));
        if !single && width > 1 {
            reserve_root();
        }
        let mut handles = Vec::with_capacity(count);
        for value in start..start + count {
            let gate = gate.clone();
            let submitted = now();
            let handle = world
                .spawn(move || {
                    let started = now();
                    let slot = current_slot();
                    if gate.atom.fetch_add(1, AcqRel) + 1 == count as u32 {
                        gate.wake(u32::MAX);
                    } else {
                        wait_value(&gate, count as u32);
                    }
                    (value, started, slot)
                })
                .unwrap();
            assert!(handle.id().get() > previous);
            previous = handle.id().get();
            handles.push((submitted, handle));
        }
        if !single && width > 1 {
            run_reserved_root();
        }
        let mut slots = Vec::with_capacity(count);
        for (expected, (submitted, handle)) in (start..).zip(handles) {
            let (value, started, slot) = handle.join().unwrap();
            assert_eq!(value, expected);
            assert!(!slots.contains(&slot));
            slots.push(slot);
            physical_slots.insert(slot);
            ready_after_submit += u32::from(first_ready(slot) > submitted);
            delays.push(u32::try_from(started.checked_sub(submitted).unwrap()).unwrap());
        }
        arrived_together = arrived_together.max(gate.atom.load(Acquire));
        if start + count >= next_progress {
            progress("a1-spawn-join", (start + count) as u32, 1000);
            next_progress += 100;
        }
    }
    progress("a1-tcb-release", RELEASED.atom.load(Acquire), 1000);
    wait_value(&RELEASED, 1000);
    record(0, COMPLETED_COUNT.load(Acquire));
    record(1, RELEASED.atom.load(Acquire));
    record(2, CANARY_FAULTS.load(Acquire));
    record(3, arrived_together);
    record(4, ready_after_submit);
    record(5, physical_slots.len() as u32);
    samples(&delays);
}

static FAULT_ARRIVED: AtomicU32 = AtomicU32::new(0);
static FAULT_ABORTED: AtomicU32 = AtomicU32::new(0);
static TRAP_AT: AtomicU64 = AtomicU64::new(0);
static PHASE_ENTERED: AtomicU32 = AtomicU32::new(0);

fn blocking(world: &World, inject: bool, busy: bool) {
    // 故障闭包只捕获索引及静态屏障引用，避免把需析构的值留在 trap 栈中。
    static PHASE: OnceLock<Arc<PhaseBarrier>> = OnceLock::new();
    let phase = PHASE.get_or_init(|| Arc::new(PhaseBarrier::new()));
    if inject {
        world.watch(phase);
    }
    progress("phase-submit", 0, 102);
    let mut handles = Vec::with_capacity(102);
    for index in 0..102 {
        if busy && index == 15 {
            request_busy();
        }
        if index == 16 {
            record_time(0, now());
        }
        handles.push(
            world
                .spawn(move || {
                    let entered = PHASE_ENTERED.fetch_add(1, AcqRel) + 1;
                    if entered % 16 == 0 || entered == 102 {
                        progress("phase-entered", entered, 102);
                    }
                    let result = phase.participate(|| {
                        if inject && index == 101 {
                            TRAP_AT.store(now(), Release);
                            core::arch::wasm32::unreachable();
                        }
                    });
                    (index, result)
                })
                .unwrap(),
        );
    }
    progress("phase-coordinator-wait", PHASE_ENTERED.load(Acquire), 102);
    let outcome = phase.coordinate_with(102, || {
        record_time(1, now());
        progress("phase-barrier-ready", 102, 102);
    });
    if inject {
        FAULT_ARRIVED.store(phase.arrived(), Release);
        let fault = outcome.unwrap_err();
        let mut aborted = 0;
        progress("fault-fanout-join", 0, 102);
        for handle in handles {
            assert_eq!(handle.join(), Err(ThreadError::Aborted(fault)));
            aborted += 1;
            if aborted % 16 == 0 || aborted == 102 {
                progress("fault-fanout-join", aborted, 102);
            }
        }
        FAULT_ABORTED.store(aborted, Release);
    } else {
        outcome.unwrap();
        record(2, phase.arrived());
        progress("phase-join", 0, 102);
        for (index, handle) in handles.into_iter().enumerate() {
            assert_eq!(handle.join(), Ok((index, Ok(()))));
        }
        record(3, 102);
        progress("phase-join", 102, 102);
    }
}

fn fault_fanout(world: &World) {
    let coordinator_world = world.clone();
    let coordinator = world
        .spawn(move || blocking(&coordinator_world, true, false))
        .unwrap();
    progress("fault-coordinator-join", 0, 1);
    let error = coordinator.join().unwrap_err();
    record_time(5, now());
    record(2, FAULT_ARRIVED.load(Acquire));
    record(3, FAULT_ABORTED.load(Acquire));
    record_time(4, TRAP_AT.load(Acquire));
    assert_eq!(Some(error), world.fault().map(ThreadError::Aborted));
    record(6, 1);
    record(7, snapshot(3));
    record(8, snapshot(0));
    record(9, snapshot(1));
    progress("fault-tcb-release", RELEASED.atom.load(Acquire), 103);
    wait_value(&RELEASED, 103);
    record(10, snapshot(2));
}

fn on_probe<T: Send + 'static>(world: &World, task: impl FnOnce() -> T + Send + 'static) -> T {
    let reuse = SINGLE_USE.load(Acquire) == 0;
    if reuse {
        reserve_root();
    }
    let handle = world.spawn(task).unwrap();
    if reuse {
        run_reserved_root();
    }
    handle.join().unwrap()
}

fn tls(world: &World) {
    std::thread_local! { static CELL: Cell<u32> = const { Cell::new(0) }; }
    const INTERNED: &str = "libos-step0a 由逻辑线程 A 留下的 intern 项";
    let (slot_a, thread_a, heap_before, heap_after, panic_a) = on_probe(world, || {
        CELL.set(73);
        let before = wasm_bindgen::externref_heap_live_count();
        wasm_bindgen::intern(INTERNED);
        (
            current_slot(),
            std::thread::current().id(),
            before,
            wasm_bindgen::externref_heap_live_count(),
            std::thread::panicking(),
        )
    });
    let (slot_b, thread_b, cell, heap_b, panic_b) = on_probe(world, || {
        (
            current_slot(),
            std::thread::current().id(),
            CELL.get(),
            wasm_bindgen::externref_heap_live_count(),
            std::thread::panicking(),
        )
    });
    record(0, slot_a);
    record(1, slot_b);
    record(2, cell);
    record(3, u32::from(thread_a == thread_b));
    record(4, heap_before);
    record(5, heap_after);
    record(6, heap_b);
    record(7, u32::from(panic_a));
    record(8, u32::from(panic_b));
    if slot_a == slot_b {
        on_probe(world, || wasm_bindgen::unintern(INTERNED));
    }
}

fn tls_cleanup(world: &World) {
    static DROPS: AtomicU32 = AtomicU32::new(0);
    static ORDER: AtomicU32 = AtomicU32::new(0);
    struct Trace(u32, Arc<AtomicU32>);
    impl Drop for Trace {
        fn drop(&mut self) {
            assert_eq!(self.1.fetch_add(1, AcqRel), self.0);
            if self.0 == 1 {
                DROPS.fetch_add(1, AcqRel);
                ORDER.fetch_add(1, AcqRel);
            }
        }
    }
    local_key!(static FIRST: Trace);
    local_key!(static LAST: Trace);

    for index in 0..1000 {
        let handle = world
            .spawn(|| {
                let order = Arc::new(AtomicU32::new(0));
                FIRST.set(Trace(1, order.clone())).unwrap();
                LAST.set(Trace(0, order)).unwrap();
            })
            .unwrap();
        if index == 999 {
            drop(handle);
        } else {
            handle.join().unwrap();
        }
    }
    wait_value(&RELEASED, 1000);
    record(0, COMPLETED_COUNT.load(Acquire));
    record(1, DROPS.load(Acquire));
    record(2, ORDER.load(Acquire));
    record(3, 1);
}

const TTL_TASKS: u32 = 1000;
const SHARD_COUNT: usize = 8;
const TRIALS_PER_SHARD: usize = 125;

struct SlotRace {
    slot: WorkerSlot,
    ready: Word,
    executions: AtomicU32,
}

impl SlotRace {
    const fn new() -> Self {
        Self {
            slot: WorkerSlot::race_candidate(),
            ready: Word::new(0),
            executions: AtomicU32::new(0),
        }
    }

    fn contend(&self, arrive_second: bool) {
        // 交替到达顺序以减小单方唤醒优势。双方各自到达后，争用同一个 CAS 期望值。
        if arrive_second {
            wait_value(&self.ready, 1);
        }
        self.ready.atom.fetch_add(1, AcqRel);
        self.ready.wake(u32::MAX);
        wait_value(&self.ready, 2);
    }

    fn execute(&self, token: usize) -> usize {
        self.executions.fetch_add(1, AcqRel);
        token
    }
}

struct RaceShard {
    trials: [SlotRace; TRIALS_PER_SHARD],
    assignment: [AtomicU32; 2],
    retirement: [AtomicU32; 2],
}

impl RaceShard {
    const fn new() -> Self {
        Self {
            trials: [const { SlotRace::new() }; TRIALS_PER_SHARD],
            assignment: [const { AtomicU32::new(0) }; 2],
            retirement: [const { AtomicU32::new(0) }; 2],
        }
    }
}

fn competition(world: &World) {
    static SHARDS: [RaceShard; SHARD_COUNT] = [const { RaceShard::new() }; SHARD_COUNT];
    let retirees: Vec<_> = SHARDS
        .iter()
        .map(|shard| {
            world
                .spawn(move || {
                    for (index, race) in shard.trials.iter().enumerate() {
                        race.contend(index % 2 == 0);
                        let retired = race.slot.try_retire();
                        shard.retirement[usize::from(retired)].fetch_add(1, AcqRel);
                        if !retired {
                            assert_eq!(race.execute(race.slot.take_assignment()), index + 1);
                        }
                    }
                })
                .unwrap()
        })
        .collect();

    let mut fallback = Vec::new();
    for index in 0..TRIALS_PER_SHARD {
        for shard in &SHARDS {
            let race = &shard.trials[index];
            race.contend(index % 2 != 0);
            let assigned = race.slot.try_assign();
            shard.assignment[usize::from(assigned)].fetch_add(1, AcqRel);
            let token = index + 1;
            if assigned {
                assign(&race.slot, token);
            } else {
                // 退休获胜后，候选槽不会取件。由正常的 spawn 路径接手同一任务。
                fallback.push((token, race));
            }
        }
        if (index + 1) % 25 == 0 {
            progress("a8-slot-cas", ((index + 1) * SHARD_COUNT) as u32, 1000);
        }
    }
    for handle in retirees {
        handle.join().unwrap();
    }
    progress("a8-fallback-join", 0, fallback.len() as u32);
    for (token, race) in fallback {
        let handle = world.spawn(move || race.execute(token)).unwrap();
        assert_eq!(handle.join().unwrap(), token);
    }

    let mut lost = 0;
    let mut duplicate_executions = 0;
    let mut joined = 0;
    let mut outcomes = Vec::with_capacity(SHARD_COUNT * 5);
    for shard in &SHARDS {
        let [assignment_losses, assignment_wins] =
            shard.assignment.each_ref().map(|n| n.load(Acquire));
        let [retirement_losses, retirement_wins] =
            shard.retirement.each_ref().map(|n| n.load(Acquire));
        let trials = shard
            .trials
            .iter()
            .filter(|race| race.ready.atom.load(Acquire) == 2)
            .count() as u32;
        assert_eq!(assignment_wins + retirement_wins, trials);
        assert_eq!(assignment_losses, retirement_wins);
        assert_eq!(retirement_losses, assignment_wins);
        outcomes.extend([
            trials,
            assignment_wins,
            assignment_losses,
            retirement_wins,
            retirement_losses,
        ]);
        for race in &shard.trials {
            let executions = race.executions.load(Acquire);
            joined += u32::from(executions == 1);
            lost += u32::from(executions == 0);
            duplicate_executions += executions.saturating_sub(1);
        }
    }
    samples(&outcomes);
    record(3, joined);
    record(4, lost);
    record(5, duplicate_executions);
}

fn shrink(world: &World) {
    // 先用真实 Worker 和无同步门的 300ms TTL 验证缩容及任务完成情况。
    progress("a8-ttl-spawn", 0, TTL_TASKS);
    let phase = Arc::new(PhaseBarrier::new());
    let mut handles = Vec::with_capacity(32);
    for index in 0..32 {
        let phase = phase.clone();
        handles.push(
            world
                .spawn(move || {
                    phase.participate(|| {}).unwrap();
                    index
                })
                .unwrap(),
        );
    }
    phase
        .coordinate_with(32, || record(2, live_worker_count()))
        .unwrap();
    let mut joined = 0;
    for (expected, handle) in (0..).zip(handles) {
        assert_eq!(handle.join().unwrap(), expected);
        joined += 1;
    }
    for start in (32..TTL_TASKS).step_by((BASELINE - 1) as usize) {
        let end = (start + BASELINE - 1).min(TTL_TASKS);
        let handles: Vec<_> = (start..end)
            .map(|index| world.spawn(move || index).unwrap())
            .collect();
        for (expected, handle) in (start..end).zip(handles) {
            assert_eq!(handle.join().unwrap(), expected);
            joined += 1;
        }
        if (joined - 32) % 150 == 0 || joined == TTL_TASKS {
            progress("a8-ttl-spawn", joined, TTL_TASKS);
        }
    }
    wait_value(&RELEASED, TTL_TASKS);
    progress("a8-ttl-shrink", joined, TTL_TASKS);
    wait_workers(BASELINE);
    record(0, live_worker_count());
    record(1, (TTL_NS / 1_000_000) as u32);
    record(6, joined);
    record(7, COMPLETED_COUNT.load(Acquire));

    // 探针槽不登记到 IdleStack。用真实 Worker 并发执行相同的槽 CAS 和直传发布。
    progress("a8-slot-cas", 0, 1000);
    competition(world);
    wait_workers(BASELINE);
    record(8, snapshot(0) + snapshot(1));
    record(9, live_worker_count());
}

#[wasm_bindgen]
pub fn run_case(case_id: u32) {
    let world = World::new();
    match case_id {
        1 => reuse(&world, 1),
        2 => reuse(&world, 16),
        3 => blocking(&world, false, false),
        4 => blocking(&world, false, true),
        5 => tls(&world),
        6 => tls_cleanup(&world),
        7 => fault_fanout(&world),
        8 => shrink(&world),
        9 | 10 => {
            let desks = if case_id == 9 { 1 } else { 50 };
            let rows = wake_probe(desks);
            record(0, rows.len() as u32);
            samples(&rows.into_iter().flatten().collect::<Vec<_>>());
        }
        _ => panic!("未知场景"),
    }
}
