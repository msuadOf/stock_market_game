use std::time::Duration;

use libos_consumer_probe::exercise_public_surface;
use libos::wait::WaitFailure;

#[test]
fn workspace_外消费者可只用公开API完成端到端使用() {
    let outcome = exercise_public_surface();
    assert!(outcome.is_ok(), "公开面应足以完成端到端使用，实际失败：{outcome:?}");
    assert_eq!(outcome.expect("已断言成功"), "received=7 observer=Ok(7)");
}

#[test]
fn deadline_失败分类对消费者可见且不静默() {
    let (_tx, rx) = std::sync::mpsc::channel::<u32>();
    let failure = libos::wait::recv_deadline(&rx, Duration::from_millis(20), false);
    assert!(matches!(failure, Err(WaitFailure::Deadline { .. })), "超时必须显式归类为 Deadline，实际：{failure:?}");
}
