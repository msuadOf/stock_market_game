import { CompressedIndexedDbSaveRepository } from "../save/indexed-db-save-repository.ts";
import { gzipSaveCodec } from "./gzip-save-codec.ts";
import { localPreferenceStorage } from "./browser-storage.ts";

let repository: CompressedIndexedDbSaveRepository | null = null;

export function readLegacyBrowserSave(): ReturnType<CompressedIndexedDbSaveRepository["load"]> {
  if (typeof window === "undefined") throw new Error("浏览器存储在当前运行环境不可用");
  repository ??= new CompressedIndexedDbSaveRepository(window.indexedDB, {
    getItem: key => localPreferenceStorage().getItem(key),
  }, gzipSaveCodec);
  return repository.load();
}

export async function readDesktopStartupSave(): Promise<unknown> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke("load_desktop_archive");
}
