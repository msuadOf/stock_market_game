import { scheduleTimeout } from "../../../../packages/libos/browser/browser-transport.ts";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { remotePost } from "./remote-request.ts";
import type { RemoteRequestScope } from "./remote-request-scope.ts";
import { RemoteRestoreFailure, parseRestoreCommit } from "./remote-restore.ts";

function operationId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = bytesToHex(bytes);
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

export async function trackedRestore(scope: RemoteRequestScope, fetcher: typeof fetch, base: string, token: string,
  session: string, slot: unknown, disposed: () => boolean): Promise<string> {
  const operation_id = operationId();
  const raw = JSON.stringify(slot);
  if (raw === undefined) throw new RemoteRestoreFailure("rejected", "读档缺少 slot");
  const digest = bytesToHex(sha256(new TextEncoder().encode(raw)));
  const identity = { session_id: session, instance_id: session, operation_id };
  const post = remotePost(identity, token);
  post.body = JSON.stringify(identity).slice(0, -1) + ',"slot":' + raw + '}';
  post.headers = { ...post.headers, "x-session-restore-outcome": "commit-receipt-v1" };

  async function receipt(fetchFn: typeof fetch, url: string, init: RequestInit): Promise<string> {
    const response = await fetchFn(url, init);
    const outcome = response.headers.get("x-session-restore-outcome");
    if (init.method === "POST" && !response.ok && outcome === "rejected") {
      throw new RemoteRestoreFailure("rejected", "服务端拒绝读档：" + await response.text());
    }
    const body = await response.json();
    if (!body || body.operation_id !== operation_id || body.session_id !== session ||
      body.instance_id !== session || body.digest !== digest || body.outcome !== outcome) {
      throw new RemoteRestoreFailure("unknown", "未取得属于本次读档的回执");
    }
    if (response.status === 409 && outcome === "rejected") throw new RemoteRestoreFailure("rejected", "服务端确认本次读档被拒绝");
    if (response.status !== 200 || outcome !== "committed") throw new RemoteRestoreFailure("unknown", "读档结果未决");
    return parseRestoreCommit(body, null);
  }

  try {
    return await scope.request(fetcher, base + "/api/load", post, receipt) as string;
  } catch (error) {
    if (disposed() || error instanceof RemoteRestoreFailure && error.outcome === "rejected") throw error;
  }
  const params = new URLSearchParams({ session_id: session, instance_id: session });
  const url = base + "/api/restore-operations/" + operation_id + "?" + params;
  for (let attempt = 0; ; attempt++) {
    if (disposed()) throw new RemoteRestoreFailure("unknown", "远程会话已销毁");
    try {
      return await scope.request(fetcher, url, { method: "GET", cache: "no-store", headers: { authorization: "Bearer " + token } }, receipt) as string;
    } catch (error) {
      if (attempt === 2 || disposed() || error instanceof RemoteRestoreFailure && error.outcome === "rejected") throw error;
      await new Promise<void>(resolve => scheduleTimeout(resolve, (100 + Math.random() * 50) * 2 ** attempt));
    }
  }
}
