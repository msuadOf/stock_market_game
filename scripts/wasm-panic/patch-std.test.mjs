import assert from "node:assert/strict";
import test from "node:test";
import { patchPanicSource } from "./patch-std.mjs";

const fixture = `fn panic_with_hook(
    payload: &mut dyn PanicPayload,
    location: &'static Location<'static>,
    can_unwind: bool,
    force_no_backtrace: bool,
) -> ! {
    let must_abort = panic_count::increase(true);
}
`;
const payloadFixture = `    impl<A: Send + 'static> PanicPayload for Payload<A> {
        fn take_box(&mut self) -> Box<dyn Any + Send> {
            match self.inner.take() {
                Some(a) => Box::new(a) as Box<dyn Any + Send>,
                None => process::abort(),
            }
        }

        fn get(&mut self) -> &(dyn Any + Send) {
            match self.inner {
                Some(ref a) => a,
                None => process::abort(),
            }
        }
    }
`;

test("Payload 的 as_str 零分配返回静态字符串与 String", { timeout: 10000 }, () => {
  const patched = patchPanicSource(fixture + payloadFixture);
  const payloadImpl = patched.match(/impl<A: Send \+ 'static> PanicPayload for Payload<A> \{[\s\S]*?\n    \}/)?.[0];
  assert.ok(payloadImpl, "Payload impl 必须保留");
  const asStr = payloadImpl.match(/(?:#\[cfg\(panic = "abort"\)\]\s*)?fn as_str\(&mut self\) -> Option<&str> \{[\s\S]*?\n        \}/)?.[0];
  assert.ok(asStr, "Payload 必须覆盖 as_str");
  assert.match(asStr, /^\s*#\[cfg\(panic = "abort"\)\]\s*fn as_str/);
  assert.match(asStr, /None => None/);
  assert.doesNotMatch(asStr, /\.take\(\)|\.clone\(\)/);
  assert.match(asStr, /downcast_ref::<String>\(\)\.map\(String::as_str\)/);
  assert.match(asStr, /downcast_ref::<&'static str>\(\)/);
  assert.match(asStr, /Some\(\*message\)/);
  assert.match(asStr, /None/);
  assert.doesNotMatch(asStr, /take_box|Box::new|format!|to_string|to_owned/);
});

test("unwind 不编译 Payload 的 as_str 覆盖", { timeout: 10000 }, () => {
  const patched = patchPanicSource(fixture + payloadFixture);
  const payloadImpl = patched.match(/impl<A: Send \+ 'static> PanicPayload for Payload<A> \{[\s\S]*?\n    \}/)?.[0];
  assert.ok(payloadImpl, "Payload impl 必须保留");
  const abortOnly = /^\s*#\[cfg\(panic = "abort"\)\]\s*fn as_str\(&mut self\) -> Option<&str> \{[\s\S]*?\n        \}/m;
  assert.match(payloadImpl, abortOnly);
  const unwindPayloadImpl = payloadImpl.replace(abortOnly, "");
  assert.doesNotMatch(unwindPayloadImpl, /fn as_str/);
  assert.equal(unwindPayloadImpl.replace(/\n\n    \}$/, "\n    }"), payloadFixture.match(/impl<A: Send \+ 'static> PanicPayload for Payload<A> \{[\s\S]*?\n    \}/)?.[0]);
});

test("共同 panic 入口在标准库处理前调用诊断入口", { timeout: 10000 }, () => {
  const patched = patchPanicSource(fixture + payloadFixture);
  assert.match(patched, /panic_with_hook\([^]*?wasm_tombstone_early[^]*?panic_count::increase/);
  assert.match(patched, /payload\.as_str\(\)/);
  assert.match(patched, /fn wasm_tombstone_std_marker\(\)/);
  assert.equal((patched.match(/intrinsics::abort\(\)/g) ?? []).length, 1);
  assert.match(patched, /#\[cfg\(target_arch = "wasm32"\)\]\s*\{\s*unsafe extern "C" \{ fn wasm_tombstone_early/);
  assert.match(patched, /#\[cfg\(panic = "abort"\)\]\s*intrinsics::abort\(\);/);
  assert.doesNotMatch(patched, /cfg\(all\(target_arch = "wasm32", panic = "abort"\)\)/);
});
test("缺失、重复或已打补丁的入口必须显式失败", { timeout: 10000 }, () => {
  assert.throws(() => patchPanicSource(""), /入口/);
  assert.throws(() => patchPanicSource(fixture + fixture), /入口/);
  assert.throws(() => patchPanicSource(patchPanicSource(fixture)), /入口/);
  assert.throws(() => patchPanicSource(fixture + payloadFixture + payloadFixture), /入口|Payload/);
});
