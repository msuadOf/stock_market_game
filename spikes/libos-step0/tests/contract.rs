use libos_step0::{PhaseBarrier, ThreadError, World};
use std::sync::{
    atomic::{AtomicUsize, Ordering::SeqCst},
    Arc,
};
use std::time::{Duration, Instant};

#[test]
fn n1_reuse_contract() {
    let world = World::new();
    for width in [1, 16] {
        let mut previous = 0;
        for first in (0..1000).step_by(width) {
            let handles: Vec<_> = (first..(first + width).min(1000))
                .map(|value| world.spawn(move || value).unwrap())
                .collect();
            for (expected, handle) in (first..).zip(handles) {
                assert!(handle.id().get() > previous);
                previous = handle.id().get();
                assert_eq!(handle.join(), Ok(expected));
            }
        }
    }
}

#[test]
fn n2_blocking_spawn() {
    let world = World::new();
    let phase = Arc::new(PhaseBarrier::new());
    let handles: Vec<_> = (0..102)
        .map(|_| {
            let phase = phase.clone();
            world.spawn(move || phase.participate(|| {})).unwrap()
        })
        .collect();
    phase.coordinate(102).unwrap();
    for handle in handles {
        assert_eq!(handle.join(), Ok(Ok(())));
    }
}

#[test]
fn n5_local_key_drop() {
    libos_step0::local_key!(static A: DropLog);
    libos_step0::local_key!(static B: DropLog);
    struct DropLog(u8, Arc<AtomicUsize>);
    impl Drop for DropLog {
        fn drop(&mut self) {
            if self.0 == 2 {
                assert_eq!(self.1.fetch_add(1, SeqCst) % 2, 0);
            } else {
                assert_eq!(self.1.fetch_add(1, SeqCst) % 2, 1);
            }
        }
    }

    let world = World::new();
    let drops = Arc::new(AtomicUsize::new(0));
    for _ in 0..1000 {
        let drops = drops.clone();
        world
            .spawn(move || {
                A.set(DropLog(1, drops.clone())).unwrap();
                B.set(DropLog(2, drops)).unwrap();
            })
            .unwrap()
            .join()
            .unwrap();
    }
    assert_eq!(drops.load(SeqCst), 2000);
    let finished = Arc::new(AtomicUsize::new(0));
    let mark = finished.clone();
    drop(world.spawn(move || mark.store(1, SeqCst)).unwrap());
    let start = Instant::now();
    while finished.load(SeqCst) == 0 {
        assert!(start.elapsed().as_secs() < 2);
        std::thread::yield_now();
    }
}

#[test]
fn n7_fault_fanout() {
    let world = World::new();
    let phase = Arc::new(PhaseBarrier::new());
    world.watch(&phase);
    let start = Arc::new(std::sync::OnceLock::new());
    let handles: Vec<_> = (0..102)
        .map(|index| {
            let phase = phase.clone();
            let start = start.clone();
            world
                .spawn(move || {
                    phase
                        .participate(|| {
                            if index == 0 {
                                start.set(Instant::now()).unwrap();
                                panic!("注入 panic");
                            }
                        })
                        .unwrap_err()
                })
                .unwrap()
        })
        .collect();
    let fault = phase.coordinate(102).unwrap_err();
    for handle in handles {
        assert_eq!(handle.join(), Err(ThreadError::Aborted(fault)));
    }
    assert!(start.get().unwrap().elapsed() <= Duration::from_millis(100));
}

#[test]
fn n8_exit_and_new_spawn() {
    let world = World::new();
    for batch in 0..100 {
        let barrier = Arc::new(std::sync::Barrier::new(11));
        let old: Vec<_> = (0..10)
            .map(|i| {
                let barrier = barrier.clone();
                world
                    .spawn(move || {
                        barrier.wait();
                        10 * batch + i
                    })
                    .unwrap()
            })
            .collect();
        barrier.wait();
        let new: Vec<_> = (0..10)
            .map(|i| world.spawn(move || 10 * batch + i).unwrap())
            .collect();
        for (i, (first, second)) in old.into_iter().zip(new).enumerate() {
            assert_eq!(first.join(), Ok(10 * batch + i));
            assert_eq!(second.join(), Ok(10 * batch + i));
        }
    }
}
