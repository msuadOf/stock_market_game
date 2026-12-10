use std::path::{Path, PathBuf};

const LEGACY_EXPRESSIONS: [&str; 5] = [
    "minute_closes.clone()",
    "daily_bars.clone()",
    "observation_overrides.clone()",
    "snapshot.stocks.clone()",
    "stock.clone()",
];

fn handle_start_body(source: &str) -> &str {
    let start = source
        .find("    fn handle_start(")
        .unwrap_or_else(|| panic!("handle_start 不存在"));
    let body = start + source[start..].find('{').expect("handle_start 函数体起始");
    let mut depth = 0usize;
    for (offset, ch) in source[body..].char_indices() {
        match ch {
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    return &source[body..=body + offset];
                }
            }
            _ => {}
        }
    }
    panic!("handle_start 函数体未闭合");
}

fn assert_no_owned_clones(body: &str) {
    for legacy in LEGACY_EXPRESSIONS {
        assert!(
            !body.contains(legacy),
            "handle_start 不得含旧表达式 {legacy}"
        );
    }
}

fn source_path() -> Option<PathBuf> {
    std::env::var_os("GROUP_OBSERVATION_SOURCE").map(|path| {
        let path = PathBuf::from(path);
        if path.is_absolute() {
            path
        } else {
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../..")
                .join(path)
        }
    })
}

#[test]
fn handle_start_uses_borrowed_observation_inputs() {
    let override_source;
    let source = if let Some(path) = source_path() {
        override_source = std::fs::read_to_string(&path)
            .unwrap_or_else(|error| panic!("读取观察源文件 {} 失败：{error}", path.display()));
        override_source.as_str()
    } else {
        include_str!("../src/runtime/group.rs")
    };
    let body = handle_start_body(source);
    assert_no_owned_clones(body);
    for allowed in [
        "self.observation_overrides.get(&(stock_idx as u16)).cloned()",
        "Arc::clone(&snapshot.stocks)",
        "snapshot.stocks.iter().cloned()",
    ] {
        assert!(
            !LEGACY_EXPRESSIONS
                .iter()
                .any(|legacy| allowed.contains(legacy)),
            "Arc/iterator 借用正控不得命中守卫：{allowed}"
        );
    }
}

#[test]
fn legacy_owned_clone_negative_control_is_rejected() {
    let body = "fn handle_start() { inputs.minutes = stock.minute_closes.clone(); }";
    let rejected = LEGACY_EXPRESSIONS
        .iter()
        .any(|legacy| body.contains(legacy));
    assert!(rejected, "legacy 负控必须命中守卫");
    assert_no_owned_clones("let minutes = Arc::clone(overrides.get(&0).unwrap());");
}
