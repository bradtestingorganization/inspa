/**
 * Project sessions (#1464) against a fixture script that stands in for `inspa`: it starts a
 * "dev server" grandchild, prints the editor URL the way the CLI does, and stays up.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LIFELINE_IMPORT } from "./owned.js";
import { checkProjectFolder, createProjectSessions, defaultSessionCommand, descendants, OpenError, type ProjectSessions, sessionAnswers } from "./session.js";

const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "inspa-launcher-")));
const open: ProjectSessions[] = [];
const strays: number[] = [];

afterEach(async () => {
  await Promise.all(open.splice(0).map((s) => s.closeAll()));
  for (const pid of strays.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* already gone, as it should be */
    }
  }
});
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));

/**
 * The fixture. Modes (argv[2]): `ok` exits on SIGTERM and leaves its grandchild to the launcher;
 * `stubborn` ignores SIGTERM and puts the grandchild in its own process group, as the CLI's dev server is;
 * `fail` prints a reason and exits 1; `silent` never prints a URL; `slow` prints it after 600ms.
 */
const FIXTURE = path.join(tmp, "fake-inspa.mjs");
writeFileSync(
  FIXTURE,
  `import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const mode = process.argv[2];
if (mode === "fail") { process.stderr.write("inspa: Another Inspa is already open for this project.\\n"); process.exit(1); }
const dev = spawn(process.execPath, ["-e", mode === "stubborn" ? "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)" : "setInterval(()=>{},1000)"], { stdio: "ignore", detached: mode === "stubborn" });
if (mode === "stubborn") process.on("SIGTERM", () => {});
writeFileSync("pids.json", JSON.stringify({ self: process.pid, dev: dev.pid, args: process.argv.slice(3) }));
const ready = () => process.stdout.write("Dev server running at http://localhost:5173/\\n\\nInspa is running at http://127.0.0.1:" + (40000 + (process.pid % 1000)) + "/\\nPress Ctrl+C to stop.\\n");
if (mode === "slow") setTimeout(ready, 600);
else if (mode !== "silent") ready();
setInterval(() => {}, 1000);
`,
);

function project(name: string, config = true): string {
  const dir = path.join(tmp, name);
  mkdirSync(dir, { recursive: true });
  if (config) writeFileSync(path.join(dir, "vite.config.ts"), "export default {};\n");
  return dir;
}

function sessions(mode: string, extra: { startTimeoutMs?: number; killTimeoutMs?: number } = {}): ProjectSessions {
  const s = createProjectSessions({
    command: (_root, url, ca) => ({ cmd: process.execPath, args: [FIXTURE, mode, ...(url ? ["--url", url] : []), ...(ca ? ["--ca", ca] : [])] }),
    killTimeoutMs: 3000,
    ...extra,
  });
  open.push(s);
  return s;
}

function pids(dir: string): { self: number; dev: number; args: string[] } {
  const p = JSON.parse(readFileSync(path.join(dir, "pids.json"), "utf8")) as { self: number; dev: number; args: string[] };
  strays.push(p.self, p.dev);
  return p;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function gone(pid: number, ms = 3000): Promise<boolean> {
  for (const end = Date.now() + ms; alive(pid); ) {
    if (Date.now() > end) return false;
    await new Promise((ok) => setTimeout(ok, 20));
  }
  return true;
}

describe("checkProjectFolder", () => {
  it("answers 422 in the CLI's words, with askUrl, for a folder Inspa can't place", () => {
    const dir = project("plain", false);
    try {
      checkProjectFolder(dir);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(OpenError);
      expect((e as OpenError).status).toBe(422);
      expect((e as OpenError).message).toMatch(/doesn't look like an app Inspa can open: Inspa can't tell what kind of app is in it/);
      expect((e as OpenError & { askUrl?: boolean }).askUrl).toBe(true);
    }
  });

  it("answers 422 for a missing folder and for a file", () => {
    expect(() => checkProjectFolder(path.join(tmp, "nope"))).toThrow(/There is no folder at/);
    expect(() => checkProjectFolder(FIXTURE)).toThrow(/is a file, not a folder/);
  });

  it("accepts a folder with a next.config", () => {
    const dir = project("next-app", false);
    writeFileSync(path.join(dir, "next.config.mjs"), "export default {};\n");
    expect(checkProjectFolder(dir)).toBe(dir);
  });
});

describe("defaultSessionCommand", () => {
  it("runs this CLI's bin on a free port without opening a browser", () => {
    const { cmd, args } = defaultSessionCommand("/x", "http://localhost:5173");
    expect(cmd).toBe(process.execPath);
    // The lifeline comes first (#1466): the session stops itself when the launcher dies.
    expect(args.slice(0, 2)).toEqual(["--import", LIFELINE_IMPORT]);
    expect(args[2]).toBe(path.resolve(import.meta.dirname, "../../bin/inspa.js"));
    expect(args.slice(3)).toEqual(["canvas", "--port", "0", "--no-open", "--url", "http://localhost:5173"]);
    expect(defaultSessionCommand("/x").args).not.toContain("--url");
  });
});

describe("project sessions", () => {
  it("starts one child per project in its folder and answers the editor URL it prints", async () => {
    const s = sessions("ok");
    const a = project("a");
    const b = project("b");
    const [sa, sb] = await Promise.all([s.open(a, "http://localhost:5173"), s.open(b)]);
    expect(sa.editorUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(sa.root).toBe(a);
    expect(pids(a).self).toBe(sa.pid);
    expect(pids(a).args).toEqual(["--url", "http://localhost:5173"]);
    expect(pids(b).self).toBe(sb.pid);
    expect(sa.pid).not.toBe(sb.pid);
    expect(
      s
        .list()
        .map((x) => x.root)
        .sort(),
    ).toEqual([a, b]);
  });

  it("reuses the running session when the same folder is opened again", async () => {
    const s = sessions("ok");
    const a = project("again");
    const [one, two] = await Promise.all([s.open(a), s.open(a + path.sep)]);
    expect((await s.open(a)).pid).toBe(one.pid);
    expect(two.pid).toBe(one.pid);
    expect(s.list()).toHaveLength(1);
    pids(a);
  });

  it("closeAll stops every session and the dev server it started", async () => {
    const s = sessions("ok");
    const a = project("tree-a");
    const b = project("tree-b");
    await Promise.all([s.open(a), s.open(b)]);
    const all = [pids(a), pids(b)].flatMap((p) => [p.self, p.dev]);
    expect(descendants(process.pid)).toEqual(expect.arrayContaining(all));
    expect(all.every(alive)).toBe(true);
    await s.closeAll();
    for (const pid of all) expect(await gone(pid)).toBe(true);
    expect(s.list()).toEqual([]);
    await expect(s.open(a)).rejects.toThrow(/closing/);
  });

  it("kills a tree that ignores SIGTERM, including a dev server in its own process group", async () => {
    const s = sessions("stubborn", { killTimeoutMs: 300 });
    const a = project("stubborn");
    await s.open(a);
    const { self, dev } = pids(a);
    expect(alive(self) && alive(dev)).toBe(true);
    expect(await s.stop(a)).toBe(true);
    expect(await gone(self)).toBe(true);
    expect(await gone(dev)).toBe(true);
    expect(await s.stop(a)).toBe(false);
  });

  it("reports the project's own reason when it fails to start, and can try again", async () => {
    const s = sessions("fail");
    const a = project("locked");
    const err = await s.open(a).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OpenError);
    expect((err as OpenError).status).toBe(500);
    expect((err as OpenError).message).toBe(`Could not open ${a}: Another Inspa is already open for this project.`);
    expect(s.list()).toEqual([]);
    await expect(s.open(a)).rejects.toThrow(/already open/);
  });

  it("gives up on a project that never comes up, and stops it", async () => {
    const s = sessions("silent", { startTimeoutMs: 400 });
    const a = project("silent");
    await expect(s.open(a)).rejects.toThrow(/did not start within/);
    const { self, dev } = pids(a);
    expect(await gone(self)).toBe(true);
    expect(await gone(dev)).toBe(true);
  });

  it("forgets a session whose process died, so the next open starts a new one", async () => {
    const s = sessions("ok");
    const a = project("died");
    const first = await s.open(a);
    const { dev } = pids(a);
    process.kill(first.pid, "SIGKILL");
    expect(await gone(first.pid)).toBe(true);
    process.kill(dev, "SIGKILL");
    for (let i = 0; i < 100 && s.list().length; i++) await new Promise((ok) => setTimeout(ok, 20));
    const second = await s.open(a);
    expect(second.pid).not.toBe(first.pid);
    pids(a);
  });

  // #851: a session started for one address (or without a company CA) is not the answer to an open that names another.
  it("restarts the session when it is opened again with another url, and keeps it for no url or the same one", async () => {
    const s = sessions("ok");
    const a = project("other-url");
    const first = await s.open(a, "https://preview-1.example.test");
    const old = pids(a);
    expect((await s.open(a)).pid).toBe(first.pid);
    expect((await s.open(a, "https://preview-1.example.test/")).pid).toBe(first.pid);

    const second = await s.open(a, "https://preview-2.example.test");
    expect(second.pid).not.toBe(first.pid);
    expect(pids(a).args).toEqual(["--url", "https://preview-2.example.test"]);
    expect(await gone(old.self)).toBe(true);
    expect(await gone(old.dev)).toBe(true);
    expect(s.list().map((x) => x.pid)).toEqual([second.pid]);
  });

  it("restarts a session that does not trust the CA an open sends, and keeps it when an open drops the CA", async () => {
    const s = sessions("ok");
    const a = project("other-ca");
    const url = "https://staging.example.test";
    const ca = path.join(tmp, "company-ca.pem");
    const untrusting = await s.open(a, url);
    const trusting = await s.open(a, url, ca);
    expect(trusting.pid).not.toBe(untrusting.pid);
    expect(pids(a).args).toEqual(["--url", url, "--ca", ca]);
    expect(await gone(untrusting.pid)).toBe(true);
    expect((await s.open(a, url, ca)).pid).toBe(trusting.pid);
    expect((await s.open(a, url)).pid).toBe(trusting.pid);
    expect((await s.open(a)).pid).toBe(trusting.pid);
    expect(s.list()).toHaveLength(1);
  });

  it("tells a caller still waiting on a start that was replaced, and starts only one child for racing opens", async () => {
    const s = sessions("slow");
    const a = project("racing");
    const first = s.open(a, "https://preview-1.example.test");
    const [err, second, third] = await Promise.all([
      first.catch((e: unknown) => e),
      s.open(a, "https://preview-2.example.test"),
      s.open(a, "https://preview-2.example.test"),
    ]);
    expect(err).toBeInstanceOf(OpenError);
    expect((err as OpenError).status).toBe(409);
    expect((err as OpenError).message).toBe(`${a} was opened again with https://preview-2.example.test, so Inspa restarted its session.`);
    expect(third.pid).toBe(second.pid);
    expect(pids(a).args).toEqual(["--url", "https://preview-2.example.test"]);
    expect(s.list().map((x) => x.pid)).toEqual([second.pid]);
  });

  it("stops a session that is being restarted only after the restart, so it stays stopped", async () => {
    const s = sessions("ok");
    const a = project("restart-stop");
    await s.open(a, "https://preview-1.example.test");
    const reopening = s.open(a, "https://preview-2.example.test").catch((e: unknown) => e);
    expect(await s.stop(a)).toBe(true);
    const { self, dev } = pids(a);
    await reopening;
    expect(await gone(self)).toBe(true);
    expect(await gone(dev)).toBe(true);
    expect(s.list()).toEqual([]);
  });
});

describe("sessionAnswers", () => {
  it("answers an open with no url whatever runs, and one with a url only for that url and a CA it trusts", () => {
    expect(sessionAnswers({}, undefined)).toBe(true);
    expect(sessionAnswers({ url: "https://a.test" }, undefined)).toBe(true);
    expect(sessionAnswers({}, "http://localhost:5173")).toBe(false);
    expect(sessionAnswers({ url: "https://a.test" }, "https://a.test/")).toBe(true);
    expect(sessionAnswers({ url: "https://a.test" }, "https://b.test")).toBe(false);
    expect(sessionAnswers({ url: "https://a.test" }, "https://a.test", "/ca.pem")).toBe(false);
    expect(sessionAnswers({ url: "https://a.test", ca: "/ca.pem" }, "https://a.test", "/ca.pem")).toBe(true);
    expect(sessionAnswers({ url: "https://a.test", ca: "/ca.pem" }, "https://a.test", "/other.pem")).toBe(false);
    expect(sessionAnswers({ url: "https://a.test", ca: "/ca.pem" }, "https://a.test")).toBe(true);
  });
});
