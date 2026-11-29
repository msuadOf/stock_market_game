import { fillRandomBytes, hasRandomBytes } from "../../../../packages/libos/browser/browser-transport.ts";

export type SeedEntropy = (words: Uint32Array<ArrayBuffer>) => void;

const fillSeedWords: SeedEntropy = (words) => {
  fillRandomBytes(new Uint8Array(words.buffer, words.byteOffset, words.byteLength));
};

export function createNewSessionSeed(entropy: SeedEntropy | null = hasRandomBytes() ? fillSeedWords : null): bigint {
  if (typeof entropy !== "function") {
    throw new Error("无法生成新局 seed：运行环境未提供 crypto.getRandomValues，请检查安全上下文与浏览器支持");
  }
  const words = new Uint32Array(2);
  try {
    entropy(words);
  } catch (cause) {
    throw new Error(`无法生成新局 seed：crypto.getRandomValues 失败：${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
  return (BigInt(words[0]!) << 32n) | BigInt(words[1]!);
}
