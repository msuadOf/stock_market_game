export function fullHostFixturePlugin(root) {
  return {
    name: 'full-host-fixture',
    enforce: 'pre',
    transform(code, id) {
      if (!id.split('?')[0].endsWith('/src/host/engine-control-worker.ts')) return;
      // import.meta.glob 以 ?worker&url 读取 default URL；此处必须保持同一契约。
      return `import worker from '/@fs${root}/agents/wasm-tombstone-followup/browser-fixture/full-host-control.ts?worker&url'; export default worker;`;
    },
  };
}
