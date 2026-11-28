/**
 * Where the proxy runs ./runtime-uses.ts (#1704, QA on PR #1773): never on its own event loop, which
 * every page request goes through.
 *
 * - One worker thread parses, one module at a time, with a time limit per module. A module that takes
 *   longer is answered "unproven" and the worker is replaced (the parse cannot be interrupted otherwise).
 * - At most `maxQueue` modules wait; one more is answered "unproven" at once.
 * - Each answer is kept by the module's content hash, so a module version is parsed once.
 * The worker runs the source text of `analyse` (a self-contained function) with TypeScript's parser,
 * which arrives with @inspa/core; without it every module is "unproven".
 */
import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";
import { hashSource } from "@inspa/core";
import { analyse, type RuntimeUses } from "./runtime-uses.js";

export interface UsesPoolOptions {
  /** Most time one module's parse may take (default 2,000 ms). */
  timeoutMs?: number;
  /** Most modules waiting behind the one being parsed (default 4). */
  maxQueue?: number;
  /** Most answers kept (default 2,000). */
  cacheSize?: number;
}

export interface UsesPool {
  /** The uses of `code` (cached by its content hash), or "unproven" when it cannot be had in time. */
  run(code: string): Promise<RuntimeUses>;
  /** Stop the worker; later runs answer "unproven". */
  close(): Promise<void>;
}

const WORKER_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const ts = require(workerData.typescript);
const analyse = new Function("return (" + workerData.analyse + ")")();
parentPort.postMessage({ ready: true });
parentPort.on("message", (job) => {
  let result;
  try {
    result = analyse(ts, job.code);
  } catch (err) {
    result = { ok: false, reason: "could not read the module" };
  }
  parentPort.postMessage({ id: job.id, result });
});
`;

function typescriptPath(): string | null {
  try {
    return createRequire(import.meta.url).resolve("typescript");
  } catch {
    return null;
  }
}

export function createUsesPool(options: UsesPoolOptions = {}): UsesPool {
  const timeoutMs = options.timeoutMs ?? 2000;
  const maxQueue = options.maxQueue ?? 4;
  const cacheSize = options.cacheSize ?? 2000;
  const cache = new Map<string, RuntimeUses>();
  const queue: { id: number; code: string; key: string; resolve: (uses: RuntimeUses) => void }[] = [];
  let worker: Worker | null = null;
  /** True once the current worker has loaded the parser: a module's time limit runs from then on. */
  let ready = false;
  let busy: { id: number; key: string; resolve: (uses: RuntimeUses) => void; timer: ReturnType<typeof setTimeout> } | null = null;
  let nextId = 1;
  let closed = false;
  let broken = false;
  const ts = typescriptPath();

  const remember = (key: string, uses: RuntimeUses) => {
    if (cache.size >= cacheSize) cache.delete(cache.keys().next().value!);
    cache.set(key, uses);
  };
  const spawn = (): Worker => {
    const w = new Worker(WORKER_SOURCE, { eval: true, workerData: { typescript: ts, analyse: analyse.toString() } });
    ready = false;
    w.unref();
    w.on("message", (message: { id: number; result: RuntimeUses; ready?: true }) => {
      if (message.ready) {
        if (worker === w) {
          ready = true;
          next();
        }
        return;
      }
      if (!busy || busy.id !== message.id) return;
      const done = busy;
      busy = null;
      clearTimeout(done.timer);
      remember(done.key, message.result);
      done.resolve(message.result);
      next();
    });
    const lost = () => {
      // A worker replaced after a timeout exits later: that is not the current worker's loss.
      if (worker !== w) return;
      worker = null;
      if (!ready) {
        // The worker could not even load the parser: it would not the next time either.
        broken = true;
        for (const job of queue.splice(0)) job.resolve({ ok: false, reason: "no parser" });
      }
      ready = false;
      if (busy) {
        const done = busy;
        busy = null;
        clearTimeout(done.timer);
        done.resolve({ ok: false, reason: "the parser stopped" });
      }
      next();
    };
    w.on("error", lost);
    w.on("exit", lost);
    return w;
  };
  const next = (): void => {
    if (busy || closed || broken || !queue.length) return;
    worker ??= spawn();
    // Loading the parser takes a while (about half a second): no module's time runs before it is loaded.
    if (!ready) return;
    const job = queue.shift()!;
    const w = worker;
    const timer = setTimeout(() => {
      // Too long: this module is unproven, and the worker (still parsing it) is replaced.
      if (!busy || busy.id !== job.id) return;
      const done = busy;
      busy = null;
      remember(done.key, { ok: false, reason: "too slow to read" });
      done.resolve({ ok: false, reason: "too slow to read" });
      if (worker === w) worker = null;
      ready = false;
      void w.terminate();
      next();
    }, timeoutMs);
    timer.unref?.();
    busy = { id: job.id, key: job.key, resolve: job.resolve, timer };
    w.postMessage({ id: job.id, code: job.code });
  };

  return {
    run(code: string): Promise<RuntimeUses> {
      if (closed || broken || ts === null) return Promise.resolve({ ok: false, reason: "no parser" });
      const key = `${code.length}:${hashSource(code)}`;
      const known = cache.get(key);
      if (known) return Promise.resolve(known);
      if (queue.length >= maxQueue) return Promise.resolve({ ok: false, reason: "too many modules waiting" });
      return new Promise((resolve) => {
        queue.push({ id: nextId++, code, key, resolve });
        next();
      });
    },
    async close(): Promise<void> {
      closed = true;
      for (const job of queue.splice(0)) job.resolve({ ok: false, reason: "closed" });
      if (busy) {
        clearTimeout(busy.timer);
        busy.resolve({ ok: false, reason: "closed" });
        busy = null;
      }
      const w = worker;
      worker = null;
      if (w) await w.terminate();
    },
  };
}
