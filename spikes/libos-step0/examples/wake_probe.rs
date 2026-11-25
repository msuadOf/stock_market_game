fn main() {
    let desks = std::env::args().nth(1).expect("缺少每个交易所的 Desk 数");
    println!("{:?}", libos_step0::wake_probe(desks.parse().unwrap()));
}
