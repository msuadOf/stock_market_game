const BASELINE = 16;

export class WorkerPoolHost {
  #slots = new Map();
  #nextId = 1;
  #peak = 0;
  #ready = 0;
  #retired = 0;
  #events = [];
  #recovery = [];

  constructor(settings, reply) {
    this.settings = settings;
    this.reply = reply;
    this.counters = new Int32Array(settings.shared);
    this.baseline = BASELINE;
    this.stackGate = new SharedArrayBuffer(4);
  }

  #time() {
    return (performance.timeOrigin - this.settings.origin) + performance.now();
  }

  #demand() {
    return Atomics.load(new Uint32Array(this.settings.memory.buffer, this.settings.demandAddress, 1), 0);
  }

  #publish() {
    this.#peak = Math.max(this.#peak, this.#slots.size);
    Atomics.store(this.counters, 1, this.#slots.size);
  }

  #create() {
    const id = this.#nextId++;
    if (id >= 4096) throw new RangeError("Step 0a 已用尽独立 slot ID");
    const root = this.settings.test !== "A6" && id === 1;
    const overflow = this.#slots.size >= this.baseline;
    const worker = new Worker("/worker.mjs", { type: "module", name: `libos-step0-${id}` });
    const channel = new MessageChannel();
    const slot = { worker, port: channel.port1, ready: false, overflow };
    this.#slots.set(id, slot);
    this.#publish();
    slot.port.onmessage = ({ data }) => {
      try {
        this.#message(id, data);
      } catch (error) {
        this.reply({ type: "failure", stage: "host", id, error: { message: String(error), stack: error.stack } });
      }
    };
    worker.onerror = (event) => this.reply({
      type: "failure", stage: "worker-event", id, error: { message: event.message, file: event.filename, line: event.lineno },
    });
    worker.postMessage({ ...this.settings, root, id, overflow, stackGate: this.stackGate, port: channel.port2 }, [channel.port2]);
  }

  start() {
    if (this.settings.singleUse) this.baseline += 1;
    this.#reconcile(this.baseline);
  }

  #reconcile(target) {
    while (this.#slots.size < target) this.#create();
  }

  #message(id, message) {
    const slot = this.#slots.get(id);
    if (!slot) throw new Error(`消息来自未注册 Worker ${id}`);
    switch (message.type) {
      case "ready":
        if (slot.ready) throw new Error(`Worker ${id} 重复就绪`);
        slot.ready = true;
        ++this.#ready;
        if (this.#ready === 1 || this.#ready === 8) {
          this.reply({ type: "progress", mechanism: "host-prewarm", ...this.stats() });
        }
        if (this.settings.test !== "A6" && this.#ready === this.baseline) this.reply({ type: "prewarmed", ...this.stats() });
        break;
      case "grow": {
        const previous = this.#slots.size;
        const receivedMs = this.#time();
        this.#reconcile(Math.max(this.baseline, Math.min(message.target, this.#demand())));
        if (this.#slots.size > previous) {
          this.#events.push({ requestedMs: message.requestedMs, receivedMs, atMs: this.#time(), from: previous,
            to: this.#slots.size, requested: message.target, clock: typeof document === "undefined" ? "worker" : "window" });
        }
        break;
      }
      case "exit":
      case "stack":
        if (message.recovery) this.#recovery.push({ id, ...message.recovery });
        // Worker 已释放 WASM 栈和 TLS，最后自行 close。宿主注销端口并补齐当前需求。
        slot.port.close();
        this.#slots.delete(id);
        ++this.#retired;
        this.#publish();
        if (message.type === "stack") {
          this.reply(message);
        } else {
          this.#reconcile(Math.max(this.baseline, this.#demand()));
        }
        break;
      case "result":
        this.reply({ ...message, ...this.stats() });
        break;
      case "busy":
      case "failure":
        this.reply(message);
        break;
      default:
        throw new Error(`未知 Worker 消息 ${message.type}`);
    }
  }

  run(caseId) { this.#slots.get(1).port.postMessage({ type: "run", caseId }); }

  stats() {
    return {
      liveWorkers: this.#slots.size, readyWorkers: [...this.#slots.values()].filter((slot) => slot.ready).length,
      peakWorkers: this.#peak, createdWorkers: this.#nextId - 1, retiredWorkers: this.#retired,
      liveIds: [...this.#slots.keys()], growEvents: this.#events, recoveries: this.#recovery,
    };
  }

  close() {
    for (const slot of this.#slots.values()) {
      slot.port.close();
      slot.worker.terminate();
    }
    this.#slots.clear();
    this.#publish();
  }
}

if (typeof document === "undefined") {
  let host;
  // Control Worker 只处理消息。若后续改动试图同步阻塞，立即向页面暴露错误。
  Atomics.wait = () => { throw new Error("Control Worker 禁止 Atomics.wait"); };
  self.onmessage = ({ data }) => {
    try {
      if (data.type === "start") {
        host = new WorkerPoolHost(data.settings, (message) => self.postMessage(message));
        host.start();
      } else if (data.type === "run") {
        host.run(data.caseId);
      } else if (data.type === "stats") {
        self.postMessage({ type: "stats", ...host.stats() });
      } else if (data.type === "close") {
        host.close();
        self.postMessage({ type: "closed" });
        self.close();
      } else {
        throw new Error(`未知 Control Worker 消息 ${data.type}`);
      }
    } catch (error) {
      self.postMessage({ type: "failure", stage: "control", error: { message: String(error), stack: error.stack } });
    }
  };
}
