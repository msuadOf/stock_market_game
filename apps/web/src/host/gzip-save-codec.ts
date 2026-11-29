import type { SaveCompressionCodec } from "../save/save-repository.ts";

async function readBytes(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const result = await reader.read()
    if (result.done) break
    chunks.push(result.value)
    size += result.value.length
  }
  const joined = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    joined.set(chunk, offset)
    offset += chunk.length
  }
  return joined
}

function toBase64(bytes: Uint8Array): string {
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value)
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}

export const gzipSaveCodec: SaveCompressionCodec = {
  async encode(text) {
    const input = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))
    return toBase64(await readBytes(input))
  },
  async decode(text) {
    const bytes = fromBase64(text)
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    const input = new Blob([copy]).stream().pipeThrough(new DecompressionStream("gzip"))
    return new TextDecoder().decode(await readBytes(input))
  },
}
