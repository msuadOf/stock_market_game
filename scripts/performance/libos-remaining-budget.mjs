#!/usr/bin/env node
// 从批次共享截止时间（Unix 秒）计算单个长命令可用的剩余预算。
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { LONG_VALIDATION_MAX_MS } from "../run-with-deadline.mjs";

export function remainingBudget(deadlineEpoch, nowMs = Date.now()) {
  if (!Number.isSafeInteger(deadlineEpoch) || deadlineEpoch <= 0) {
    throw new Error("共享截止时间必须是正整数 Unix 秒");
  }
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) throw new Error("当前时间必须是非负整数毫秒");
  const remaining = deadlineEpoch * 1000 - nowMs;
  if (remaining <= 0) throw new Error("性能验收批次的共享截止时间已耗尽");
  return Math.min(LONG_VALIDATION_MAX_MS, remaining);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const raw = readFileSync(process.argv[2], "utf8").trim();
    if (!/^[0-9]+$/u.test(raw)) throw new Error("共享截止时间文件必须是十进制 Unix 秒");
    process.stdout.write(String(remainingBudget(Number(raw))) + "\n");
  } catch (error) {
    process.stderr.write(`性能验收剩余预算不可用：${error.message}\n`);
    process.exitCode = 1;
  }
}
