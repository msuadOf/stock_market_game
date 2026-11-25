use super::{platform::Word, *};

const WARMUP: u32 = 8;
const MEASURED: u32 = 128;

#[cfg(not(target_arch = "wasm32"))]
fn now() -> u64 {
    use std::time::Instant;
    static ORIGIN: OnceLock<Instant> = OnceLock::new();
    ORIGIN.get_or_init(Instant::now).elapsed().as_nanos() as u64
}
#[cfg(target_arch = "wasm32")]
use super::wasm::now;

fn wait_for(word: &Word, target: u32) {
    loop {
        let value = word.atom.load(Acquire);
        if value >= target {
            return;
        }
        word.wait(value, -1).unwrap();
    }
}

/// 返回各常驻参与者每拍的观测延迟（ns）。首行为 Group，随后依次为沪、深 Desk。
/// 两臂共享同一个世代字；每四拍的顺序为逐次、广播、广播、逐次。
pub fn wake_probe(desks_per_exchange: u32) -> Vec<Vec<u32>> {
    assert!(matches!(desks_per_exchange, 1 | 50));
    let actors = 1 + 2 * desks_per_exchange;
    let world = World::new();
    let phase = Arc::new(Word::new(0));
    let arrivals = Arc::new(Word::new(0));
    let start = Arc::new(AtomicU64::new(0));
    let mut threads = Vec::new();
    for _ in 0..actors {
        let (phase, arrivals, start) = (phase.clone(), arrivals.clone(), start.clone());
        threads.push(
            world
                .spawn(move || {
                    let mut samples = Vec::with_capacity(MEASURED as usize);
                    for epoch in 1..=WARMUP + MEASURED {
                        if arrivals.atom.fetch_add(1, AcqRel) + 1 == epoch * actors {
                            arrivals.wake(1);
                        }
                        wait_for(&phase, epoch);
                        let elapsed = now().checked_sub(start.load(Acquire)).unwrap();
                        assert_eq!(phase.atom.load(Acquire), epoch);
                        if epoch > WARMUP {
                            samples.push(u32::try_from(elapsed).unwrap());
                        }
                    }
                    samples
                })
                .unwrap(),
        );
    }

    for epoch in 1..=WARMUP + MEASURED {
        wait_for(&arrivals, epoch * actors);
        // 留出入睡窗口；延迟覆盖发布到观察，即使有参与者在 wait 前已看到新世代。
        #[cfg(not(target_arch = "wasm32"))]
        std::thread::sleep(std::time::Duration::from_millis(1));
        #[cfg(target_arch = "wasm32")]
        Word::new(0).wait(0, 1_000_000).unwrap();
        start.store(now(), Relaxed);
        phase.atom.store(epoch, Release);
        if matches!(epoch % 4, 2 | 3) {
            phase.wake(u32::MAX);
        } else {
            for _ in 0..actors {
                phase.wake(1);
            }
        }
    }
    threads.into_iter().map(|t| t.join().unwrap()).collect()
}
