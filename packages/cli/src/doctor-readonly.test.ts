/**
 * `inspa doctor` for real (#1444): it writes nothing (not even `.git/index`), and stays within its time
 * budget with every command it runs hanging, leaving no process behind. Real git, real spawn, real ports.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative } from "node:path";
import { nodeDoctorDeps } from "@inspa/core";
import { afterEach, describe, expect, it } from "vitest";
import { boundedRunner, TIMED_OUT } from "./doctor-exec.js";
import { doctor, DOCTOR_BUDGET_MS, type DoctorReport } from "./doctor.js";

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const temp = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};

function write(root: string, files: Record<string, string>) {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
}

/** Every file and folder under `root` (`.git` included) with its size, time and, for `.git/index`, its bytes. */
function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      const st = statSync(p);
      const rel = relative(root, p);
      out[rel] = `${st.isDirectory() ? "d" : st.size}:${st.mtimeMs}`;
      if (rel === join(".git", "index")) out[`${rel}#bytes`] = readFileSync(p).toString("base64");
      if (st.isDirectory()) walk(p);
    }
  };
  walk(root);
  return out;
}

/** Shell scripts on PATH that stand in for gh and the Cursor CLI (and git, when given). */
function shims(scripts: Record<string, string>): string {
  const dir = temp("inspa-doctor-shim-");
  for (const [name, body] of Object.entries(scripts)) {
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  }
  return dir;
}

async function runDoctor(cwd: string, shimDir: string, extra: { app?: string; json?: boolean } = {}) {
  const base = nodeDoctorDeps();
  const env = { ...base.env, PATH: `${shimDir}${delimiter}${base.env.PATH ?? ""}`, INSPA_AGENT: "fake" };
  let out = "";
  const started = Date.now();
  const code = await doctor(
    { out: (t) => (out += t), err: () => {} },
    { cwd, deps: { ...base, env }, runner: boundedRunner({ env, start: started }), ...extra },
  );
  return { code, out, ms: Date.now() - started };
}

// The setup's own commit must not start git's background maintenance, which writes into .git/objects later.
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=Doc", "-c", "user.email=doc@example.com", "-c", "maintenance.auto=false", "-c", "gc.auto=0", ...args], { cwd, stdio: "ignore", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
const app = (name: string) => JSON.stringify({ name, scripts: { dev: "vite --port 5999" }, dependencies: { react: "^19.1.0" }, devDependencies: { vite: "^8" } });
const quiet = { gh: "exit 1", "cursor-agent": "exit 127" };

describe.skipIf(process.platform === "win32")("inspa doctor writes nothing (#1444)", () => {
  it("leaves .git/index and every file as they were: plain, --json and --app", async () => {
    const repo = temp("inspa-doctor-ro-");
    write(repo, {
      "package.json": JSON.stringify({ name: "root", private: true, workspaces: ["apps/*"] }),
      "package-lock.json": "{}",
      "apps/web/package.json": app("web"),
      "apps/web/vite.config.ts": "export default {}",
      "apps/web/src/App.tsx": "export const A = 1;\n",
      "apps/admin/package.json": app("admin"),
      "apps/admin/vite.config.ts": "export default {}",
    });
    git(repo, "init", "-q");
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "first");
    // A tracked file touched after the commit: a plain `git status` would refresh .git/index now.
    const later = new Date(Date.now() + 5000);
    utimesSync(join(repo, "apps/web/src/App.tsx"), later, later);
    const shimDir = shims(quiet);

    const before = snapshot(repo);
    const plain = await runDoctor(repo, shimDir);
    expect(plain.out).toContain("Monorepo with 2 apps");
    expect(snapshot(repo)).toEqual(before);
    const json = await runDoctor(join(repo, "apps", "web"), shimDir, { json: true });
    expect((JSON.parse(json.out) as DoctorReport).checks.map((c) => c.id)).toContain("git");
    expect(snapshot(repo)).toEqual(before);
    const picked = await runDoctor(repo, shimDir, { app: "admin" });
    expect(picked.out).toContain("would open admin (apps/admin), named by --app");
    expect(snapshot(repo)).toEqual(before);

    // The same git, without doctor's flags, does write: the test would catch it.
    spawnSync("git", ["status", "--porcelain"], { cwd: repo });
    expect(snapshot(repo)[join(".git", "index") + "#bytes"]).not.toBe(before[join(".git", "index") + "#bytes"]);
  }, 20_000);
});

describe.skipIf(process.platform === "win32")("inspa doctor with every command hanging (#1444)", () => {
  const marker = String(30_000 + Math.floor(Math.random() * 9000));
  // Ignores SIGTERM, and so does the child it starts: only the process group's SIGKILL stops them.
  const hang = `trap '' TERM\nsleep ${marker} & wait`;
  const strays = () => spawnSync("pgrep", ["-f", `sleep ${marker}`], { encoding: "utf8" }).stdout.trim();

  it(`finishes within ${DOCTOR_BUDGET_MS} ms, says which did not answer, and leaves no process behind`, async () => {
    // Something answers on the dev port, so the port check asks lsof who it is: lsof hangs too.
    const server = createServer((_, res) => res.end("<!doctype html><title>other</title>"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    const dir = temp("inspa-doctor-hang-");
    write(dir, { "package.json": JSON.stringify({ name: "shop", scripts: { dev: `vite --port ${port}` }, dependencies: { react: "^19.1.0" }, devDependencies: { vite: "^8" } }), "vite.config.ts": "export default {}", "package-lock.json": "{}" });
    const shimDir = shims({ gh: hang, "cursor-agent": hang, agent: hang, git: hang, lsof: hang, ss: hang });
    let r: Awaited<ReturnType<typeof runDoctor>>;
    try {
      r = await runDoctor(dir, shimDir, { json: true });
      // Right as doctor returns: nothing it started is still alive.
      expect(strays()).toBe("");
    } finally {
      server.close();
    }
    const report = JSON.parse(r.out) as DoctorReport;
    expect(r.ms).toBeLessThan(DOCTOR_BUDGET_MS);
    const said = (id: string) => report.checks.find((c) => c.id === id);
    expect(said("gh")).toMatchObject({ status: "warning", message: expect.stringContaining("did not answer in 1.5 s") });
    expect(said("agents")?.message).toContain("Cursor CLI did not answer");
    expect(said("git")).toMatchObject({ status: "warning", message: expect.stringContaining("did not answer") });
    expect(said("dev-port")?.status).toBe("warning");
    expect(strays()).toBe("");
  }, 20_000);

  it("the runner kills the whole process group when its caller gives up, and reap() leaves nothing", async () => {
    const shimDir = shims({ slow: hang });
    const runner = boundedRunner({ env: process.env, timeoutMs: 4000, budgetMs: 5000 });
    // The caller's own, shorter deadline wins.
    const started = Date.now();
    expect(await runner.run(join(shimDir, "slow"), [], undefined, { timeoutMs: 200 })).toBe(TIMED_OUT);
    expect(Date.now() - started).toBeLessThan(2000); // the runner alone would wait 4 s
    expect(runner.timedOut()).toContain("slow");
    // Still running ones (nobody gave up on them yet) are stopped by reap().
    void runner.run(join(shimDir, "slow"), []);
    void runner.run(join(shimDir, "slow"), []);
    for (let i = 0; i < 40 && strays() === ""; i++) await new Promise((resolve) => setTimeout(resolve, 50));
    expect(strays()).not.toBe("");
    await runner.reap();
    expect(strays()).toBe("");
    expect(await runner.run("inspa-no-such-command", [])).toBeNull();
  });

  it("an error inside doctor still reaps every command it started", async () => {
    const shimDir = shims({ gh: hang, "cursor-agent": hang });
    const base = nodeDoctorDeps();
    const env = { ...base.env, PATH: `${shimDir}${delimiter}${base.env.PATH ?? ""}`, INSPA_AGENT: "fake" };
    const dir = temp("inspa-doctor-err-");
    const failing = { gitPreflight: async () => { throw new Error("boom"); } } as never;
    await expect(doctor({ out: () => {}, err: () => {} }, { cwd: dir, deps: { ...base, env }, runner: boundedRunner({ env }), project: failing })).rejects.toThrow("boom");
    expect(strays()).toBe("");
  });
});
