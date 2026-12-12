import assert from "node:assert/strict";
import { it } from "node:test";
import { palImports, pending, CLOSED } from "../packages/libos/browser/pal-imports.mjs";

function fixture() {
  return {
    origin: performance.timeOrigin, width: 1,
    lifecycle: new Int32Array(new SharedArrayBuffer(4)),
    memory: new WebAssembly.Memory({ initial: 1, maximum: 2, shared: true }),
  };
}

it("提交异常回滚本次计数、保留原因，下一次可正常提交", () => {
  const settings = fixture();
  settings.lifecycle[0] = 2;
  let first = true;
  const imports = palImports(settings, true, () => {
    if (first) {
      first = false;
      throw new Error("端口发送失败");
    }
  });
  const submit = () => imports.pal_submit(1, 1024, 0, 0, 64, 128);
  const status = submit();
  assert.equal(pending(settings), 2);
  assert.ok(status < 0);
  assert.match(new TextDecoder().decode(new Uint8Array(settings.memory.buffer, 64, -status).slice()), /pal_submit.*端口发送失败/);
  assert.equal(submit(), 1);
  assert.equal(pending(settings), 3);
});

it("提交错误有界，截断时不越界，无法字符串化仍显式报告", () => {
  const settings = fixture();
  const bytes = new Uint8Array(settings.memory.buffer);
  bytes[80] = 123;
  const submit = (error, capacity) => palImports(settings, true, () => { throw error; })
    .pal_submit(1, 1024, 0, 0, 64, capacity);
  assert.ok(submit("长".repeat(200), 16) < -16);
  assert.equal(bytes[80], 123);
  const status = submit(Object.create(null), 128);
  assert.ok(status < 0);
  assert.match(new TextDecoder().decode(bytes.slice(64, 64 - status)), /无法.*异常/);
  assert.equal(pending(settings), 0);
});

it("未绑定或已关闭时拒绝提交，不占用在途计数", () => {
  const settings = fixture();
  assert.equal(palImports(settings, false, null).pal_submit(1, 1024, 0, 0, 64, 128), 0);
  settings.lifecycle[0] = CLOSED;
  assert.equal(palImports(settings, true, () => assert.fail()).pal_submit(1, 1024, 0, 0, 64, 128), 0);
  assert.equal(pending(settings), 0);
});

it("旧调用缺少诊断缓冲区时不得覆写共享内存，原始错误仍可见", (t) => {
  const settings = fixture();
  const bytes = new Uint8Array(settings.memory.buffer);
  bytes.fill(17);
  const failure = new Error("旧宿主提交失败");
  const log = t.mock.method(console, "error", () => {});
  const imports = palImports(settings, true, () => { throw failure; });
  assert.equal(imports.pal_submit(1, 1024, 0, 0), 0);
  assert.equal(pending(settings), 0);
  assert.ok(bytes.every(value => value === 17));
  assert.equal(log.mock.calls[0].arguments[1], failure);
});
