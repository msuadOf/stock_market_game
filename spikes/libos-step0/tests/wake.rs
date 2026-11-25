#[test]
fn 沪深两侧和集团均回报每个广播相位() {
    let rows = libos_step0::wake_probe(1);
    assert_eq!(rows.len(), 3);
    assert!(rows.iter().all(|row| row.len() == 128));
}
