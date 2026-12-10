// 浏览器和 Native 探针共享同一个测量窗，不依赖目标平台。
import { SCENARIO, validateTicksPerDay } from "../fixtures/libos-product-scenario.mjs";

export function resolvePerformanceWindow(input = SCENARIO.ticksPerDay, warmupTicks) {
  if (input !== null && typeof input === "object") {
    const {
      ticksPerDay = SCENARIO.ticksPerDay, warmupTicks: warmup, bridgeTicks,
      measurementStartTick, measuredTicks, measuredTradingDays, measurementEndTick,
    } = input;
    validateTicksPerDay(ticksPerDay);
    for (const [name, value] of Object.entries({ warmupTicks: warmup, bridgeTicks, measurementStartTick,
      measuredTicks, measuredTradingDays, measurementEndTick })) {
      if (!Number.isSafeInteger(value) || value < 0) throw new Error(`LibOS 性能测量窗 ${name} 无效`);
    }
    if (warmup === 0 || measuredTicks === 0 || measuredTradingDays === 0 ||
      measurementStartTick % ticksPerDay !== 0 || measurementEndTick % ticksPerDay !== 0 ||
      measuredTicks % ticksPerDay !== 0 || measuredTicks / ticksPerDay !== measuredTradingDays ||
      measurementStartTick !== warmup + bridgeTicks || measurementEndTick !== measurementStartTick + measuredTicks) {
      throw new Error("LibOS 性能测量窗跨日 tick 排程不在自然日界或 bridge 不匹配");
    }
    return { ticksPerDay, warmupTicks: warmup, bridgeTicks, measurementStartTick,
      measuredTicks, measuredTradingDays, measurementEndTick };
  }
  validateTicksPerDay(input);
  if (warmupTicks === undefined) return { ticksPerDay: input };
  if (!Number.isSafeInteger(warmupTicks) || warmupTicks < 0 || warmupTicks >= input) {
    throw new Error("LibOS 性能测量窗预热 tick 参数无效");
  }
  return { ticksPerDay: input, warmupTicks, measuredTicks: input - warmupTicks };
}

export function browserWindowParameters(window) {
  if (window.measurementStartTick !== undefined) return resolvePerformanceWindow(window);
  const { ticksPerDay, measuredTicks, warmupTicks, bridgeTicks, measurementEndTick, measuredTradingDays } = window;
  validateTicksPerDay(ticksPerDay);
  if (measuredTicks === undefined) return { ticksPerDay };
  if (!Number.isSafeInteger(measuredTicks) || measuredTicks < 1 || measuredTicks > ticksPerDay) {
    throw new Error("LibOS Browser 性能测量窗参数无效");
  }
  return { ticksPerDay, measuredTicks, warmupTicks, bridgeTicks, measurementEndTick, measuredTradingDays };
}

export function summarizeChromiumProcessCpu(start, end) {
  if (!(start instanceof Map) || !(end instanceof Map)) throw new Error("Chromium 进程 CPU 观测必须是 Map");
  for (const processes of [start, end]) {
    if (!(processes.size > 1 &&
      [...processes.values()].some(({ type }) => type === "renderer") &&
      [...processes.entries()].every(([id, { type, cpuTime }]) =>
        (typeof id === "string" && id.length > 0 || typeof id === "number" && Number.isFinite(id)) &&
        typeof type === "string" && type.length > 0 && Number.isFinite(cpuTime) && cpuTime >= 0))) {
      throw new Error("Chromium 进程 CPU 观测不完整");
    }
  }
  const startIds = [...start.keys()].map(String).sort();
  const endIds = [...end.keys()].map(String).sort();
  if (startIds.length !== endIds.length || startIds.some((id, index) => id !== endIds[index])) {
    throw new Error("测量窗内 Chromium 进程有进出，无法完整归因 CPU");
  }
  let cpuSeconds = 0;
  const cpuByProcess = [];
  for (const [id, { type, cpuTime }] of end) {
    const previous = start.get(id);
    if (previous === undefined) throw new Error("测量窗内 Chromium 进程有进出，无法完整归因 CPU");
    if (previous.type !== type || cpuTime < previous.cpuTime) throw new Error("Chromium 进程 CPU 计数不可归因");
    cpuSeconds += cpuTime - previous.cpuTime;
    cpuByProcess.push({ id, type, deltaNs: Math.round((cpuTime - previous.cpuTime) * 1e9) });
  }
  const cpuNs = Math.round(cpuSeconds * 1e9);
  if (!(Number.isSafeInteger(cpuNs) && cpuNs >= 0 &&
    cpuByProcess.every(({ deltaNs }) => Number.isSafeInteger(deltaNs) && deltaNs >= 0))) {
    throw new Error("Chromium 进程 CPU 计数超出安全整数范围");
  }
  cpuByProcess.sort((left, right) => String(left.id).localeCompare(String(right.id)));
  return { cpuNs, cpuByProcess };
}

export function instrumentWindow(host, {
  warmupTicks, measuredTicks, measurementStartTick = warmupTicks,
  measurementEndTick = measurementStartTick + measuredTicks, ticksPerDay, now, start, end,
}) {
  if (!Number.isSafeInteger(warmupTicks) || warmupTicks < 0 ||
    !Number.isSafeInteger(measuredTicks) || measuredTicks < 1 ||
    !Number.isSafeInteger(measurementStartTick) || measurementStartTick < warmupTicks ||
    !Number.isSafeInteger(measurementEndTick) || measurementEndTick !== measurementStartTick + measuredTicks) {
    throw new Error("LibOS 性能测量窗参数无效");
  }
  let completed = 0, startedAt, result;
  const tickNs = [];
  const intermediateCivils = new Set();
  const begin = async () => {
    if (startedAt === undefined) {
      await start();
      startedAt = now();
    }
  };
  return {
    host: {
      ...host,
      async state() {
        if (measurementStartTick === warmupTicks && completed === warmupTicks) await begin();
        return host.state();
      },
      async step() {
        if (completed === measurementStartTick) await begin();
        const measure = completed >= measurementStartTick && completed < measurementEndTick;
        const at = measure ? now() : undefined;
        const update = await host.step();
        if (at !== undefined) tickNs.push(now() - at);
        completed++;
        return update;
      },
      // free-restart 的校验首拍必须真实提交，但不能消耗测量窗的 tick 或计时样本。
      async stepUnmeasured() { return host.step(); },
      async civil() {
        const close = result === undefined && completed === measurementEndTick;
        const beforeMeasurement = result === undefined && ticksPerDay !== undefined && completed === measurementStartTick;
        const intermediate = result === undefined && ticksPerDay !== undefined &&
          completed > measurementStartTick && completed < measurementEndTick && completed % ticksPerDay === 0;
        if (intermediate && intermediateCivils.has(completed)) throw new Error("LibOS 性能测量窗重复遇到中间日结");
        const update = await host.civil();
        if (close) {
          const elapsedNs = now() - startedAt;
          result = { elapsedNs, tickNs, ...await end() };
        } else if (intermediate) {
          intermediateCivils.add(completed);
        } else if (!beforeMeasurement && result === undefined) {
          throw new Error("LibOS 性能测量窗提前遇到日结");
        }
        return update;
      },
    },
    results() {
      if (result === undefined) throw new Error("LibOS 性能测量窗未结束");
      if (tickNs.length !== measuredTicks) throw new Error("LibOS 性能测量窗 tick 计时样本不完整");
      return result;
    },
  };
}

export function measuredAuthority(witness, {
  warmupTicks, measuredTicks, measurementStartTick = warmupTicks,
  measurementEndTick = measurementStartTick + measuredTicks, measuredTradingDays, ticksPerDay, activeGroups,
}) {
  const firstTick = measurementStartTick + 1;
  const first = witness.trace.findIndex((entry) => entry.kind === "tick" && entry.tick === firstTick);
  if (first < 0) throw new Error("测量窗未提交完整交易 tick 和日结");
  let cursor = first;
  const facts = [];
  const civils = [];
  for (let tick = firstTick; tick <= measurementEndTick; tick++) {
    const entry = witness.trace[cursor++];
    if (entry?.kind !== "tick" || entry.tick !== tick) throw new Error("测量窗未提交完整交易 tick 和日结");
    facts.push(entry);
    const final = tick === measurementEndTick;
    const intermediate = ticksPerDay !== undefined && tick < measurementEndTick && tick % ticksPerDay === 0;
    if (final || intermediate) {
      const civil = witness.trace[cursor++];
      if (civil?.kind !== "civil" || civil.tick !== tick) throw new Error("测量窗未提交完整交易 tick 和日结");
      if (measuredTradingDays !== undefined && (typeof civil.civilDate !== "string" || civil.civilDate.length === 0)) {
        throw new Error("测量日结日期缺失");
      }
      facts.push(civil);
      civils.push(civil);
    }
  }
  if (facts.filter(({ kind }) => kind === "tick").length !== measuredTicks ||
    (measuredTradingDays !== undefined && civils.length !== measuredTradingDays)) {
    throw new Error("测量窗未提交完整交易 tick 和日结");
  }
  if (measurementStartTick === 60 && measuredTicks === 240 && measuredTradingDays === 4) {
    const expectedDates = ["2030-01-08", "2030-01-09", "2030-01-10", "2030-01-11"];
    if (civils.map(({ civilDate }) => civilDate).join(",") !== expectedDates.join(",")) {
      throw new Error("测量窗四个日结日期不符合 B-full 排程");
    }
  }
  const outcomes = facts.flatMap(({ facts: entries }) => entries.filter(({ event }) =>
    Object.hasOwn(event, "OrderAccepted") || Object.hasOwn(event, "OrderCanceled") || Object.hasOwn(event, "IntentRejected")));
  const checkpoint = measuredTradingDays === undefined ? witness.checkpoint : witness.measuredCheckpoint;
  if (checkpoint === undefined) throw new Error("测量窗缺少最终日结存档");
  const receiptCursor = checkpoint.ingress_receipt_cursors;
  if (typeof receiptCursor !== "object" || receiptCursor === null || !Object.hasOwn(receiptCursor, "next_account_ordinal") ||
    !Object.hasOwn(receiptCursor, "next_stock_ordinal")) throw new Error("日结存档没有实测 ingress receipt 游标");
  const trades = facts.flatMap(({ facts: entries }) => entries.flatMap(({ event }) =>
    Object.hasOwn(event, "Trade") ? [event.Trade] : []));
  const tradedDesks = new Set(trades.map(({ code }) => code));
  const playerTrades = trades.filter(({ maker, taker }) => maker === "0" || taker === "0");
  const playerTradedDesks = new Set(playerTrades.map(({ code }) => code));
  const npcTradeCount = trades.length - playerTrades.length;
  const accepts = outcomes.filter(({ event }) => Object.hasOwn(event, "OrderAccepted"));
  const playerAccepts = accepts.filter(({ event }) => event.OrderAccepted.account === "0").length;
  const npcOrders = accepts.length - playerAccepts;
  if (playerAccepts === 0 || npcOrders === 0 || playerTrades.length < 2 || npcTradeCount === 0 ||
    tradedDesks.size !== 2 || playerTradedDesks.size !== 2 || witness.desks !== 2 || witness.groups !== activeGroups) {
    throw new Error("测量窗缺少实际玩家、NPC 或双 Desk 活动");
  }
  return {
    facts,
    receiptWitness: {
      acknowledgedInputs: witness.inputs.filter(({ at }) => measurementStartTick === warmupTicks
        ? at >= warmupTicks && at < warmupTicks + measuredTicks
        : at >= firstTick && at <= measurementEndTick),
      outcomes, cursor: receiptCursor,
    },
    summary: {
      firstCommittedTick: facts[0].tick,
      lastCommittedTick: facts.at(-1).tick,
      lastCommittedSeq: facts.at(-1).to,
      activeGroups,
      deskExchanges: ["Shanghai", "Shenzhen"],
      playerAccepts, npcOrders,
    },
  };
}
