//! WS1 术语守卫：libos 的公开面、wasm import 名与自身实现名不得携带本项目的宿主角色名
//! "engine"（Rust 侧 engine = 调用 libos 的请求方，通用库语境应为 host）。
//!
//! 本守卫先于改名落地（TDD 红步），因此此刻它必然失败；改名完成后必须转绿。
//! 设计约束（见 agents/libos-generic-refactor-20261118/ws1-plan.md）：
//! - 只禁**显式旧名清单**，不做大小写不敏感的 "engine" 子串禁令——那会误伤
//!   `ENGINE_SPIN_*`（D5 登记不改）与 WS1b 的 engine-supervisor.ts 等访客角色名。
//! - 同时断言新名存在，防止靠删除代码让守卫通过。
//! - 跨语言同查：`browser/` 是 TS 源码，按文本扫描同样有效。

use std::fs;
use std::path::{Path, PathBuf};

/// 必须清零的旧名（Rust 标识符 / wasm import 名 / 错误文本前缀 / 线程名 / TS 模块名）。
const BANNED: &[&str] = &[
    "engine_clock_now",
    "seam_engine_fail_seen",
    "engine_cancel",
    "engine-deferred-drop",
    "engine::clock",
    "engineClockDegradation",
    "engine-clock-env",
];

/// 改名后必须各至少出现一次的新名（与 BANNED 一一对应，顺序一致）。
const REQUIRED: &[&str] = &[
    "host_clock_now",
    "seam_host_fail_seen",
    "host_cancel",
    "libos-deferred-drop",
    "libos::clock",
    "hostClockDegradation",
    "host-clock-env",
];

/// 登记不改的残留（守卫显式登记，迫使后续改名必须 consciously 更新本清单，不得静默漂移）：
/// - `ENGINE_SPIN_*`：D5 待用户拍板的运维环境变量契约（性能收据 schema 与 engine 单测断言消费）。
/// - `ENGINE_ID`：wasm_tombstone 的**主 Worker 角色名**，与 INGRESS_ID/PUBLISHER_ID/AUXILIARY_ID
///   并列成组；它是访客角色而非 host 请求方，按 WS1b 统一改 primary，不得在本批改成 host
///   （会把"访客角色"与"host 请求方"两个不同含义混成一个词——ws1-plan.md 术语澄清明令禁止）。
const REGISTERED_RESIDUE: &[&str] = &["ENGINE_SPIN_DISABLE", "ENGINE_SPIN_US", "ENGINE_ID"];

fn collect_sources(root: &Path, out: &mut Vec<PathBuf>) {
    let entries = fs::read_dir(root).unwrap_or_else(|e| panic!("无法读取目录 {}：{e}", root.display()));
    for entry in entries {
        let entry = entry.unwrap_or_else(|e| panic!("读取目录项失败 {}：{e}", root.display()));
        let path = entry.path();
        if path.is_dir() {
            collect_sources(&path, out);
        } else if path.extension().is_some_and(|ext| ext == "rs" || ext == "ts") {
            out.push(path);
        }
    }
}

fn scan_all() -> Vec<(PathBuf, String)> {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut files = Vec::new();
    for sub in ["src", "browser", "examples"] {
        let root = manifest.join(sub);
        if root.is_dir() {
            collect_sources(&root, &mut files);
        }
    }
    assert!(!files.is_empty(), "术语守卫没有扫描到任何源文件——路径假设已失效");
    files.sort();
    files
        .into_iter()
        .map(|path| {
            let text = fs::read_to_string(&path)
                .unwrap_or_else(|e| panic!("无法按 UTF-8 读取 {}：{e}", path.display()));
            (path, text)
        })
        .collect()
}

fn relative(path: &Path) -> String {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    path.strip_prefix(manifest)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

#[test]
fn 旧宿主角色名零出现() {
    let mut hits = Vec::new();
    for (path, text) in scan_all() {
        for banned in BANNED {
            if text.contains(banned) {
                hits.push(format!("{}：仍含旧名 {banned}", relative(&path)));
            }
        }
    }
    assert!(hits.is_empty(), "WS1 术语去项目化未完成：\n{}", hits.join("\n"));
}

#[test]
fn 新名已就位且非空壳() {
    let corpus: Vec<String> = scan_all().into_iter().map(|(_, text)| text).collect();
    let missing: Vec<&str> = REQUIRED
        .iter()
        .copied()
        .filter(|name| !corpus.iter().any(|text| text.contains(name)))
        .collect();
    assert!(missing.is_empty(), "新名缺失（改名不完整或被删代码）：{missing:?}");
}

#[test]
fn 时钟环境模块已按新名落盘() {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    let renamed = manifest.join("browser/host-clock-env.ts");
    assert!(renamed.is_file(), "缺少 {}：engine-clock-env.ts 未改名为 host-clock-env.ts", renamed.display());
    let stale = manifest.join("browser/engine-clock-env.ts");
    assert!(!stale.exists(), "旧文件仍存在：{}", stale.display());
}

#[test]
fn 登记残留仍在原处未被误改() {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    let native = manifest.join("src/wait/native.rs");
    let tombstone = manifest.join("src/wasm_tombstone.rs");
    let native_text = fs::read_to_string(&native)
        .unwrap_or_else(|e| panic!("无法按 UTF-8 读取 {}：{e}", native.display()));
    let tombstone_text = fs::read_to_string(&tombstone)
        .unwrap_or_else(|e| panic!("无法按 UTF-8 读取 {}：{e}", tombstone.display()));
    for name in ["ENGINE_SPIN_DISABLE", "ENGINE_SPIN_US"] {
        assert!(native_text.contains(name), "D5 豁免 {name} 不在 src/wait/native.rs——豁免清单已漂移，需重新决策");
    }
    assert!(
        tombstone_text.contains("ENGINE_ID"),
        "WS1b 残留 ENGINE_ID 不在 src/wasm_tombstone.rs——若已改名请同步更新 REGISTERED_RESIDUE"
    );
}
