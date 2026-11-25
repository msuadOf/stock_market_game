// wasm-bindgen 的 initSync 将实例缓存在模块变量中。每个任务单独建立词法作用域，
// 避免共用上一任务的 externref 表、异常 tag、栈及 TLS。
export function instanceFactory(source) {
  const imports = new Set();
  const body = source.replace(/^import \* as (\w+) from "([^"]+)"\s*$/gm, (_, variable, module) => {
    imports.add(module);
    return `const ${variable} = bindings[${JSON.stringify(module)}];`;
  }).replace(/^export (?=(function|class) )/gm, "");
  const footer = "export { initSync, __wbg_init as default };";
  if (!imports.size || !body.includes(footer) || !body.includes("function initSync(")) {
    throw new Error("锁定的 wasm-bindgen initSync 胶水结构已改变");
  }
  return "export function instantiate(bindings, options) {\n" + body.replace(footer, "return initSync(options);") + "\n}\n";
}
