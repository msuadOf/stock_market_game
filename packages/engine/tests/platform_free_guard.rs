//! Engine production stays platform independent. Tests may use std facilities and libos markers.
use proc_macro2::{LineColumn, TokenStream, TokenTree};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc,
    },
};
use syn::{
    punctuated::Punctuated,
    spanned::Spanned,
    visit::{self, Visit},
    Attribute, Item, Meta, Token, UseTree,
};

fn test_only(attrs: &[Attribute]) -> bool {
    fn requires_test(meta: &Meta) -> bool {
        if meta.path().is_ident("test") {
            return true;
        }
        let Meta::List(list) = meta else { return false };
        let Ok(args) = list.parse_args_with(Punctuated::<Meta, Token![,]>::parse_terminated) else {
            return false;
        };
        (list.path.is_ident("all") && args.iter().any(requires_test))
            || (list.path.is_ident("any") && !args.is_empty() && args.iter().all(requires_test))
    }
    attrs.iter().any(|a| {
        a.path().is_ident("cfg") && a.parse_args::<Meta>().is_ok_and(|m| requires_test(&m))
    })
}

#[derive(Default)]
struct TestRegions(Vec<(LineColumn, LineColumn)>);
macro_rules! visit_gated {
    ($method:ident, $ty:ident) => {
        fn $method(&mut self, node: &'ast syn::$ty) {
            if test_only(&node.attrs) {
                self.0.push((node.span().start(), node.span().end()));
            } else {
                visit::$method(self, node);
            }
        }
    };
}
impl<'ast> Visit<'ast> for TestRegions {
    visit_gated!(visit_item_mod, ItemMod);
    visit_gated!(visit_item_fn, ItemFn);
    visit_gated!(visit_item_impl, ItemImpl);
    visit_gated!(visit_item_struct, ItemStruct);
    visit_gated!(visit_item_enum, ItemEnum);
    visit_gated!(visit_item_static, ItemStatic);
    visit_gated!(visit_item_const, ItemConst);
    visit_gated!(visit_item_macro, ItemMacro);
    visit_gated!(visit_item_use, ItemUse);
    visit_gated!(visit_impl_item_fn, ImplItemFn);
    visit_gated!(visit_field, Field);
    visit_gated!(visit_local, Local);
    visit_gated!(visit_expr_block, ExprBlock);
    visit_gated!(visit_expr_call, ExprCall);
    visit_gated!(visit_expr_if, ExprIf);
    visit_gated!(visit_expr_method_call, ExprMethodCall);
}

struct ParsedSource {
    source: String,
    ast: syn::File,
}

fn parse_source(file: &Path) -> ParsedSource {
    let source = fs::read_to_string(file).unwrap();
    let ast = syn::parse_file(&source).unwrap();
    ParsedSource { source, ast }
}

fn module_requests(
    file: &Path,
    gated: bool,
    cache: &mut BTreeMap<PathBuf, ParsedSource>,
) -> Vec<(PathBuf, bool)> {
    if !cache.contains_key(file) {
        cache.insert(file.to_owned(), parse_source(file));
    }
    fn walk(
        items: &[Item],
        dir: &Path,
        path_base: &Path,
        gated: bool,
        requests: &mut Vec<(PathBuf, bool)>,
    ) {
        for item in items {
            let Item::Mod(m) = item else { continue };
            let gated = gated || test_only(&m.attrs);
            let child = dir.join(m.ident.to_string());
            if let Some((_, items)) = &m.content {
                walk(items, &child, &child, gated, requests);
                continue;
            }
            let explicit = m.attrs.iter().find(|a| a.path().is_ident("path")).map(|a| {
                let Meta::NameValue(v) = &a.meta else {
                    panic!("invalid path")
                };
                let syn::Expr::Lit(lit) = &v.value else {
                    panic!("invalid path")
                };
                let syn::Lit::Str(s) = &lit.lit else {
                    panic!("invalid path")
                };
                path_base.join(s.value())
            });
            let path = explicit.unwrap_or_else(|| {
                let rs = child.with_extension("rs");
                if rs.is_file() {
                    rs
                } else {
                    child.join("mod.rs")
                }
            });
            requests.push((path, gated));
        }
    }
    let parent = file.parent().unwrap();
    let stem = file.file_stem().unwrap();
    let dir = if ["lib", "mod", "main"].iter().any(|s| stem == *s) {
        parent.to_owned()
    } else {
        parent.join(stem)
    };
    let parsed = &cache[file];
    let mut requests = Vec::new();
    walk(
        &parsed.ast.items,
        &dir,
        parent,
        gated || test_only(&parsed.ast.attrs),
        &mut requests,
    );
    requests
}

fn module_files(
    file: &Path,
    gated: bool,
    seen: &mut BTreeSet<(PathBuf, bool)>,
    cache: &mut BTreeMap<PathBuf, ParsedSource>,
) {
    let file = file.canonicalize().unwrap();
    if !seen.insert((file.clone(), gated)) {
        return;
    }
    for (path, gated) in module_requests(&file, gated, cache) {
        module_files(&path, gated, seen, cache);
    }
}

struct TestDir(PathBuf);

impl Drop for TestDir {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn module_files_reuses_cached_ast_across_gated_paths() {
    static NEXT_ID: AtomicU64 = AtomicU64::new(0);
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!("platform-free-guard-{}-{id}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    let cleanup = TestDir(dir.clone());
    let lib = dir.join("lib.rs");
    let child = dir.join("child.rs");
    fs::write(&lib, "mod child;\n").unwrap();
    fs::write(&child, "pub fn child() {}\n").unwrap();

    let mut seen = BTreeSet::new();
    let mut cache = BTreeMap::new();
    module_files(&lib, false, &mut seen, &mut cache);

    let child = child.canonicalize().unwrap();
    let cached_child: Vec<_> = cache
        .iter()
        .filter(|(path, _)| **path == child)
        .map(|(_, parsed)| parsed)
        .collect();
    assert_eq!(cached_child.len(), 1);
    let ast = &cached_child[0].ast as *const syn::File;
    module_files(&child, true, &mut seen, &mut cache);

    assert!(seen.contains(&(child.clone(), false)));
    assert!(seen.contains(&(child.clone(), true)));
    assert_eq!(cache.len(), 2);
    let cached_child: Vec<_> = cache
        .iter()
        .filter(|(path, _)| **path == child)
        .map(|(_, parsed)| parsed)
        .collect();
    assert_eq!(cached_child.len(), 1);
    assert_eq!(&cached_child[0].ast as *const syn::File, ast);
    drop(cleanup);
    assert!(!dir.exists());
}

fn forbidden_path(path: &[String]) -> bool {
    path.starts_with(&["std".into(), "thread".into()])
        || path.starts_with(&["std".into(), "time".into(), "Instant".into()])
}

fn forbidden_use(tree: &UseTree, path: &mut Vec<String>) -> bool {
    match tree {
        UseTree::Path(p) => {
            path.push(p.ident.to_string());
            let banned = forbidden_path(path) || forbidden_use(&p.tree, path);
            path.pop();
            banned
        }
        UseTree::Group(g) => g.items.iter().any(|t| forbidden_use(t, path)),
        UseTree::Glob(_) => path == &["std", "time"] || path == &["std"],
        _ => {
            let name = match tree {
                UseTree::Name(n) => &n.ident,
                UseTree::Rename(r) => &r.ident,
                _ => unreachable!(),
            };
            path.push(name.to_string());
            let banned = forbidden_path(path);
            path.pop();
            banned
        }
    }
}

fn punct(token: Option<&TokenTree>, expected: char) -> bool {
    matches!(token, Some(TokenTree::Punct(p)) if p.as_char() == expected)
}

fn check(source: &str, production: bool) -> Vec<String> {
    let ast = syn::parse_file(source).unwrap();
    check_with_ast(source, &ast, production)
}

fn check_with_ast(source: &str, ast: &syn::File, production: bool) -> Vec<String> {
    let mut regions = TestRegions::default();
    regions.visit_file(ast);
    let mut errors = Vec::new();
    fn scan(stream: TokenStream, regions: &TestRegions, prod: bool, errors: &mut Vec<String>) {
        let tokens: Vec<_> = stream.into_iter().collect();
        for (i, t) in tokens.iter().enumerate() {
            if let TokenTree::Group(g) = t {
                let after_hash = i.checked_sub(1).is_some_and(|j| punct(tokens.get(j), '#'))
                    || (i >= 2 && punct(tokens.get(i - 2), '#') && punct(tokens.get(i - 1), '!'));
                let doc_attr = after_hash
                    && matches!(g.stream().into_iter().next(), Some(TokenTree::Ident(id)) if id == "doc");
                if !doc_attr {
                    scan(g.stream(), regions, prod, errors);
                }
                continue;
            }
            let loc = t.span().start();
            let in_prod = prod && !regions.0.iter().any(|(lo, hi)| *lo <= loc && loc < *hi);
            let word = t.to_string();
            let report = |errors: &mut Vec<String>| errors.push(format!("{}: {}", loc.line, word));
            match t {
                TokenTree::Literal(_) if word.contains("wasm32") => report(errors),
                TokenTree::Ident(_) => {
                    if word.starts_with("target_")
                        && [
                            "arch",
                            "family",
                            "os",
                            "env",
                            "abi",
                            "pointer_width",
                            "endian",
                            "feature",
                            "vendor",
                            "has_atomic",
                        ]
                        .contains(&&word[7..])
                        || ["wasm32", "web_sys", "js_sys", "wasm_bindgen"].contains(&word.as_str())
                    {
                        report(errors);
                    }
                    if matches!(word.as_str(), "cfg" | "cfg_attr") {
                        if let Some(TokenTree::Group(g)) =
                            tokens.get(i + 1 + usize::from(punct(tokens.get(i + 1), '!')))
                        {
                            fn shorthand(ts: TokenStream) -> bool {
                                ts.into_iter().any(|t| match t {
                                    TokenTree::Group(g) => shorthand(g.stream()),
                                    TokenTree::Ident(id) => id == "unix" || id == "windows",
                                    _ => false,
                                })
                            }
                            if shorthand(g.stream()) {
                                report(errors);
                            }
                        }
                    }
                    if !in_prod {
                        continue;
                    }
                    if ["libos_native", "libos_linux", "libos_unix", "libos_wasm"]
                        .contains(&word.as_str())
                        || (word == "thread_local"
                            && tokens.get(i + 1).is_some_and(|t| t.to_string() == "!"))
                    {
                        report(errors);
                    }
                    if word == "extern"
                        && tokens.get(i + 1..i + 4).is_some_and(|suffix| {
                            suffix.iter().zip(["crate", "std", "as"]).all(|(token, expected)| {
                                matches!(token, TokenTree::Ident(id) if id.to_string().trim_start_matches("r#") == expected)
                            })
                        })
                    {
                        report(errors);
                    }
                    if word == "std" {
                        let mut names = vec![word.clone()];
                        let mut j = i + 1;
                        while tokens.get(j).is_some_and(|t| t.to_string() == ":")
                            && tokens.get(j + 1).is_some_and(|t| t.to_string() == ":")
                        {
                            let Some(TokenTree::Ident(id)) = tokens.get(j + 2) else {
                                break;
                            };
                            names.push(id.to_string());
                            j += 3;
                        }
                        if forbidden_path(&names) {
                            report(errors);
                        }
                    }
                    if word == "use" {
                        let end = tokens[i + 1..]
                            .iter()
                            .position(|t| matches!(t,TokenTree::Punct(p) if p.as_char()==';'));
                        if let Some(n) = end {
                            let ts = tokens[i..=i + 1 + n].iter().cloned().collect();
                            if syn::parse2::<syn::ItemUse>(ts)
                                .is_ok_and(|u| forbidden_use(&u.tree, &mut Vec::new()))
                            {
                                report(errors);
                            }
                        }
                    }
                }
                _ => {}
            }
        }
    }
    // Parse original tokens to preserve locations. Doc comments are literals after lexing.
    let stream: TokenStream = source.parse().unwrap();
    scan(
        stream,
        &regions,
        production && !test_only(&ast.attrs),
        &mut errors,
    );
    errors
}

fn manifest_ok(text: &str) -> bool {
    let manifest: toml::Table = toml::from_str(text).unwrap();
    if manifest.contains_key("target") {
        return false;
    }
    let platform_name = |s: &str| {
        s.split(['-', '_', '/']).any(|x| {
            matches!(
                x,
                "native"
                    | "wasm"
                    | "wasm32"
                    | "unix"
                    | "windows"
                    | "linux"
                    | "macos"
                    | "browser"
                    | "android"
                    | "ios"
            )
        })
    };
    if let Some(features) = manifest.get("features").and_then(|f| f.as_table()) {
        if features.iter().any(|(k, v)| {
            platform_name(k)
                || v.as_array()
                    .unwrap()
                    .iter()
                    .any(|v| platform_name(v.as_str().unwrap()))
        }) {
            return false;
        }
    }
    for section in ["dependencies", "dev-dependencies", "build-dependencies"] {
        if let Some(deps) = manifest.get(section).and_then(|v| v.as_table()) {
            if deps.iter().any(|(k, v)| {
                ["web-sys", "js-sys", "wasm-bindgen"]
                    .contains(&v.get("package").and_then(|p| p.as_str()).unwrap_or(k))
                    || v.get("features")
                        .and_then(|f| f.as_array())
                        .is_some_and(|features| {
                            features
                                .iter()
                                .filter_map(|f| f.as_str())
                                .any(platform_name)
                        })
            }) {
                return false;
            }
        }
    }
    true
}

#[test]
fn engine_is_platform_free() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    assert!(manifest_ok(
        &fs::read_to_string(root.join("Cargo.toml")).unwrap()
    ));
    enum Job {
        Graph(PathBuf, bool),
        Check {
            index: usize,
            file: PathBuf,
            production: bool,
        },
    }
    enum WorkResult {
        Graph(Vec<(PathBuf, bool)>),
        Check(usize, Vec<String>),
    }

    let graph = BTreeSet::new();
    let workers = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1)
        .min(8);
    let (result_tx, result_rx) = mpsc::channel();
    let mut senders = Vec::new();
    std::thread::scope(|scope| {
        let mut handles = Vec::new();
        for _ in 0..workers {
            let (tx, rx) = mpsc::channel();
            senders.push(tx);
            let result_tx = result_tx.clone();
            handles.push(scope.spawn(move || {
                let mut cache = BTreeMap::new();
                while let Ok(job) = rx.recv() {
                    match job {
                        Job::Graph(file, gated) => {
                            let requests = module_requests(&file, gated, &mut cache);
                            result_tx.send(WorkResult::Graph(requests)).unwrap();
                        }
                        Job::Check {
                            index,
                            file,
                            production,
                        } => {
                            let parsed = cache
                                .entry(file.clone())
                                .or_insert_with(|| parse_source(&file));
                            let errors = check_with_ast(&parsed.source, &parsed.ast, production)
                                .into_iter()
                                .map(|error| format!("{}:{error}", file.display()))
                                .collect();
                            result_tx.send(WorkResult::Check(index, errors)).unwrap();
                        }
                    }
                }
            }));
        }
        drop(result_tx);

        let (graph, mut owners, mut next_owner) = {
            let mut graph = graph;
            let mut owners = BTreeMap::new();
            let mut next_owner = 0;
            let mut schedule = |file: PathBuf, gated: bool| {
                if !graph.insert((file.clone(), gated)) {
                    return 0;
                }
                let owner = match owners.get(&file) {
                    Some(owner) => *owner,
                    None => {
                        let owner = next_owner % workers;
                        next_owner += 1;
                        owners.insert(file.clone(), owner);
                        owner
                    }
                };
                senders[owner].send(Job::Graph(file, gated)).unwrap();
                1
            };
            let mut outstanding = schedule(root.join("src/lib.rs").canonicalize().unwrap(), false);
            while outstanding > 0 {
                match result_rx.recv().unwrap() {
                    WorkResult::Graph(requests) => {
                        outstanding -= 1;
                        for (file, gated) in requests {
                            outstanding += schedule(file.canonicalize().unwrap(), gated);
                        }
                    }
                    WorkResult::Check(..) => panic!("unexpected check result during graph walk"),
                }
            }
            (graph, owners, next_owner)
        };

        let mut sources = BTreeMap::new();
        fn collect(dir: &Path, prod: bool, files: &mut BTreeMap<PathBuf, bool>) {
            if !dir.exists() {
                return;
            }
            for e in fs::read_dir(dir).unwrap() {
                let p = e.unwrap().path();
                if p.is_dir() {
                    collect(&p, prod, files)
                } else if p.extension().is_some_and(|s| s == "rs") {
                    files.insert(p.canonicalize().unwrap(), prod);
                }
            }
        }
        for (dir, prod) in [
            ("src", true),
            ("benches", true),
            ("examples", true),
            ("tests", false),
            ("test-support", true),
        ] {
            collect(&root.join(dir), prod, &mut sources);
        }
        sources.insert(root.join("build.rs").canonicalize().unwrap(), true);
        let sources: Vec<_> = sources
            .into_iter()
            .filter(|(file, _)| !file.ends_with("tests/platform_free_guard.rs"))
            .collect();
        let source_count = sources.len();
        let mut results = vec![None; source_count];
        for (index, (file, prod)) in sources.into_iter().enumerate() {
            let only_test =
                graph.contains(&(file.clone(), true)) && !graph.contains(&(file.clone(), false));
            let owner = match owners.get(&file) {
                Some(owner) => *owner,
                None => {
                    let owner = next_owner % workers;
                    next_owner += 1;
                    owners.insert(file.clone(), owner);
                    owner
                }
            };
            senders[owner]
                .send(Job::Check {
                    index,
                    file,
                    production: prod && !only_test,
                })
                .unwrap();
        }
        drop(senders);
        for _ in 0..source_count {
            match result_rx.recv().unwrap() {
                WorkResult::Check(index, errors) => results[index] = Some(errors),
                WorkResult::Graph(_) => panic!("unexpected graph result during checks"),
            }
        }
        let errors = results.into_iter().flatten().flatten().collect::<Vec<_>>();
        assert!(errors.is_empty(), "{}", errors.join("\n"));
        for handle in handles {
            handle.join().unwrap();
        }
    });
}

#[test]
fn forbidden_patterns_are_rejected() {
    for source in [
        "#[cfg(unix)] fn f(){}",
        "fn f(){let _=cfg!(unix);}",
        "#[cfg(any(windows,test))] fn f(){}",
        "use std::{thread,time::Instant};",
        "use std::time::{\n Duration,\n Instant as Timer};",
        "#[cfg(all(feature=\"verification-harness\",not(test)))] fn f(){std::thread::yield_now()}",
        "#[cfg(all(any(test,feature=\"x\"),libos_native))] fn f(){}",
        "fn f(){thread_local !{}}",
        "fn f(){let _=std::\n time::Instant::now();}",
        "#[cfg(target_arch=\"wasm32\")] fn f(){}",
        "use js_sys::Array;",
        "extern crate std as host; fn f() { host::thread::yield_now() }",
    ] {
        assert!(!check(source, true).is_empty(), "{source}");
    }
    assert!(check(
        "#[cfg(all(test,libos_native))] fn f(){std::thread::yield_now()}",
        true
    )
    .is_empty());
    for manifest in [
        "[target.'cfg(unix)'.dependencies]",
        "[features]\nwasm-only=[]",
        "[features]\nfast=['libos/wasm']",
        "[dependencies.alias]\npackage='web-sys'",
    ] {
        assert!(!manifest_ok(manifest), "{manifest}");
    }
}

#[test]
fn dependency_platform_features_are_rejected() {
    for manifest in [
        "[dependencies]\nlibos = { path = '../libos', features = ['wasm-pal-host'] }",
        "[build-dependencies.alias]\npackage='libos'\nfeatures=['wasm-pal-host']",
    ] {
        assert!(!manifest_ok(manifest), "{manifest}");
    }
    assert!(manifest_ok(
        "[dependencies]\nlibos = { path = '../libos', features = ['verification-harness'] }"
    ));
}
