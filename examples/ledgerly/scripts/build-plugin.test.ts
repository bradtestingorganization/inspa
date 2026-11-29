// @vitest-environment node
// #150: the demo's predev must find the plugin from any folder depth (e.g. a variant worktree).
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script without types
import { findPackageDir, isUpToDate, main, STAMP, withLock } from "./build-plugin.mjs";

const script = join(dirname(fileURLToPath(import.meta.url)), "build-plugin.mjs");

let tmp = "";
afterEach(() => tmp && rmSync(tmp, { recursive: true, force: true }));

/** <tmp>/ws/packages/vite-plugin linked from <tmp>/ws/node_modules/@inspa/vite-plugin. */
function workspace(): { ws: string; plugin: string } {
  tmp = mkdtempSync(join(tmpdir(), "build-plugin-"));
  const ws = join(tmp, "ws");
  const plugin = join(ws, "packages", "vite-plugin");
  mkdirSync(join(plugin, "src"), { recursive: true });
  writeFileSync(join(plugin, "package.json"), '{"name":"@inspa/vite-plugin"}');
  writeFileSync(join(plugin, "tsconfig.json"), "{}");
  writeFileSync(join(plugin, "src", "index.ts"), "export {}");
  mkdirSync(join(ws, "node_modules", "@inspa"), { recursive: true });
  symlinkSync(plugin, join(ws, "node_modules", "@inspa", "vite-plugin"), process.platform === "win32" ? "junction" : "dir");
  return { ws, plugin };
}

describe("build-plugin (demo predev)", () => {
  it("finds the workspace plugin from a deeply nested worktree, not a fixed ../../ path", () => {
    const { ws } = workspace();
    const worktree = join(ws, "examples", ".e2e-copy", ".inspa", "worktrees", "bold-a");
    mkdirSync(worktree, { recursive: true });
    expect(findPackageDir("@inspa/vite-plugin", worktree)).toBe(findPackageDir("@inspa/vite-plugin", ws));
    expect(findPackageDir("@inspa/vite-plugin", worktree)?.endsWith(join("packages", "vite-plugin"))).toBe(true);
  });

  it("returns undefined when the plugin isn't installed anywhere above", () => {
    tmp = mkdtempSync(join(tmpdir(), "build-plugin-"));
    expect(findPackageDir("@inspa/no-such-package-xyz", tmp)).toBeUndefined();
    const logs: string[] = [];
    // main() only skips when nothing is found, so a missing plugin never fails `npm run dev`.
    expect(main(tmp, (m: string) => logs.push(m))).toBe(0);
  });

  it("treats dist as up to date only when it is newer than src", () => {
    const { plugin } = workspace();
    expect(isUpToDate(plugin)).toBe(false);
    mkdirSync(join(plugin, "dist"));
    writeFileSync(join(plugin, "dist", "index.js"), "");
    const old = new Date(Date.now() - 60_000);
    utimesSync(join(plugin, "src", "index.ts"), old, old);
    utimesSync(join(plugin, "tsconfig.json"), old, old);
    expect(isUpToDate(plugin)).toBe(true);
    const later = new Date(Date.now() + 60_000);
    utimesSync(join(plugin, "src", "index.ts"), later, later);
    expect(isUpToDate(plugin)).toBe(false);
  });

  // #176: tsc leaves dist/index.js alone when it compiles to the same text, so after a checkout
  // round trip it stays older than src; each dev server start then rebuilt the plugin mid-run.
  describe("build stamp", () => {
    const old = () => new Date(Date.now() - 60_000);
    /** A built plugin whose dist/index.js is older than src, as after `git checkout` there and back. */
    function staleDist(): string {
      const { plugin } = workspace();
      mkdirSync(join(plugin, "dist"));
      writeFileSync(join(plugin, "dist", "index.js"), "");
      utimesSync(join(plugin, "dist", "index.js"), old(), old());
      utimesSync(join(plugin, "tsconfig.json"), old(), old());
      // src is newer than dist but clearly older than the build: the stamp is Date.now() in whole
      // milliseconds, and a src/index.ts written in that same millisecond has a fractional mtime past
      // it, so it read as saved during the build and the next start rebuilt (#322, merge-check #654).
      const saved = new Date(Date.now() - 30_000);
      utimesSync(join(plugin, "src", "index.ts"), saved, saved);
      return plugin;
    }

    it("builds once, then trusts the stamp although tsc left dist/index.js older than src", () => {
      const plugin = staleDist();
      const ws = join(plugin, "..", "..");
      let builds = 0;
      const build = () => (builds++, 0); // like tsc: rewrites nothing, so index.js stays old
      expect(main(ws, () => undefined, build)).toBe(0);
      expect(builds).toBe(1);
      expect(existsSync(join(plugin, STAMP))).toBe(true);
      expect(main(ws, () => undefined, build)).toBe(0);
      expect(main(ws, () => undefined, build)).toBe(0);
      expect(builds).toBe(1);
      // A real source change still rebuilds.
      const later = new Date(Date.now() + 60_000);
      utimesSync(join(plugin, "src", "index.ts"), later, later);
      expect(main(ws, () => undefined, build)).toBe(0);
      expect(builds).toBe(2);
    });

    it("leaves no stamp when the build fails, so the next start tries again", () => {
      const plugin = staleDist();
      const ws = join(plugin, "..", "..");
      let builds = 0;
      expect(main(ws, () => undefined, () => (builds++, 2))).toBe(2);
      expect(existsSync(join(plugin, STAMP))).toBe(false);
      expect(main(ws, () => undefined, () => (builds++, 0))).toBe(0);
      expect(builds).toBe(2);
    });

    it("stamps the build's start, so a source saved during the build still counts as newer", () => {
      const plugin = staleDist();
      const ws = join(plugin, "..", "..");
      let builds = 0;
      const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
      const saveDuringBuild = () => {
        builds++;
        pause(50);
        const during = new Date();
        utimesSync(join(plugin, "src", "index.ts"), during, during);
        pause(50);
        return 0;
      };
      expect(main(ws, () => undefined, saveDuringBuild)).toBe(0);
      expect(builds).toBe(1);
      expect(isUpToDate(plugin)).toBe(false);
    });
  });

  it("skips building a registry install (no src/), which ships dist", () => {
    tmp = mkdtempSync(join(tmpdir(), "build-plugin-"));
    const pkg = join(tmp, "node_modules", "@inspa", "vite-plugin");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, "package.json"), "{}");
    expect(main(tmp, () => undefined)).toBe(0);
  });
});

// #159: two dev servers starting at once (Playwright workers, variants) must not build, or read,
// the plugin's dist while another process is still writing it.
describe("build-plugin lock", () => {
  it("releases the lock after the build, even when it throws", () => {
    tmp = mkdtempSync(join(tmpdir(), "build-plugin-"));
    expect(withLock(tmp, () => 7)).toBe(7);
    expect(existsSync(join(tmp, ".build-lock"))).toBe(false);
    expect(() =>
      withLock(tmp, () => {
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(existsSync(join(tmp, ".build-lock"))).toBe(false);
  });

  it("waits for a held lock and gives up after the timeout", () => {
    tmp = mkdtempSync(join(tmpdir(), "build-plugin-"));
    mkdirSync(join(tmp, ".build-lock"));
    let ran = false;
    const t0 = Date.now();
    expect(() => withLock(tmp, () => (ran = true), { timeoutMs: 300, pollMs: 20 })).toThrow(/timed out/);
    expect(ran).toBe(false);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(250);
  });

  it("takes over a stale lock left by a crashed build", () => {
    tmp = mkdtempSync(join(tmpdir(), "build-plugin-"));
    const lock = join(tmp, ".build-lock");
    mkdirSync(lock);
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(lock, old, old);
    expect(withLock(tmp, () => "ok", { timeoutMs: 1000 })).toBe("ok");
  });

  it("serialises concurrent processes: no two critical sections overlap", async () => {
    tmp = mkdtempSync(join(tmpdir(), "build-plugin-"));
    const trace = join(tmp, "trace.log");
    const child = (id: number) => `
      import { appendFileSync } from "node:fs";
      import { withLock } from ${JSON.stringify(pathToFileURL(script).href)};
      withLock(${JSON.stringify(tmp)}, () => {
        appendFileSync(${JSON.stringify(trace)}, "start ${id}\\n");
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
        appendFileSync(${JSON.stringify(trace)}, "end ${id}\\n");
      }, { pollMs: 10 });`;
    const run = (id: number) =>
      new Promise<number | null>((resolve) => {
        const p = spawn(process.execPath, ["--input-type=module", "-e", child(id)], { stdio: "inherit" });
        p.on("exit", resolve);
      });
    expect(await Promise.all([1, 2, 3, 4].map(run))).toEqual([0, 0, 0, 0]);
    const lines = readFileSync(trace, "utf8").trim().split("\n");
    expect(lines).toHaveLength(8);
    for (let i = 0; i < lines.length; i += 2) {
      const id = lines[i]!.split(" ")[1];
      expect([lines[i], lines[i + 1]]).toEqual([`start ${id}`, `end ${id}`]);
    }
    expect(existsSync(join(tmp, ".build-lock"))).toBe(false);
  });
});
