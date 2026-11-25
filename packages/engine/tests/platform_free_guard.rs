//! 引擎平台无关守卫测试（P4a 结构门禁）。
//!
//! 守卫两条结构不变量：
//! 1. 整个 `packages/engine`（含生产代码、测试代码、示例与 `build.rs`）的非注释源码中，
//!    禁止出现裸平台条件编译（`target_*`）、`wasm32` 以及浏览器绑定 crate
//!    （`web_sys`、`js_sys`、`wasm_bindgen`）。确实只能在特定平台运行的测试统一使用
//!    `libos` 导出的单点标记（`libos_native` / `libos_wasm` / `libos_linux`）。
//! 2. `packages/engine/src` 生产域（非 `#[cfg(test)]` 作用域）与 `packages/engine/build.rs`
//!    严格零平台分支、零直接平台 API：除第 1 条禁令外，同时禁止 `std::thread`、
//!    `std::time::Instant`（含 `use std::time::{..., Instant}`）、裸 `thread_local!`、
//!    以及 `libos_native` / `libos_wasm` / `libos_linux` 门控。

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

const TARGET_CFG_TOKENS: &[&str] = &[
    "target_arch",
    "target_family",
    "target_os",
    "target_env",
    "target_abi",
    "target_pointer_width",
    "target_endian",
    "target_feature",
    "target_vendor",
];

const ALWAYS_BANNED_TOKENS: &[&str] = &["wasm32", "web_sys", "js_sys", "wasm_bindgen"];

const PRODUCTION_ONLY_BANNED_MARKERS: &[&str] = &["libos_native", "libos_wasm", "libos_linux"];

fn manifest_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn collect_rs_files(dir: &Path, out: &mut Vec<PathBuf>) {
    if !dir.is_dir() {
        return;
    }
    let entries = fs::read_dir(dir)
        .unwrap_or_else(|e| panic!("无法读取目录 {}：{e}", dir.display()));
    for entry in entries {
        let path = entry
            .unwrap_or_else(|e| panic!("读取目录项失败 {}：{e}", dir.display()))
            .path();
        if path.is_dir() {
            collect_rs_files(&path, out);
        } else if path.extension().is_some_and(|ext| ext == "rs") {
            out.push(path);
        }
    }
}

fn relative(path: &Path) -> String {
    path.strip_prefix(manifest_dir())
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

fn is_ident_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn contains_ident(haystack: &str, ident: &str) -> bool {
    let bytes = haystack.as_bytes();
    let needle = ident.as_bytes();
    if needle.is_empty() || needle.len() > bytes.len() {
        return false;
    }
    let mut start = 0;
    while let Some(pos) = haystack[start..].find(ident) {
        let abs = start + pos;
        let left_ok = abs == 0 || !is_ident_char(bytes[abs - 1]);
        let right_pos = abs + needle.len();
        let right_ok = right_pos == bytes.len() || !is_ident_char(bytes[right_pos]);
        if left_ok && right_ok {
            return true;
        }
        start = abs + 1;
    }
    false
}

/// 剥离行注释、嵌套块注释与字符串字面量内容，保留换行符以维持精确行号。
fn strip_comments_and_strings(source: &str) -> String {
    let bytes = source.as_bytes();
    let mut out = String::with_capacity(source.len());
    let mut i = 0;
    let mut block_depth = 0usize;

    while i < bytes.len() {
        if block_depth > 0 {
            if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'*' {
                block_depth += 1;
                out.push_str("  ");
                i += 2;
            } else if i + 1 < bytes.len() && bytes[i] == b'*' && bytes[i + 1] == b'/' {
                block_depth -= 1;
                out.push_str("  ");
                i += 2;
            } else if bytes[i] == b'\n' {
                out.push('\n');
                i += 1;
            } else {
                out.push(' ');
                i += 1;
            }
            continue;
        }

        // Line comment
        if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'/' {
            while i < bytes.len() && bytes[i] != b'\n' {
                out.push(' ');
                i += 1;
            }
            continue;
        }

        // Block comment start
        if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'*' {
            block_depth = 1;
            out.push_str("  ");
            i += 2;
            continue;
        }

        // Raw string literal: r"...", r#"..."#, br#"..."#
        if bytes[i] == b'r'
            && (i == 0 || !is_ident_char(bytes[i - 1]) || (bytes[i - 1] == b'b' && (i < 2 || !is_ident_char(bytes[i - 2]))))
        {
            let mut j = i + 1;
            while j < bytes.len() && bytes[j] == b'#' {
                j += 1;
            }
            if j < bytes.len() && bytes[j] == b'"' {
                let hashes = j - (i + 1);
                out.push(' ');
                for _ in 0..hashes {
                    out.push(' ');
                }
                out.push('"');
                i = j + 1;
                while i < bytes.len() {
                    if bytes[i] == b'"' {
                        let mut k = 0;
                        while k < hashes && i + 1 + k < bytes.len() && bytes[i + 1 + k] == b'#' {
                            k += 1;
                        }
                        if k == hashes {
                            out.push('"');
                            for _ in 0..hashes {
                                out.push(' ');
                            }
                            i += 1 + hashes;
                            break;
                        }
                    }
                    if bytes[i] == b'\n' {
                        out.push('\n');
                    } else {
                        out.push(' ');
                    }
                    i += 1;
                }
                continue;
            }
        }

        // Normal string literal
        if bytes[i] == b'"' {
            out.push('"');
            i += 1;
            while i < bytes.len() {
                if bytes[i] == b'\\' && i + 1 < bytes.len() {
                    if bytes[i + 1] == b'\n' {
                        out.push(' ');
                        out.push('\n');
                    } else {
                        out.push_str("  ");
                    }
                    i += 2;
                    continue;
                }
                if bytes[i] == b'"' {
                    out.push('"');
                    i += 1;
                    break;
                }
                if bytes[i] == b'\n' {
                    out.push('\n');
                } else {
                    out.push(' ');
                }
                i += 1;
            }
            continue;
        }

        // Char literal (avoid confusing '\"' with string start)
        if bytes[i] == b'\'' {
            if i + 2 < bytes.len() && bytes[i + 1] == b'\\' {
                if i + 3 < bytes.len() && bytes[i + 3] == b'\'' {
                    out.push_str("'  '");
                    i += 4;
                    continue;
                }
            } else if i + 2 < bytes.len() && bytes[i + 2] == b'\'' && bytes[i + 1] != b'\n' {
                out.push_str("' '");
                i += 3;
                continue;
            }
        }

        // Copy UTF-8 character verbatim
        let ch = source[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

/// 剥离行注释和块注释但保留字符串内容（用于检测 `#[cfg(target_arch = "wasm32")]` 中的字符串值）。
fn strip_comments_only(source: &str) -> String {
    let bytes = source.as_bytes();
    let mut out = String::with_capacity(source.len());
    let mut i = 0;
    let mut block_depth = 0usize;

    while i < bytes.len() {
        if block_depth > 0 {
            if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'*' {
                block_depth += 1;
                out.push_str("  ");
                i += 2;
            } else if i + 1 < bytes.len() && bytes[i] == b'*' && bytes[i + 1] == b'/' {
                block_depth -= 1;
                out.push_str("  ");
                i += 2;
            } else if bytes[i] == b'\n' {
                out.push('\n');
                i += 1;
            } else {
                out.push(' ');
                i += 1;
            }
            continue;
        }

        if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'/' {
            while i < bytes.len() && bytes[i] != b'\n' {
                out.push(' ');
                i += 1;
            }
            continue;
        }

        if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'*' {
            block_depth = 1;
            out.push_str("  ");
            i += 2;
            continue;
        }

        let ch = source[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

/// 判断一个 `#[cfg(...)]` 属性文本是否属于测试门控（含 `test` 谓词，排除 `not(test)`）。
fn cfg_attr_is_test_only(attr: &str) -> bool {
    let Some(start) = attr.find("cfg(") else {
        return false;
    };
    let inner = &attr[start + 4..];
    // `#[cfg(not(test))]` 是非测试（生产）门控。
    let compact: String = inner.chars().filter(|c| !c.is_whitespace()).collect();
    if compact.starts_with("not(test)") {
        return false;
    }
    if compact.starts_with("any(") {
        // `#[cfg(any(test, feature = "..."))]` 在生产 feature 开启时也会编译。
        return false;
    }
    contains_ident(inner, "test")
}

/// 标记每一行是否位于 `#[cfg(test)]` / `#[cfg(all(test, ...))]` 作用域内，
/// 并同时收集该文件内被测试门控声明的子模块名（`mod foo;`）及 `#[path = "..."]` 路径。
fn analyze_test_regions(
    code_no_strings: &str,
    code_with_strings: &str,
) -> (Vec<bool>, Vec<String>, Vec<String>) {
    let lines: Vec<&str> = code_no_strings.lines().collect();
    let raw_lines: Vec<&str> = code_with_strings.lines().collect();
    let mut is_test_line = vec![false; lines.len()];
    let mut test_only_submods = Vec::new();
    let mut test_only_paths = Vec::new();

    let mut brace_depth = 0usize;
    let mut test_scope_depth: Option<usize> = None;
    let mut pending_test_item = false;
    let mut in_cfg_attr = false;
    let mut cfg_start_idx = 0usize;
    let mut cfg_paren_depth = 0isize;
    let mut cfg_buf = String::new();

    for (idx, &line) in lines.iter().enumerate() {
        let trimmed = line.trim();

        // 收集可能跨行的 #[cfg(...)] 属性。
        if !in_cfg_attr && trimmed.starts_with("#[cfg(") {
            in_cfg_attr = true;
            cfg_start_idx = idx;
            cfg_paren_depth = 0;
            cfg_buf.clear();
        }
        if in_cfg_attr {
            cfg_buf.push_str(trimmed);
            cfg_buf.push(' ');
            for ch in trimmed.chars() {
                match ch {
                    '(' => cfg_paren_depth += 1,
                    ')' => cfg_paren_depth -= 1,
                    _ => {}
                }
            }
            if cfg_paren_depth <= 0 && trimmed.contains(']') {
                in_cfg_attr = false;
                if cfg_attr_is_test_only(&cfg_buf) {
                    pending_test_item = true;
                    for slot in &mut is_test_line[cfg_start_idx..=idx] {
                        *slot = true;
                    }
                }
                cfg_buf.clear();
            }
            if test_scope_depth.is_some() || pending_test_item {
                is_test_line[idx] = true;
            }
            continue;
        }

        let active_test = test_scope_depth.is_some() || pending_test_item;
        if active_test {
            is_test_line[idx] = true;
        }

        // 若当前在测试作用域或挂起测试属性上声明 #[path = "..."]，记录显式路径。
        if active_test {
            if let Some(raw) = raw_lines.get(idx) {
                if let Some(p) = extract_path_attr(raw.trim()) {
                    test_only_paths.push(p);
                }
            }
        }

        // 若当前在测试作用域或挂起测试属性上声明外部子模块 `mod name;`，记录子模块名。
        if active_test && trimmed.ends_with(';') && !trimmed.contains('{') {
            if let Some(mod_name) = extract_external_mod_name(trimmed) {
                test_only_submods.push(mod_name);
            }
        }

        let mut saw_open_brace = false;
        let mut saw_semicolon_at_base = false;
        let depth_before = brace_depth;

        for ch in line.chars() {
            match ch {
                '{' => {
                    if pending_test_item && test_scope_depth.is_none() {
                        test_scope_depth = Some(brace_depth);
                        pending_test_item = false;
                    }
                    brace_depth += 1;
                    saw_open_brace = true;
                }
                '}' => {
                    brace_depth = brace_depth.saturating_sub(1);
                    if test_scope_depth == Some(brace_depth) {
                        test_scope_depth = None;
                    }
                }
                ';' if brace_depth == depth_before && !saw_open_brace => {
                    saw_semicolon_at_base = true;
                }
                _ => {}
            }
        }

        if pending_test_item && saw_semicolon_at_base {
            pending_test_item = false;
        }
    }

    (is_test_line, test_only_submods, test_only_paths)
}

fn extract_path_attr(trimmed: &str) -> Option<String> {
    let rest = trimmed.strip_prefix("#[path")?.trim_start();
    let rest = rest.strip_prefix('=')?.trim_start();
    let rest = rest.strip_prefix('"')?;
    let end = rest.find('"')?;
    Some(rest[..end].to_owned())
}

fn extract_external_mod_name(trimmed: &str) -> Option<String> {
    let rest = if let Some(r) = trimmed.strip_prefix("mod ") {
        r
    } else if let Some(pos) = trimmed.find(" mod ") {
        let prefix = &trimmed[..pos];
        if prefix.starts_with("pub") {
            &trimmed[pos + 5..]
        } else {
            return None;
        }
    } else {
        return None;
    };
    let name = rest.strip_suffix(';')?.trim();
    if !name.is_empty() && name.bytes().all(is_ident_char) {
        Some(name.to_owned())
    } else {
        None
    }
}

/// 从 `packages/engine/src` 模块声明树中自动推导所有只在 `#[cfg(test)]` 下编译的文件。
fn discover_test_only_src_files(src_root: &Path, files: &[PathBuf]) -> BTreeSet<PathBuf> {
    let mut test_only_files = BTreeSet::new();
    let mut queue = Vec::new();

    for file in files {
        let source = fs::read_to_string(file)
            .unwrap_or_else(|e| panic!("无法读取 {}：{e}", file.display()));
        let no_comments = strip_comments_only(&source);
        let stripped = strip_comments_and_strings(&source);
        let (_, submods, explicit_paths) = analyze_test_regions(&stripped, &no_comments);
        let parent_dir = module_child_dir(file);
        for rel_path in explicit_paths {
            let base_dir = file.parent().unwrap_or_else(|| Path::new(""));
            for candidate in [base_dir.join(&rel_path), parent_dir.join(&rel_path)] {
                if candidate.is_file() && test_only_files.insert(candidate.clone()) {
                    queue.push(candidate);
                }
            }
        }
        for submod in submods {
            let direct = parent_dir.join(format!("{submod}.rs"));
            let nested_dir = parent_dir.join(&submod);
            if direct.is_file() && test_only_files.insert(direct.clone()) {
                queue.push(direct);
            }
            if nested_dir.is_dir() {
                let mut nested = Vec::new();
                collect_rs_files(&nested_dir, &mut nested);
                for f in nested {
                    if test_only_files.insert(f.clone()) {
                        queue.push(f);
                    }
                }
            }
        }
    }

    // 传递闭包：测试专用目录/文件内声明的子模块也属于测试专用。
    while let Some(file) = queue.pop() {
        let source = fs::read_to_string(&file)
            .unwrap_or_else(|e| panic!("无法读取 {}：{e}", file.display()));
        let stripped = strip_comments_and_strings(&source);
        let parent_dir = module_child_dir(&file);
        for line in stripped.lines() {
            if let Some(submod) = extract_external_mod_name(line.trim()) {
                let direct = parent_dir.join(format!("{submod}.rs"));
                let nested_dir = parent_dir.join(&submod);
                if direct.is_file() && test_only_files.insert(direct.clone()) {
                    queue.push(direct);
                }
                if nested_dir.is_dir() {
                    let mut nested = Vec::new();
                    collect_rs_files(&nested_dir, &mut nested);
                    for f in nested {
                        if test_only_files.insert(f.clone()) {
                            queue.push(f);
                        }
                    }
                }
            }
        }
    }

    let _ = src_root;
    test_only_files
}

fn module_child_dir(file: &Path) -> PathBuf {
    let stem = file.file_stem().and_then(|s| s.to_str()).unwrap_or("");
    let parent = file.parent().unwrap_or_else(|| Path::new(""));
    if matches!(stem, "lib" | "main" | "mod") {
        parent.to_path_buf()
    } else {
        parent.join(stem)
    }
}

fn check_always_banned(label: &str, source: &str) -> Vec<String> {
    let no_comments = strip_comments_only(source);
    let no_strings = strip_comments_and_strings(source);
    let mut violations = Vec::new();

    for (idx, (line_raw, line_code)) in no_comments.lines().zip(no_strings.lines()).enumerate() {
        let lineno = idx + 1;
        for &tok in TARGET_CFG_TOKENS {
            if contains_ident(line_code, tok) {
                violations.push(format!("{label}:{lineno}: 禁止裸平台条件 `{tok}`"));
            }
        }
        for &tok in ALWAYS_BANNED_TOKENS {
            // `wasm32` 可能出现在字符串值（如 `target_arch = "wasm32"`）或标识符中。
            let hit = if tok == "wasm32" {
                contains_ident(line_raw, tok)
            } else {
                contains_ident(line_code, tok)
            };
            if hit {
                violations.push(format!("{label}:{lineno}: 禁止平台标识 `{tok}`"));
            }
        }
    }

    violations
}

fn check_production_banned(label: &str, source: &str) -> Vec<String> {
    let no_comments = strip_comments_only(source);
    let no_strings = strip_comments_and_strings(source);
    let (is_test_line, _, _) = analyze_test_regions(&no_strings, &no_comments);
    let mut violations = Vec::new();

    for (idx, line) in no_strings.lines().enumerate() {
        if is_test_line.get(idx).copied().unwrap_or(false) {
            continue;
        }
        let lineno = idx + 1;
        if line.contains("std::thread") {
            violations.push(format!("{label}:{lineno}: 生产代码禁止直接使用 `std::thread`"));
        }
        if line.contains("thread_local!") {
            violations.push(format!(
                "{label}:{lineno}: 生产代码禁止裸 `thread_local!`，请改用 `libos::tls::declare!`"
            ));
        }
        if line.contains("std::time::Instant")
            || (line.contains("use std::time::") && contains_ident(line, "Instant"))
        {
            violations.push(format!(
                "{label}:{lineno}: 生产代码禁止直接使用 `std::time::Instant`，请改用 `libos::clock::Instant`"
            ));
        }
        for &marker in PRODUCTION_ONLY_BANNED_MARKERS {
            if contains_ident(line, marker) {
                violations.push(format!(
                    "{label}:{lineno}: 生产代码禁止使用测试专用平台标记 `{marker}`"
                ));
            }
        }
    }

    violations
}

#[test]
fn engine_has_zero_bare_platform_cfg_and_wasm_bindings() {
    let root = manifest_dir();
    let self_file = root.join("tests/platform_free_guard.rs");
    let mut files = Vec::new();
    for sub in ["src", "tests", "examples", "test-support"] {
        collect_rs_files(&root.join(sub), &mut files);
    }
    let build_rs = root.join("build.rs");
    if build_rs.is_file() {
        files.push(build_rs);
    }
    files.sort();
    assert!(!files.is_empty(), "平台无关守卫未扫到任何源文件");

    let mut violations = Vec::new();
    for file in files {
        if file == self_file {
            continue;
        }
        let source = fs::read_to_string(&file)
            .unwrap_or_else(|e| panic!("无法读取 {}：{e}", file.display()));
        violations.extend(check_always_banned(&relative(&file), &source));
    }

    assert!(
        violations.is_empty(),
        "packages/engine 存在违禁平台分支或平台绑定（共 {} 处）：\n{}",
        violations.len(),
        violations.join("\n")
    );
}

#[test]
fn engine_production_code_is_strictly_platform_free() {
    let root = manifest_dir();
    let src_root = root.join("src");
    let mut src_files = Vec::new();
    collect_rs_files(&src_root, &mut src_files);
    src_files.sort();
    assert!(!src_files.is_empty(), "未扫到 packages/engine/src 源文件");

    let test_only_files = discover_test_only_src_files(&src_root, &src_files);
    let mut violations = Vec::new();

    for file in &src_files {
        if test_only_files.contains(file) {
            continue;
        }
        let source = fs::read_to_string(file)
            .unwrap_or_else(|e| panic!("无法读取 {}：{e}", file.display()));
        violations.extend(check_production_banned(&relative(file), &source));
    }

    let build_rs = root.join("build.rs");
    if build_rs.is_file() {
        let source = fs::read_to_string(&build_rs).expect("读取 build.rs");
        violations.extend(check_production_banned("build.rs", &source));
    }

    assert!(
        violations.is_empty(),
        "packages/engine 生产代码存在违禁平台依赖（共 {} 处）：\n{}",
        violations.len(),
        violations.join("\n")
    );
}

#[test]
fn guard_rejects_forbidden_patterns() {
    assert!(!check_always_banned("sample.rs", "#[cfg(target_arch = \"wasm32\")]\nfn f() {}").is_empty());
    assert!(!check_always_banned("sample.rs", "#[cfg(all(\n    target_family = \"wasm\",\n    feature = \"verification-harness\"\n))]\nfn f() {}").is_empty());
    assert!(!check_always_banned("sample.rs", "use web_sys::Window;").is_empty());
    assert!(!check_always_banned("sample.rs", "let _ = js_sys::Array::new();").is_empty());
    assert!(!check_always_banned("sample.rs", "use wasm_bindgen::JsValue;").is_empty());
    assert!(check_always_banned("sample.rs", "// wasm32 target_arch web_sys\nfn ok() {}").is_empty());

    assert!(!check_production_banned("prod.rs", "fn f() { std::thread::sleep(d); }").is_empty());
    assert!(!check_production_banned("prod.rs", "fn f() { let _ = std::time::Instant::now(); }").is_empty());
    assert!(!check_production_banned("prod.rs", "use std::time::{Duration, Instant};").is_empty());
    assert!(!check_production_banned("prod.rs", "thread_local! { static X: u32 = 0; }").is_empty());
    assert!(!check_production_banned("prod.rs", "#[cfg(libos_native)]\nfn f() {}").is_empty());
    assert!(
        !check_production_banned(
            "prod.rs",
            "#[cfg(all(\n    feature = \"verification-harness\",\n    libos_native\n))]\nfn f() {}"
        )
        .is_empty()
    );
    assert!(
        check_production_banned(
            "prod.rs",
            "#[cfg(all(\n    test,\n    libos_native\n))]\nmod tests {\n    fn t() {\n        let _ = std::time::Instant::now();\n        std::thread::yield_now();\n    }\n}\n"
        )
        .is_empty()
    );
}
