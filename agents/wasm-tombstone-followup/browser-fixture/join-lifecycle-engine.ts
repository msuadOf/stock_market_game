import * as glue from "./pkg/web_wasm.js";
import { bindFacadeThreadEnvironment, installFacadeSlotLayout } from "../../../apps/web/src/host/engine-clock-env.ts";
import { instantiateFacadeModule } from "../../../apps/web/src/host/facade-wasm-module.ts";
import { createFacadeSharedMemory } from "../../../packages/libos/browser/facade-wasm-module.ts";
import { createFacadePrimaryHandshake } from "../../../apps/web/src/host/facade-engine-handshake.ts";

type Command = { type: "start"; controlPort: MessagePort } | { type: "spawn"; input: number } | { type: "join" | "quiesce" };
let stage: "cold" | "starting" | "ready" | "spawned" | "joined" | "quiescent" = "cold";
self.addEventListener("message", (event: MessageEvent<Command>) => {
  const command = event.data;
  void (async () => {
    if (command.type === "start" && stage === "cold") {
      stage = "starting";
      const handshake = createFacadePrimaryHandshake({ port: command.controlPort, onFailure(error) { throw error; } });
      const memory = createFacadeSharedMemory({ isolated: self.crossOriginIsolated, initialPages: 128, maximumPages: 16384 });
      await handshake.registerMemory(memory);
      bindFacadeThreadEnvironment({ memory, role: "primary", postControl: (message) => handshake.postControl(message) });
      const module = await WebAssembly.compileStreaming(fetch("/agents/wasm-tombstone-followup/browser-fixture/pkg/web_wasm_bg.wasm"));
      const raw = instantiateFacadeModule(glue, module, memory);
      const primary = glue.wasm_tombstone_init_primary();
      await handshake.registerDeath(primary);
      glue.facade_slot_init(4);
      const layout = glue.facade_slot_layout();
      installFacadeSlotLayout(layout);
      glue.init_wasm_wait(0, 0, 100, 1000);
      const malloc = (raw as unknown as { __wbindgen_malloc(size: number, align: number): number }).__wbindgen_malloc;
      const gateAddress = malloc(16, 4);
      if (gateAddress === 0 || gateAddress % 4 !== 0 || gateAddress + 16 > memory.buffer.byteLength) throw new Error("join cleanup 闸门分配失败");
      new Int32Array(memory.buffer, gateAddress, 4).fill(0);
      self.postMessage({ type: "gate-address", gateAddress });
      await handshake.configure({ module, memory, layout, diagnostics: false });
      handshake.assertPoolConfigured();
      stage = "ready";
      self.postMessage({ type: "ready", poolReady: true, gateAddress });
    } else if (command.type === "spawn" && stage === "ready") {
      glue.verification_worker_handle_spawn(command.input);
      stage = "spawned";
      self.postMessage({ type: "spawned" });
    } else if (command.type === "join" && stage === "spawned") {
      const value = glue.verification_worker_handle_join();
      let duplicate: string;
      try {
        glue.verification_worker_handle_join();
        duplicate = "错误：重复 join 成功";
      } catch (error) {
        duplicate = String(error);
      }
      stage = "joined";
      self.postMessage({ type: "joined", value, duplicate });
    } else if (command.type === "quiesce" && stage === "joined") {
      stage = "quiescent";
      self.postMessage({ type: "quiescent" });
    } else {
      throw new Error(`join 生命周期夹具收到非法阶段命令 ${stage}/${command.type}`);
    }
  })().catch((error) => self.postMessage({ type: "fixture-error", message: String(error) }));
});
