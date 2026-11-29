import type { EngineHost } from "./engine-host.ts";
import type { HostFailure } from "./host-update.ts";
import { fatalDesktopInitializationMessage, fatalRemoteInitializationMessage, fatalWasmInitializationMessage, type StartupTarget } from "./startup-policy.ts";
import { WasmDocumentMemoryError, type DocumentHostTransitionOutcome, type WasmDocumentMemoryOwner, type WasmMemoryAdmissionTicket } from "./wasm-document-memory-owner.ts";
import { WasmHostInitializationError } from "./wasm-host-initialization-error.ts";
import type { WasmMemoryHandover, WasmMemoryPendingIntent } from "./wasm-memory-handover.ts";
import { WasmMemoryStorageError } from "./wasm-memory-storage.ts";
import type { StrictSaveEnvelope } from "../save/schema/root.ts";
import type { SessionSetup } from "../types/engine.ts";

export type HostTransitionOutcome = DocumentHostTransitionOutcome;
type SessionSelection = { setup: SessionSetup; seed: bigint; archive: StrictSaveEnvelope | null };
type HandoverIntent = Exclude<WasmMemoryPendingIntent, null>;

export interface MemoryHandoverUI {
  confirmMemoryHandover?(handover: WasmMemoryHandover, explicitIntent?: HandoverIntent): Promise<WasmMemoryPendingIntent>;
  confirmMemoryReloadRetry?(handover: Extract<WasmMemoryHandover, { kind: "frozen" }>): Promise<boolean>;
  reloadAfterMemoryNotice?(degraded: boolean): Promise<void>;
}

interface HandoverRequest extends MemoryHandoverUI {
  isCancelled(): boolean;
  readExplicitSelection(): Promise<HandoverIntent | undefined> | undefined;
}

export type SessionReload = {
  kind: "reload";
  notice: string;
  proceed(reload: MemoryHandoverUI["reloadAfterMemoryNotice"], isCancelled: () => boolean): Promise<void>;
};

export interface SessionHostAdapter {
  hostTransitionRef: { current: Promise<HostTransitionOutcome> };
  checkEnvironment(): void;
  confirmSelection?(request: HandoverRequest): Promise<{ kind: "confirmed"; intent: HandoverIntent } | { kind: "cancelled" } | SessionReload> | undefined;
  prepareArchive?(archive: StrictSaveEnvelope): Promise<void>;
  admit?(selection: SessionSelection, confirmedHandover: boolean): { kind: "admitted"; selection: SessionSelection } | SessionReload;
  createHost(selection: SessionSelection, onSpawnFailure: (failure: HostFailure) => void, onProgress: (message: string) => void): Promise<EngineHost>;
  loadArchive?(host: EngineHost, archive: StrictSaveEnvelope): Promise<void>;
  stopBeforeRelease(host: EngineHost): Promise<void> | undefined;
  beforeDispose(host: EngineHost): Promise<void> | undefined;
  finishRelease(): Promise<void> | undefined;
  describeStartupFailure(error: unknown): string | HostFailure;
}

interface HostAdapterOptions {
  target: StartupTarget;
  hostTransitionRef: SessionHostAdapter["hostTransitionRef"];
  checkWasmEnvironment(): void;
  memoryOwner?: WasmDocumentMemoryOwner;
  prepareWasmRestoreCapability?(archive: StrictSaveEnvelope): Promise<void>;
  createHost(setup: SessionSetup, seed: bigint, target: StartupTarget, onSpawnFailure: (failure: HostFailure) => void,
    archive: StrictSaveEnvelope | null, ticket?: WasmMemoryAdmissionTicket, onProgress?: (message: string) => void): Promise<EngineHost>;
}

function reloadHandover(admitted: { degraded: boolean; diagnostics: unknown }): SessionReload {
  return {
    kind: "reload",
    notice: admitted.degraded ? "灾备台账写入失败，当前重载交接仅由单通道保护；详情已保留，重载后请确认目标。" : "Memory 残留已达到回收阈值，已冻结本次选择；重载后请确认目标。",
    async proceed(reload, isCancelled) {
      if (reload === undefined) throw new WasmDocumentMemoryError("MEMORY_RESIDUAL_RELOAD_HANDOVER", "重载交接已保存；请重载后确认冻结目标。", { diagnostics: admitted.diagnostics });
      if (!isCancelled()) await reload(admitted.degraded);
    },
  };
}

export function createSessionHostAdapter(options: HostAdapterOptions): SessionHostAdapter {
  const { target } = options;
  const memoryOwner = target.kind === "wasm" ? options.memoryOwner : undefined;
  let ticket: WasmMemoryAdmissionTicket | undefined;
  return {
    hostTransitionRef: options.hostTransitionRef,
    checkEnvironment() {
      if (target.kind === "wasm") options.checkWasmEnvironment();
    },
    confirmSelection: memoryOwner === undefined ? undefined : (request) => {
      const retry = memoryOwner.pendingReloadRetry();
      if (retry !== undefined) {
        if (request.confirmMemoryReloadRetry === undefined) throw new WasmDocumentMemoryError("MEMORY_RELOAD_RETRY_CONFIRMATION_REQUIRED", "尚未提供原冻结交接重试确认，未分配游戏 Memory。");
        return request.confirmMemoryReloadRetry(retry).then((confirmed) => {
          if (!confirmed || request.isCancelled()) return { kind: "cancelled" };
          return reloadHandover(memoryOwner.retryReloadHandover());
        });
      }
      const pending = memoryOwner.pendingHandover();
      if (pending === undefined) return undefined;
      const confirm = request.confirmMemoryHandover;
      if (confirm === undefined) throw new WasmDocumentMemoryError("MEMORY_HANDOVER_CONFIRMATION_REQUIRED", "请先确认冻结的存档或新局目标，未分配游戏 Memory。");
      const selection = request.readExplicitSelection();
      const confirmChoice = async (explicitIntent?: HandoverIntent) => {
        if (request.isCancelled()) return { kind: "cancelled" } as const;
        const choice = await confirm(pending, explicitIntent);
        return choice === null ? { kind: "cancelled" } as const : { kind: "confirmed", intent: choice } as const;
      };
      return selection === undefined ? confirmChoice() : selection.then(confirmChoice);
    },
    prepareArchive: target.kind === "wasm" ? options.prepareWasmRestoreCapability : undefined,
    admit: memoryOwner === undefined ? undefined : ({ setup, seed, archive }, confirmedHandover) => {
      const admitted = memoryOwner.admit(archive === null ? { kind: "new", setup, seed: seed.toString() } : { kind: "load", archive }, { confirmedHandover });
      if (admitted.kind === "reload") return reloadHandover(admitted);
      ticket = admitted.ticket;
      const intent = admitted.intent;
      return { kind: "admitted", selection: intent.kind === "load"
        ? { setup: intent.archive.setup, seed: BigInt(intent.archive.seed), archive: intent.archive }
        : { setup: intent.setup, seed: BigInt(intent.seed), archive: null } };
    },
    createHost({ setup, seed, archive }, onSpawnFailure, onProgress) {
      return options.createHost(setup, seed, target, onSpawnFailure, archive, ticket, onProgress);
    },
    loadArchive: target.kind === "wasm" ? undefined : (host, archive) => host.load(archive),
    stopBeforeRelease(host) {
      if (ticket === undefined && (target.kind !== "remote" || target.market === undefined)) return host.stop();
    },
    beforeDispose(host) {
      if (memoryOwner === undefined || ticket === undefined) return undefined;
      const admitted = ticket;
      return (async () => {
        // protocol delta 不保证更新 baseline 缓存，先停权威推进再读取最终已提交位置。
        await host.stop();
        await host.refreshBaseline();
        memoryOwner.recordCommittedBoundary(admitted, { tick: host.tick(), day: host.day() });
      })();
    },
    finishRelease() {
      if (memoryOwner !== undefined && ticket !== undefined) return memoryOwner.finish(ticket);
    },
    describeStartupFailure(error) {
      if (target.kind === "tauri") return fatalDesktopInitializationMessage(error);
      if (target.kind === "remote") return fatalRemoteInitializationMessage(error);
      if (error instanceof WasmHostInitializationError) return error.failure;
      if (error instanceof WasmDocumentMemoryError || error instanceof WasmMemoryStorageError) return error;
      return fatalWasmInitializationMessage(error);
    },
  };
}
