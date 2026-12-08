//! WS1 术语守卫：libos 的公开面、wasm import 名与自身实现名不得携带本项目的宿主角色名
//! "engine"（Rust 侧 engine = 调用 libos 的请求方，通用库语境应为 host），也不得携带
//! 访客主 Worker 角色名 "engine"（WS1b 起统一为通用名 "primary"）。
//!
//! 本守卫先于改名落地（TDD 红步），因此此刻它必然失败；改名完成后必须转绿。
//! 设计约束（见 agents/libos-generic-refactor-20261118/ws1-plan.md 与 ws1b-plan.md）：
//! - 只禁**显式旧名清单**，不做大小写不敏感的 "engine" 子串禁令——那会误伤
//!   `ENGINE_SPIN_*`（D5 登记不改）与改名后必然出现的 primary 词汇。
//! - 同时断言新名存在，防止靠删除代码让守卫通过。
//! - 跨语言同查：`browser/` 是 TS 源码，按文本扫描同样有效。
//! - 扫描范围（F3 收口）：只遍历 `packages/libos/{src,browser,examples}`，且不含
//!   `tests/`（本文件自身因此不被扫描）。**这不构成仓库级清零证明**：`apps/web/src/host/`
//!   下的宿主自有文件名、导出符号、错误文本与测试标题按 ws1b-plan 规则 B 有意保留
//!   engine 词汇（宿主语境里 engine = 运行模拟的引擎，是正当的项目概念）；只有 libos
//!   与宿主之间的共享契约（wire 消息类型、错误码、location 标签、结构字段名）才要求
//!   两端同步改名（规则 C）。

use std::fs;
use std::path::{Path, PathBuf};

/// 必须清零的旧名（Rust 标识符 / wasm import 名 / 错误文本前缀 / 线程名 / TS 模块名 /
/// 访客主 Worker 角色名 / libos 与宿主共享的 wire 契约字符串）。
const BANNED: &[&str] = &[
    // WS1：宿主请求方角色名 engine → host
    "engine_clock_now",
    "seam_engine_fail_seen",
    "engine_cancel",
    "engine-deferred-drop",
    "engine::clock",
    "engineClockDegradation",
    "engine-clock-env",
    // WS1b：访客主 Worker 角色名 engine → primary（TS 导出符号、私有标识符与错误文本）
    "EngineSupervisor",
    "markEngineUnallocated",
    "bootstrapEngine",
    "FacadeEngine",
    // WS1b：libos 与宿主共享的 wire 契约（规则 C：两端必须同步，禁止只改一端）
    "facadeEngine",
    "bindEngineTransport",
    "FACADE_ENGINE_BOOTSTRAP",
    "engine-supervisor",
    "facade-engine",
    // WS1b：Rust 侧主 Worker 角色常量（WS1 时登记为残留，本批改名）
    "ENGINE_ID",
];

/// 改名后必须各至少出现一次的新名（WS1 条目与 BANNED 前 7 项一一对应、顺序一致；
/// WS1b 条目与 BANNED 后 10 项对应）。选取只在改名后出现的具体符号，避免"改名前就已存在"
/// 的弱断言（如 `FacadePrimary` 在 WS1 前已由 FacadePrimaryLayout 占用）。
const REQUIRED: &[&str] = &[
    "host_clock_now",
    "seam_host_fail_seen",
    "host_cancel",
    "libos-deferred-drop",
    "libos::clock",
    "hostClockDegradation",
    "host-clock-env",
    "PrimarySupervisorOptions",
    "createPrimarySupervisor",
    "markPrimaryUnallocated",
    "bootstrapPrimaryTransport",
    "FacadePrimarySubstrateMessage",
    "parseFacadePrimaryConfigured",
    "createFacadePrimaryHandshake",
    "facadePrimary",
    "bindPrimaryTransport",
    "FACADE_PRIMARY_BOOTSTRAP",
    "primary-supervisor",
    "facade-primary",
    "PRIMARY_ID",
];

/// 登记不改的残留（守卫显式登记，迫使后续改名必须 consciously 更新本清单，不得静默漂移）：
/// - `ENGINE_SPIN_*`：D5 待用户拍板的运维环境变量契约（性能收据 schema 与 engine 单测断言消费）。
///
/// 本清单是 `登记残留仍在原处未被误改` 用例的**唯一**断言来源（F2 修复：WS1 时用例体另抄了
/// 一份硬编码名字，导致本常量成为死代码）。新增残留必须同时给出所在文件，禁止在用例体里
/// 再抄一份；本用例还会断言残留与 BANNED 不冲突，防止"既登记不改又列入清零"的矛盾。
const REGISTERED_RESIDUE: &[(&str, &str)] = &[
    ("ENGINE_SPIN_DISABLE", "src/pal/native_wait.rs"),
    ("ENGINE_SPIN_US", "src/pal/native_wait.rs"),
];

fn collect_sources(root: &Path, out: &mut Vec<PathBuf>) {
    let entries =
        fs::read_dir(root).unwrap_or_else(|e| panic!("无法读取目录 {}：{e}", root.display()));
    for entry in entries {
        let entry = entry.unwrap_or_else(|e| panic!("读取目录项失败 {}：{e}", root.display()));
        let path = entry.path();
        if path.is_dir() {
            collect_sources(&path, out);
        } else if path
            .extension()
            .is_some_and(|ext| ext == "rs" || ext == "ts")
        {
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
    assert!(
        !files.is_empty(),
        "术语守卫没有扫描到任何源文件——路径假设已失效"
    );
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
    assert!(
        hits.is_empty(),
        "WS1/WS1b 术语去项目化未完成：\n{}",
        hits.join("\n")
    );
}

#[test]
fn 新名已就位且非空壳() {
    let corpus: Vec<String> = scan_all().into_iter().map(|(_, text)| text).collect();
    let missing: Vec<&str> = REQUIRED
        .iter()
        .copied()
        .filter(|name| !corpus.iter().any(|text| text.contains(name)))
        .collect();
    assert!(
        missing.is_empty(),
        "新名缺失（改名不完整或被删代码）：{missing:?}"
    );
}

#[test]
fn 时钟环境模块已按新名落盘() {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    let renamed = manifest.join("browser/host-clock-env.ts");
    assert!(
        renamed.is_file(),
        "缺少 {}：engine-clock-env.ts 未改名为 host-clock-env.ts",
        renamed.display()
    );
    let stale = manifest.join("browser/engine-clock-env.ts");
    assert!(!stale.exists(), "旧文件仍存在：{}", stale.display());
}

#[test]
fn 访客角色模块已按新名落盘() {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    for name in [
        "primary-supervisor",
        "facade-primary-protocol",
        "facade-primary-handshake",
    ] {
        let renamed = manifest.join(format!("browser/{name}.ts"));
        assert!(
            renamed.is_file(),
            "缺少 {}：访客角色模块未按新名落盘",
            renamed.display()
        );
    }
    for stale in [
        "engine-supervisor",
        "facade-engine-protocol",
        "facade-engine-handshake",
    ] {
        let path = manifest.join(format!("browser/{stale}.ts"));
        assert!(!path.exists(), "旧文件仍存在：{}", path.display());
    }
}

#[test]
fn 登记残留仍在原处未被误改() {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    assert!(
        !REGISTERED_RESIDUE.is_empty(),
        "残留登记清单不得为空：空清单会让本用例静默通过"
    );
    for (name, relative_path) in REGISTERED_RESIDUE {
        assert!(
            !BANNED.contains(name),
            "登记残留 {name} 同时列入 BANNED：两份清单互相矛盾，必须二选一"
        );
        let path = manifest.join(relative_path);
        let text = fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("无法读取登记残留所在文件 {}：{e}", path.display()));
        assert!(
            text.contains(name),
            "登记残留 {name} 不在 {relative_path}——豁免清单已漂移，需重新决策"
        );
    }
}
