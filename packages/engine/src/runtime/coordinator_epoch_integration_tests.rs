//! 协调者上行通道 epoch 迁移的 engine 集成红灯。
//!
//! 行为测试经真实 World 驱动；源码守卫固定通道边界类型，并用旧类型负控防止空转。

use super::skeleton_tests::basic_spec;
use super::world::World;

fn idle_script() -> Box<dyn Fn(super::GroupIdx) -> super::group::GroupScript> {
    Box::new(|_| {
        Box::new(|_tick, _round| super::group::TickPlan::default()) as super::group::GroupScript
    })
}

fn runtime_source(file: &str) -> String {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("src/runtime")
        .join(file);
    std::fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("读取运行时源码失败：path={} error={error}", path.display()))
}

fn assert_contains(file: &str, expected: &str) {
    let source = runtime_source(file);
    assert!(
        source.contains(expected),
        "{file} 缺少协调通道契约 `{expected}`；当前仍是裸 Receiver/Sender 通道"
    );
}

#[test]
fn run_tick_advances_coordinator_up_epoch() {
    let mut world = World::spawn(
        basic_spec(1, 2, 2, idle_script()),
        crate::calendar::TradingCalendar::current_default_calendar()
            .expect("显式 raw Calendar 政策合法"),
    )
    .expect("世界构造");
    let before = world.up_epoch_for_test();

    world.run_ticks(1).expect("首 tick 收敛");
    let after = world.up_epoch_for_test();
    world.shutdown().expect("关停对账");

    assert!(
        after > before,
        "run_ticks(1) 后 up epoch 必须增加：before={before} after={after}"
    );
}

#[test]
fn worker_context_uses_coordinator_sender() {
    assert_contains("worker_context.rs", "up_tx: CoordinatorSender<UpMsg>");
}

#[test]
fn world_uses_coordinator_receiver() {
    assert_contains("world.rs", "up_rx: CoordinatorReceiver<UpMsg>");
}

#[test]
fn group_and_desk_accept_coordinator_sender_references() {
    for file in ["group.rs", "desk.rs"] {
        assert_contains(file, "&CoordinatorSender<UpMsg>");
    }
}

#[test]
fn legacy_native_sender_receiver_contracts_fail_migrated_guard() {
    for (source, legacy, migrated) in [
        (
            "pub(crate) up_tx: Sender<UpMsg>",
            "up_tx: Sender<UpMsg>",
            "up_tx: CoordinatorSender<UpMsg>",
        ),
        (
            "up_rx: Receiver<UpMsg>",
            "up_rx: Receiver<UpMsg>",
            "up_rx: CoordinatorReceiver<UpMsg>",
        ),
        (
            "up_tx: &Sender<UpMsg>",
            "&Sender<UpMsg>",
            "&CoordinatorSender<UpMsg>",
        ),
    ] {
        assert!(source.contains(legacy), "负控 fixture 必须保留旧通道类型");
        assert!(
            !source.contains(migrated),
            "旧通道源码不得被迁移守卫误判为已迁移：{source}"
        );
    }
}
