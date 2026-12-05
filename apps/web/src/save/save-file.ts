import type { StrictSaveEnvelope } from "./schema/root.ts";
import { parseSaveJson, parseSaveSlot } from "./save-schema.ts";

export interface DayEndFileTarget {
  write(slot: unknown, isCurrent?: () => boolean): Promise<void>;
}

export interface SaveTextTarget {
  writeText(text: string, assertCurrent: () => void): Promise<void>;
}

export interface SaveFilePort {
  selectDayEndFileTarget(): Promise<SaveTextTarget | null>;
  loadFromFile<T>(beforeRead: (() => Promise<void>) | undefined, parse: (text: string) => T): Promise<T | null>;
}

export async function saveToFile(_slot: unknown): Promise<boolean> {
  throw new Error("日内禁止通过 saveToFile 保存当前状态；请用 selectDayEndFileTarget 选择目标，仅在自然日日结成功后由日终协调器写入候选。");
}

export function createSaveFileCommands(port: SaveFilePort) {
  return {
    saveToFile,
    async selectDayEndFileTarget(): Promise<DayEndFileTarget | null> {
      const target = await port.selectDayEndFileTarget();
      if (target === null) return null;
      return {
        async write(slot, isCurrent) {
          const assertCurrent = () => {
            if (isCurrent !== undefined && !isCurrent()) {
              throw new Error("旧局 generation 的日终文件写入已拒绝");
            }
          };
          assertCurrent();
          await target.writeText(JSON.stringify(parseSaveSlot(slot)), assertCurrent);
        },
      };
    },
    async loadFromFile(beforeRead?: () => Promise<void>): Promise<StrictSaveEnvelope | null> {
      const loaded = await port.loadFromFile(beforeRead, parseSaveJson);
      return loaded === null ? null : parseSaveSlot(loaded);
    },
  };
}
