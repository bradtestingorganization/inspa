// The launcher's install routes (#1476), against fake package managers on PATH (the pattern of ../install.test.ts):
// no network, no real install. The fake reads what to do from `fake-install.json` in the folder it runs in.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as dataApi from "../../data-api.js";
import { startLauncherServer, type LauncherServer } from "../server.js";
import { checkInstall, dependenciesResolvable, type InstallView } from "./install.js";

const FAKE_PM = `#!${process.execPath}
const fs = require("node:fs");
if (process.argv.includes("--version")) { console.log("9.9.9"); process.exit(0); }
const plan = JSON.parse(fs.readFileSync("fake-install.json", "utf8"));
fs.appendFileSync("fake-pids.txt", process.pid + "\\n");
(async () => {
  for (const line of plan.lines || []) {
    console.log(line);
    if (plan.pause) await new Promise((r) => setTimeout(r, plan.pause));
  }
  if (plan.unless && process.argv.includes(plan.unless)) plan.exit = 0;
  if (plan.hang) {
    const kid = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit" });
    fs.appendFileSync("fake-pids.txt", kid.pid + "\\n");
    process.on("SIGTERM", () => {}); // a manager that ignores a polite stop
    setInterval(() => {}, 1000);
    return;
  }
  if (!plan.exit) fs.mkdirSync("node_modules", { recursive: true });
  process.exit(plan.exit || 0);
})();
`;
// What `corepack enable --install-directory <dir> <name>` leaves behind: a launcher for the manager in <dir>.
const FAKE_COREPACK = `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const dir = args[args.indexOf("--install-directory") + 1];
const target = path.join(dir, args[args.length - 1]);
fs.copyFileSync(path.join(__dirname, "npm"), target);
fs.chmodSync(target, 0o755);
`;

const OK_LINES = [
  "npm info using npm@10.9.9",
  "npm http fetch GET 200 https://registry.npmjs.org/is-odd 12ms",
  "npm http fetch GET 200 https://registry.npmjs.org/is-odd/-/is-odd-3.0.1.tgz 12ms",
  "npm http fetch GET 200 https://registry.npmjs.org/is-number/-/is-number-6.0.0.tgz 12ms",
  "added 2 packages in 1s",
];
const OFFLINE_LINES = [
  "npm info using npm@10.9.9",
  "npm error code ENOTFOUND",
  "npm error network request to https://registry.npmjs.org/is-odd failed, reason: getaddrinfo ENOTFOUND registry.npmjs.org",
];

describe.skipIf(process.platform === "win32")("launcher install routes", () => {
  let tmp: string;
  let project: string;
  let server: LauncherServer;
  const saved = { PATH: process.env.PATH, INSPA_CONFIG_DIR: process.env.INSPA_CONFIG_DIR };
  const sessions = { open: () => Promise.reject(new Error("unused")), list: () => [], stop: async () => false, closeAll: async () => {} };

  const plan = (p: { lines?: string[]; exit?: number; pause?: number; hang?: boolean; unless?: string }, dir = project) =>
    writeFileSync(path.join(dir, "fake-install.json"), JSON.stringify(p));
  const post = async <T = InstallView>(route: string, body: unknown): Promise<T> => {
    const res = await fetch(new URL(route, server.url), {
      method: "POST",
      headers: { "content-type": "application/json", "x-inspa-token": server.token },
      body: JSON.stringify(body),
    });
    return (await res.json()) as T;
  };
  const status = async (dir = project, since = 0): Promise<InstallView> =>
    (await (await fetch(new URL(`/api/launcher/install/status?path=${encodeURIComponent(dir)}&since=${since}`, server.url))).json()) as InstallView;
  const until = async (test: (v: InstallView) => boolean, dir = project): Promise<InstallView> => {
    for (let i = 0; i < 500; i++) {
      const v = await status(dir);
      if (test(v)) return v;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`the install never got there: ${JSON.stringify(await status(dir))}`);
  };
  const pids = (dir = project) =>
    existsSync(path.join(dir, "fake-pids.txt")) ? readFileSync(path.join(dir, "fake-pids.txt"), "utf8").split("\n").filter(Boolean).map(Number) : [];
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const gone = async (pid: number) => {
    for (let i = 0; i < 150 && alive(pid); i++) await new Promise((r) => setTimeout(r, 20));
    return !alive(pid);
  };

  beforeEach(async () => {
    tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "inspa-install-route-")));
    project = path.join(tmp, "project");
    mkdirSync(project);
    mkdirSync(path.join(tmp, "bin"));
    for (const [name, script] of [
      ["npm", FAKE_PM],
      ["corepack", FAKE_COREPACK],
    ] as const) {
      writeFileSync(path.join(tmp, "bin", name), script);
      chmodSync(path.join(tmp, "bin", name), 0o755);
    }
    writeFileSync(path.join(project, "package.json"), JSON.stringify({ name: "app", private: true, dependencies: { "is-odd": "^3.0.1" } }));
    // Only the fakes are on PATH: a manager that is really on this computer must not be found.
    process.env.PATH = path.join(tmp, "bin");
    process.env.INSPA_CONFIG_DIR = path.join(tmp, "config");
    server = await startLauncherServer({ port: 0, sessions });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await server.close();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(tmp, { recursive: true, force: true });
  });

  it("is found by the launcher without being registered", () => {
    const paths = server.routes.map((r) => `${r.method} ${r.path}`);
    for (const route of [
      "POST /api/launcher/install/check",
      "POST /api/launcher/install/start",
      "GET /api/launcher/install/status",
      "POST /api/launcher/install/cancel",
    ])
      expect(paths).toContain(route);
  });

  it("says whether a project needs the step", async () => {
    expect(await post("/api/launcher/install/check", { path: project })).toEqual({ needed: true, reason: "no-node-modules" });
    // Installed: node_modules is there and no lockfile is newer.
    mkdirSync(path.join(project, "node_modules"));
    expect(await post("/api/launcher/install/check", { path: project })).toMatchObject({ needed: false });
    // The lockfile changed since.
    writeFileSync(path.join(project, "package-lock.json"), "{}");
    const later = new Date(Date.now() + 60_000);
    utimesSync(path.join(project, "package-lock.json"), later, later);
    expect(await post("/api/launcher/install/check", { path: project })).toEqual({ needed: true, reason: "lockfile-newer" });
    // Not a package, or not there: nothing to install; opening it says what is wrong.
    expect(await post("/api/launcher/install/check", { path: tmp })).toMatchObject({ needed: false });
    expect(await post("/api/launcher/install/check", { path: path.join(tmp, "nowhere") })).toMatchObject({ needed: false });
    expect(await post<{ error: string }>("/api/launcher/install/check", { path: "relative/folder" })).toMatchObject({
      error: expect.stringContaining("full path"),
    });
    expect(await post<{ error: string }>("/api/launcher/install/check", {})).toMatchObject({ error: expect.stringContaining('"path"') });
  });

  it("does not ask for an install when the packages are installed in a folder above", () => {
    const repo = path.join(tmp, "repo");
    const inner = path.join(repo, "apps", "shop");
    mkdirSync(path.join(repo, "node_modules", "is-odd"), { recursive: true });
    mkdirSync(path.join(repo, "node_modules", "@acme", "ui"), { recursive: true });
    writeFileSync(path.join(repo, "node_modules", "is-odd", "package.json"), "{}");
    writeFileSync(path.join(repo, "node_modules", "@acme", "ui", "package.json"), "{}");
    mkdirSync(path.join(inner, ".git"), { recursive: true }); // its own repository: the install root is the folder itself
    writeFileSync(path.join(inner, "package.json"), JSON.stringify({ dependencies: { "is-odd": "1" }, devDependencies: { "@acme/ui": "1" } }));
    expect(dependenciesResolvable(inner)).toBe(true);
    expect(checkInstall(inner)).toEqual({ needed: false, reason: "installed-above" });
    writeFileSync(path.join(inner, "package.json"), JSON.stringify({ dependencies: { "is-odd": "1", "not-there": "1" } }));
    expect(dependenciesResolvable(inner)).toBe(false);
    expect(checkInstall(inner)).toEqual({ needed: true, reason: "no-node-modules" });
  });

  it("does not ask for the build tools of an HTML/CSS project whose pages use no packages", () => {
    const site = path.join(tmp, "site");
    mkdirSync(site);
    writeFileSync(path.join(site, "package.json"), JSON.stringify({ scripts: { start: "gulp watch" }, devDependencies: { gulp: "4.0.2" } }));
    writeFileSync(path.join(site, "index.html"), "<h1>Hi</h1>");
    expect(checkInstall(site)).toEqual({ needed: false, reason: "not-used" });
    writeFileSync(path.join(site, "index.html"), '<link href="node_modules/bootstrap/dist/css/bootstrap.css">');
    expect(checkInstall(site)).toMatchObject({ needed: true });
  });

  it("installs with progress in plain words, keeps the raw output for Details, and is not needed afterwards", async () => {
    const packages: Record<string, unknown> = { "": { name: "app" }, "node_modules/is-odd": {}, "node_modules/is-number": {} };
    writeFileSync(path.join(project, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages }));
    plan({ lines: OK_LINES, pause: 250 });
    const first = await post("/api/launcher/install/start", { path: project });
    expect(first).toMatchObject({ status: "running", manager: "npm", text: "Getting ready" });
    // A second start while it runs joins it: one manager process, not two.
    expect((await post("/api/launcher/install/start", { path: project })).status).toBe("running");
    expect(await post("/api/launcher/install/check", { path: project })).toEqual({ needed: true, reason: "installing" });
    const moving = await until((v) => v.phase === "downloading" && v.done !== undefined);
    expect(moving).toMatchObject({ status: "running", text: "Getting 2 packages", total: 2 });
    const done = await until((v) => v.status !== "running");
    expect(done).toMatchObject({ status: "done", phase: "done", text: expect.stringMatching(/^Done in \d+ s$/) });
    expect(done.failure).toBeUndefined();
    expect(done.note).toBeUndefined(); // npm was there: nothing was fetched
    expect(done.log).toEqual(expect.arrayContaining(OK_LINES));
    expect(done.log.join("\n")).toContain("# Installing with npm 9.9.9");
    // `since` sends only what is new.
    const tail = await status(project, done.logLength - 1);
    expect(tail).toMatchObject({ logStart: done.logLength - 1, logLength: done.logLength, log: [OK_LINES.at(-1)] });
    expect(pids().length).toBe(1);
    expect(await post("/api/launcher/install/check", { path: project })).toMatchObject({ needed: false });
  });

  it("a failed install says why in plain words, and Retry (a second start) can succeed", async () => {
    plan({ lines: OFFLINE_LINES, exit: 1 });
    await post("/api/launcher/install/start", { path: project });
    const failed = await until((v) => v.status !== "running");
    expect(failed).toMatchObject({
      status: "failed",
      phase: "failed",
      failure: {
        kind: "offline",
        what: expect.stringContaining("could not reach the package registry"),
        fix: expect.stringContaining("Check the internet connection"),
      },
    });
    expect(failed.log).toEqual(expect.arrayContaining(OFFLINE_LINES));
    expect(await post("/api/launcher/install/check", { path: project })).toMatchObject({ needed: true });
    plan({ lines: OK_LINES });
    expect((await post("/api/launcher/install/start", { path: project })).status).toBe("running");
    const retried = await until((v) => v.status !== "running");
    expect(retried.status).toBe("done");
    expect(retried.log.join("\n")).not.toContain("ENOTFOUND"); // the new attempt's output, not the old one's
  });

  it("Cancel stops the install and leaves no process", async () => {
    plan({ lines: OK_LINES.slice(0, 2), hang: true });
    await post("/api/launcher/install/start", { path: project });
    await until(() => pids().length === 2); // the manager and a child of its own
    const stopped = await post("/api/launcher/install/cancel", { path: project });
    expect(stopped).toMatchObject({ status: "cancelled", failure: { kind: "cancelled", what: "The install was stopped." } });
    for (const pid of pids()) expect(await gone(pid), `pid ${pid} is still running`).toBe(true);
    expect(existsSync(path.join(project, "node_modules"))).toBe(false);
    // Cancelling again, or something that never ran, is harmless.
    expect((await post("/api/launcher/install/cancel", { path: project })).status).toBe("cancelled");
    expect((await post("/api/launcher/install/cancel", { path: tmp })).status).toBe("none");
    expect((await status(tmp)).status).toBe("none");
  });

  it("closing the launcher stops an install that is still running", async () => {
    plan({ lines: OK_LINES.slice(0, 2), hang: true });
    await post("/api/launcher/install/start", { path: project });
    await until(() => pids().length === 2);
    await server.close();
    for (const pid of pids()) expect(await gone(pid), `pid ${pid} is still running`).toBe(true);
  });

  const said = async (...answers: object[]) => {
    const prompts: string[] = [];
    vi.spyOn(dataApi, "editAgentOf").mockReturnValue({
      name: "claude",
      planOpen: async (_task: unknown, prompt: string) => {
        prompts.push(prompt);
        return `Here is what I found:\n${JSON.stringify(answers.shift())}`;
      },
    } as never);
    plan({ lines: ["npm error code ERESOLVE-ISH", "npm error peer react"], exit: 1, unless: "--legacy-peer-deps" });
    await post("/api/launcher/install/start", { path: project });
    expect((await until((v) => v.status !== "running")).status).toBe("failed");
    expect(await post("/api/launcher/install/fix", { path: project })).toMatchObject({ status: "running", text: "Working out what went wrong" });
    return { prompts, end: await until((v) => v.status !== "running") };
  };
  const remembered = () => path.join(project, ".inspa", "install.json");

  it("Fix with AI installs the way the AI says, tells it what didn't help, and remembers what did", async () => {
    const { prompts, end } = await said(
      { why: "A package is stuck.", flags: ["--force"] },
      { why: "Two packages want different Reacts.", flags: ["--legacy-peer-deps", "--prefix=/"] },
    );
    expect(end).toMatchObject({ status: "done", note: "Two packages want different Reacts." });
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain("npm error peer react");
    expect(prompts[1]).toContain('Try 2 ({"version":null,"flags":["--force"]})');
    expect(JSON.parse(readFileSync(remembered(), "utf8"))).toEqual({ manager: "npm", version: null, flags: ["--legacy-peer-deps"] });
    expect(readFileSync(path.join(project, "package.json"), "utf8")).toContain("^3.0.1");
  });

  it("Fix with AI says what only the person can do, and leaves nothing behind when it can't help", async () => {
    const asked = await said({ why: "@acme/ui is private.", person: "Ask your team for a token.", flags: ["--force"] });
    expect(asked.end).toMatchObject({ status: "failed", failure: { kind: "needs-person", what: "@acme/ui is private.", fix: "Ask your team for a token." } });
    const force = { why: "Stuck.", flags: ["--force"] };
    const { end, prompts } = await said(force, force, force);
    expect(prompts).toHaveLength(3);
    expect(end).toMatchObject({ status: "failed", failure: { what: expect.stringContaining("AI tried 3 ways") } });
    expect(existsSync(remembered())).toBe(false);
  });

  it("Fix with AI says so when no AI is ready, and does nothing without a failed install", async () => {
    expect(await post("/api/launcher/install/fix", { path: project })).toMatchObject({ error: "There is no failed install to fix." });
    vi.spyOn(dataApi, "editAgentOf").mockReturnValue(null);
    plan({ lines: ["npm error odd"], exit: 1 });
    await post("/api/launcher/install/start", { path: project });
    await until((v) => v.status !== "running");
    await post("/api/launcher/install/fix", { path: project });
    expect(await until((v) => v.status !== "running")).toMatchObject({ status: "failed", failure: { kind: "no-ai" } });
  });

  it("a missing package manager is fetched into Inspa's own folder, and the note says so", async () => {
    writeFileSync(
      path.join(project, "package.json"),
      JSON.stringify({ name: "app", private: true, packageManager: "pnpm@9.15.4", dependencies: { "is-odd": "^3.0.1" } }),
    );
    plan({ lines: ["Lockfile is up to date, resolution step is skipped", "Packages: +2", "Progress: resolved 2, reused 0, downloaded 2, added 2, done"] });
    expect((await post("/api/launcher/install/start", { path: project })).manager).toBe("pnpm");
    const done = await until((v) => v.status !== "running");
    expect(done.status).toBe("done");
    const tools = path.join(tmp, "config", "tools");
    expect(done.note).toContain("pnpm is the tool this project installs its packages with");
    expect(done.note).toContain(`its own folder (${tools})`);
    expect(existsSync(path.join(tools, "bin", "pnpm"))).toBe(true);
    // How it was obtained is in the details: Corepack, into that folder. Never a global install.
    const log = done.log.join("\n");
    expect(log).toContain("# Getting pnpm");
    expect(log).toContain(`enable --install-directory ${path.join(tools, "bin")} pnpm`);
    expect(log).not.toMatch(/ -g\b|--global(?!=false)|sudo|curl/);
  });
});
