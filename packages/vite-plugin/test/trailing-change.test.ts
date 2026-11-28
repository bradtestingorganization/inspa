/**
 * #109: Vite's watcher drops a `change` that comes within 50 ms of the one before for the same file, and the dropped
 * one is the newer content, so two quick edits hot-reloaded only the first and the page stayed behind the file. The
 * plugin looks at the file again after the throttle and emits the change the watcher dropped.
 */
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type ViteDevServer } from "vite";
import inspa from "../src/index.js";
import { TRAILING_CHECK_MS, watchTrailingChanges } from "../src/trailing-change.js";

let root: string;
let n = 0;
/** How Inspa writes a source file: a temp file next to it, renamed over it. */
const writeAtomic = (file: string, text: string) => {
  const tmp = `${file}.t${++n}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(() => {
  root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "inspa-trailing-")));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("watchTrailingChanges", () => {
  it("emits change again when the file changed after the change was seen, and only then", async () => {
    const file = path.join(root, "a.tsx");
    writeAtomic(file, "export const a = 1;\n");
    const watcher = new EventEmitter();
    const seen: string[] = [];
    watcher.on("change", (f: string) => seen.push(f));
    const stop = watchTrailingChanges(watcher, 20);
    try {
      watcher.emit("change", file); // the watcher saw the first write
      writeAtomic(file, "export const a = 2;\n"); // the second, whose change the throttle dropped
      await expect.poll(() => seen.length, { timeout: 2_000 }).toBe(2);
      expect(seen).toEqual([file, file]);
      // The re-emitted change is looked at too, and the file has not changed since: nothing more.
      await sleep(100);
      expect(seen).toHaveLength(2);

      watcher.emit("change", file); // a change with nothing after it
      await sleep(100);
      expect(seen).toHaveLength(3);
    } finally {
      stop();
    }
  });

  it("does nothing for a file that is gone, or once stopped", async () => {
    const file = path.join(root, "b.tsx");
    writeAtomic(file, "export const b = 1;\n");
    const watcher = new EventEmitter();
    let count = 0;
    watcher.on("change", () => count++);
    const stop = watchTrailingChanges(watcher, 20);
    watcher.emit("change", file);
    rmSync(file);
    await sleep(100);
    expect(count).toBe(1);

    writeAtomic(file, "export const b = 2;\n");
    watcher.emit("change", file);
    stop();
    writeAtomic(file, "export const b = 3;\n");
    await sleep(100);
    expect(count).toBe(2);
    expect(watcher.listenerCount("change")).toBe(1);
  });
});

describe("the dev server with the plugin", () => {
  it("hot-reloads the second of two writes 5 ms apart (Vite's watcher alone drops its change)", async () => {
    const file = path.join(root, "src", "Table.tsx");
    rmSync(path.join(root, "src"), { recursive: true, force: true });
    writeFileSync(path.join(root, "index.html"), "<!doctype html><html><body></body></html>");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "export const v = 0;\n");
    const server: ViteDevServer = await createServer({
      root,
      configFile: false,
      logLevel: "silent",
      plugins: [inspa()],
      server: { middlewareMode: true, hmr: false },
    });
    try {
      const changes: number[] = [];
      server.watcher.on("change", (f: string) => {
        if (path.resolve(f) === file) changes.push(Date.now());
      });
      // Wait until the watcher sees the file.
      await expect
        .poll(
          () => {
            writeAtomic(file, "export const v = 1;\n");
            return changes.length;
          },
          { timeout: 10_000, intervals: [200] },
        )
        .toBeGreaterThan(0);
      await sleep(300);
      changes.length = 0;

      writeAtomic(file, "export const v = 2;\n");
      await sleep(5);
      writeAtomic(file, "export const v = 3;\n");
      const second = Date.now();
      // A change event after the second write: Vite reads the file then, so the page gets `v = 3`.
      await expect.poll(() => changes.filter((t) => t >= second).length, { timeout: 2_000 }).toBeGreaterThan(0);
      await sleep(TRAILING_CHECK_MS * 3);
      expect(changes.length).toBeLessThanOrEqual(3);
    } finally {
      await server.close();
    }
  });
});
