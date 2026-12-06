//! 通用库品质守卫：LibOS 要能「离开本项目使用」，其文档与发布元数据必须自洽。
//! 本测试只读仓库文件，不构建、不联网，保持普通单测量级。

use std::fs;
use std::path::PathBuf;

fn manifest_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn read(relative: &str) -> String {
    let path = manifest_dir().join(relative);
    fs::read_to_string(&path).unwrap_or_else(|error| panic!("无法读取 {relative}：{error}"))
}

/// lib.rs 里 `pub mod X;` 声明的模块名（不含 cfg 属性行本身）。
fn public_modules() -> Vec<String> {
    let source = read("src/lib.rs");
    let mut modules = Vec::new();
    for line in source.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("pub mod ") {
            if let Some(name) = rest.strip_suffix(';') {
                modules.push(name.trim().to_owned());
            }
        }
    }
    assert!(!modules.is_empty(), "lib.rs 未声明任何 pub mod");
    modules
}

fn module_doc(name: &str) -> String {
    let direct = manifest_dir().join("src").join(format!("{name}.rs"));
    let nested = manifest_dir().join("src").join(name).join("mod.rs");
    let path = if direct.is_file() {
        direct
    } else if nested.is_file() {
        nested
    } else {
        panic!("模块 {name} 既无 src/{name}.rs 也无 src/{name}/mod.rs")
    };
    let source =
        fs::read_to_string(&path).unwrap_or_else(|error| panic!("无法读取 {name}：{error}"));
    source
        .lines()
        .take_while(|line| line.starts_with("//!"))
        .map(|line| line.trim_start_matches("//!").trim().to_owned())
        .collect::<Vec<_>>()
        .join("\n")
}

#[test]
fn 每个公开模块的文档同时说明通用职责与两端差异() {
    for name in public_modules() {
        let doc = module_doc(&name);
        assert!(!doc.is_empty(), "公开模块 {name} 缺少 //! 模块文档");
        assert!(
            doc.contains("Native") && doc.contains("WASM"),
            "公开模块 {name} 的 //! 文档必须同时说明 Native 与 WASM 两端差异（通用库的基本要求），当前为：{doc}"
        );
    }
}

#[test]
fn crate_级文档说明通用职责与平台矩阵() {
    let doc = read("src/lib.rs");
    let header: String = doc
        .lines()
        .take_while(|line| line.starts_with("//!"))
        .collect();
    assert!(
        header.contains("Native"),
        "lib.rs crate 级文档必须说明 Native 端"
    );
    assert!(
        header.contains("WASM"),
        "lib.rs crate 级文档必须说明 WASM 端"
    );
}

#[test]
fn 通用库发布元数据齐备() {
    let cargo = read("Cargo.toml");
    // 只要求「不依赖发布即可诚实成立」的元数据：crate 仍 publish = false，
    // 不擅自开启对外发布（那属需人类确认的不可逆操作）。
    for key in [
        "description",
        "readme",
        "keywords",
        "categories",
        "repository",
    ] {
        assert!(
            cargo.contains(key),
            "Cargo.toml 缺少元数据 {key}，离开本仓库后无法被检索与理解"
        );
    }
    assert!(
        cargo.contains("publish"),
        "Cargo.toml 必须显式声明 publish 策略，不得留默认值"
    );
}

#[test]
fn 通用库readme说明平台矩阵与快速开始() {
    let path = manifest_dir().join("README.md");
    assert!(
        path.is_file(),
        "packages/libos/README.md 不存在：离开本项目后没有入口文档"
    );
    let readme = fs::read_to_string(&path).expect("读取 README.md");
    for section in ["平台矩阵", "快速开始", "feature"] {
        assert!(
            readme.contains(section),
            "README.md 缺少「{section}」小节，外部使用者无法上手"
        );
    }
}

#[test]
fn 模块文档不泄露本项目内部阶段名() {
    for name in public_modules() {
        let doc = module_doc(&name);
        for marker in ["R4a", "阶段 1", "阶段 2", "R4b"] {
            assert!(
                !doc.contains(marker),
                "公开模块 {name} 的文档泄露本项目内部阶段名「{marker}」，对外部使用者无意义：{doc}"
            );
        }
    }
}

#[test]
fn 独立消费证明仍在位且确实位于workspace之外() {
    let probe = manifest_dir().join("consumer-probe");
    assert!(
        probe.is_dir(),
        "consumer-probe/ 缺失：失去「离开本项目也能用」的证明"
    );
    let cargo =
        fs::read_to_string(probe.join("Cargo.toml")).expect("读取 consumer-probe/Cargo.toml");
    // 空 [workspace] 表使它成为独立 workspace 根，从而不继承仓库根的 members/profile。
    assert!(
        cargo.contains("[workspace]"),
        "consumer-probe 必须自带 [workspace] 表，否则会被并回仓库根 workspace，失去独立性"
    );
    assert!(
        cargo.contains("libos = { path = \"..\" }"),
        "consumer-probe 必须以 path 依赖消费 libos"
    );
    assert!(
        probe.join("src/lib.rs").is_file(),
        "consumer-probe/src/lib.rs 缺失"
    );
    assert!(probe.join("tests").is_dir(), "consumer-probe/tests 缺失");
}
