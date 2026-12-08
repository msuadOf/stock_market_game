export interface WasmRuntimeOptions {
  /** 兼容旧装配信封的握手标志；产品只发送 true，不能切换引擎管线。 */
  readonly runtimeOverride?: boolean;
  readonly waitSettings?: {
    readonly spinUs: number;
    readonly quietUs: number;
    readonly fineUs: number;
    readonly coarseUs: number;
  };
}

// 这些是唯一 World 产品路径的 Web 宿主等待参数，单位为微秒；产品选择消息驱动阻塞，空队列时跳过热态自旋与 50ms quiet 轮询，直接进入 std mpsc 裸 recv。
// fineUs/coarseUs 仅用于协调者 recv_deadline 的相位限分片，不改变产品等待策略。
const RUNTIME_WAIT_SETTINGS = {
  spinUs: 0,
  quietUs: 0,
  fineUs: 500,
  coarseUs: 500,
} as const;

export function parseWasmRuntimeOptions(search: string): WasmRuntimeOptions {
  const values = new URLSearchParams(search).getAll("wasmRuntime");
  if (values.length === 0) return { runtimeOverride: true, waitSettings: RUNTIME_WAIT_SETTINGS };
  if (values.length !== 1) throw new Error("URL 参数 wasmRuntime 不得重复");
  if (values[0] === "0") throw new Error("URL 参数 wasmRuntime=0 已不支持；产品只运行 World");
  if (values[0] === "1") return { runtimeOverride: true, waitSettings: RUNTIME_WAIT_SETTINGS };
  throw new Error(`URL 参数 wasmRuntime 只接受 1，实际收到 ${JSON.stringify(values[0])}`);
}
