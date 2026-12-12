/** The dev server routes of the launcher (#1480), against a real `npm run dev` of a tiny fixture project. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startLauncherServer, type LauncherServer } from "../server.js";
import type { ProjectSession, ProjectSessions } from "../session.js";
import { launcherDevCommand, MAX_LINE_CHARS, MAX_LOG_LINES, type DevServerView } from "./devserver.js";
import { fakeSecret } from "../../../test-secrets.js";

const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "inspa-launcher-devserver-")));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));
const SECRET = fakeSecret("stripe-live", "unit_do_not_show");

/** A project whose `dev` script is `node dev.mjs`: it gets `--port <n>` like a real one. */
function project(name: string, devScript: string): string {
  const dir = path.join(tmp, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "vite.config.js"), "export default {};\n");
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name, private: true, type: "module", scripts: { dev: "node dev.mjs" } }));
  writeFileSync(path.join(dir, "dev.mjs"), devScript);
  return dir;
}

const SERVES = `
import { createServer } from "node:http";
const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
console.log("listening, API_TOKEN=${SECRET}");
console.log("x".repeat(${MAX_LINE_CHARS + 500}));
createServer((req, res) => {
  if (req.url === "/exit") { console.log("told to exit"); process.exit(1); }
  if (req.url === "/flood") { for (let i = 0; i < ${MAX_LOG_LINES + 200}; i++) console.log("line " + i); }
  res.end("ok");
}).listen(port, "localhost");
`;

function fakeSessions(): ProjectSessions & { opened: Array<[string, string | undefined]> } {
  const live: ProjectSession[] = [];
  const fake = {
    opened: [] as Array<[string, string | undefined]>,
    async open(folder: string, url?: string) {
      fake.opened.push([folder, url]);
      const s = { root: folder, editorUrl: "http://127.0.0.1:4599/", pid: 4242 };
      live.push(s);
      return s;
    },
    list: () => live,
    stop: async () => false,
    closeAll: async () => undefined,
  };
  return fake;
}

const servers: LauncherServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

async function start(sessions = fakeSessions()) {
  const s = await startLauncherServer({ port: 0, sessions });
  servers.push(s);
  const get = async <T>(route: string): Promise<T> => (await fetch(new URL(route, s.url))).json() as Promise<T>;
  const post = (route: string, body: unknown) =>
    fetch(new URL(route, s.url), { method: "POST", headers: { "content-type": "application/json", "x-inspa-token": s.token }, body: JSON.stringify(body) });
  const view = (dir: string) => get<DevServerView>(`/api/launcher/devserver?path=${encodeURIComponent(dir)}`);
  const until = async (dir: string, state: DevServerView["state"]) => {
    for (let i = 0; i < 400; i++) {
      const v = await view(dir);
      if (v.state === state) return v;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`never ${state}: ${JSON.stringify(await view(dir))}`);
  };
  return { s, sessions, get, post, view, until };
}

const up = (url: string) =>
  fetch(url, { signal: AbortSignal.timeout(2000) }).then(
    () => true,
    () => false,
  );

describe("launcherDevCommand (#1388): the dev script the CLI would run", () => {
  const app = (name: string, pkg: object) => {
    const dir = path.join(tmp, "cmd-" + name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "package.json"), JSON.stringify(pkg));
    return dir;
  };

  it("runs a Create React App's start script, its port from PORT", () => {
    const dir = app("cra", { dependencies: { "react-scripts": "5.0.1" }, scripts: { start: "react-scripts start", build: "react-scripts build" } });
    expect(launcherDevCommand(dir, "npm")).toEqual(["npm", "run", "start", "--"]);
    expect(launcherDevCommand(dir, "pnpm")).toEqual(["pnpm", "run", "start"]);
  });

  it("runs webpack's and a config-less Vite app's dev script with --port", () => {
    const webpack = app("webpack", { devDependencies: { webpack: "^5.0.0" }, scripts: { start: "webpack serve" } });
    const vite = app("vite", { devDependencies: { vite: "^6.0.0" }, scripts: { dev: "vite" } });
    expect(launcherDevCommand(webpack, "npm")).toEqual(["npm", "run", "start", "--", "--port", "{port}"]);
    expect(launcherDevCommand(vite, "yarn")).toEqual(["yarn", "run", "dev", "--port", "{port}"]);
  });

  it("refuses a project with no dev script, and one with no package.json", () => {
    expect(() => launcherDevCommand(app("none", { scripts: { build: "vite build" } }), "npm")).toThrow('no "dev" script');
    const empty = path.join(tmp, "cmd-empty");
    mkdirSync(empty, { recursive: true });
    expect(() => launcherDevCommand(empty, "npm")).toThrow("has no package.json Inspa can read");
  });
});

describe("launcher dev server routes (#1480)", () => {
  it("starts, restarts on the same URL, reports a crash without quoting output, and stops", async () => {
    const dir = project("serves", SERVES);
    const { post, view, until, get } = await start();
    expect(await view(dir)).toMatchObject({ path: dir, state: "stopped", url: null, reason: null, editorUrl: null });
    expect((await get<{ servers: DevServerView[] }>("/api/launcher/devserver")).servers).toEqual([]);

    expect(((await (await post("/api/launcher/devserver/start", { path: dir })).json()) as DevServerView).state).toBe("starting");
    const running = await until(dir, "running");
    expect(running.url).toMatch(/^http:\/\/localhost:\d+\/$/);
    expect(await up(running.url!)).toBe(true);
    expect((await get<{ servers: DevServerView[] }>("/api/launcher/devserver")).servers.map((v) => v.path)).toContain(dir);

    // It exits by itself: a sentence, and nothing it printed.
    await fetch(new URL("/exit", running.url!)).catch(() => undefined);
    const crashed = await until(dir, "crashed");
    expect(crashed.reason).toBeTruthy();
    expect(JSON.stringify(crashed)).not.toContain(SECRET);
    expect(JSON.stringify(crashed)).not.toContain("told to exit");
    expect(crashed.url).toBe(running.url);

    await post("/api/launcher/devserver/restart", { path: dir });
    const again = await until(dir, "running");
    expect(again.url).toBe(running.url);
    expect(await up(again.url!)).toBe(true);

    expect(((await (await post("/api/launcher/devserver/stop", { path: dir })).json()) as DevServerView).state).toBe("stopped");
    expect(await up(running.url!)).toBe(false);
  }, 60_000);

  it("serves the output only from the logs route, from a cursor, and caps what is kept", async () => {
    const dir = project("logs", SERVES);
    const { post, until, get } = await start();
    const logs = (after?: number) =>
      get<{ lines: string[]; next: number }>(`/api/launcher/devserver/logs?path=${encodeURIComponent(dir)}${after === undefined ? "" : `&after=${after}`}`);
    expect(await logs()).toEqual({ lines: [], next: 0 });
    await post("/api/launcher/devserver/start", { path: dir });
    const { url } = await until(dir, "running");
    const first = await logs();
    // Details shows the output, without the secrets in it (diagnose/redact.ts, #1575).
    expect(first.lines.join("\n")).toContain("listening, API_TOKEN=***");
    expect(first.lines.join("\n")).not.toContain(SECRET);
    expect(Math.max(...first.lines.map((l) => l.length))).toBeLessThanOrEqual(MAX_LINE_CHARS + 1);
    expect((await logs(first.next)).lines).toEqual([]);

    await fetch(new URL("/flood", url!));
    let all = await logs();
    for (let i = 0; i < 100 && !all.lines.includes(`line ${MAX_LOG_LINES + 199}`); i++) {
      await new Promise((r) => setTimeout(r, 50));
      all = await logs();
    }
    expect(all.lines).toHaveLength(MAX_LOG_LINES);
    expect(all.lines.at(-1)).toBe(`line ${MAX_LOG_LINES + 199}`);
    expect(all.next).toBeGreaterThan(MAX_LOG_LINES);
    expect((await logs(all.next - 2)).lines).toEqual([`line ${MAX_LOG_LINES + 198}`, `line ${MAX_LOG_LINES + 199}`]);
  }, 60_000);

  it("opens the project's session attached to the managed URL, and closing the launcher stops the app", async () => {
    const dir = project("session", SERVES);
    const { s, sessions, post, view } = await start();
    const res = await post("/api/launcher/devserver/session", { path: dir });
    const body = (await res.json()) as { editorUrl: string; server: DevServerView };
    expect(res.status).toBe(200);
    expect(body.editorUrl).toBe("http://127.0.0.1:4599/");
    expect(body.server.state).toBe("running");
    expect(sessions.opened).toEqual([[dir, body.server.url]]);
    expect((await view(dir)).editorUrl).toBe("http://127.0.0.1:4599/");
    await s.close();
    expect(await up(body.server.url!)).toBe(false);
  }, 60_000);

  it("says why in plain words: a crashing dev script, no dev script, not a project", async () => {
    const dir = project(
      "crashes",
      `console.log("API_TOKEN=${SECRET}");\nconsole.error("Error: Missing environment variable: STRIPE_SECRET_KEY");\nprocess.exit(1);\n`,
    );
    const { sessions, post, until } = await start();
    await post("/api/launcher/devserver/start", { path: dir });
    const crashed = await until(dir, "crashed");
    // The file the env step writes (#1478), not another name for it.
    expect(crashed.reason).toContain(".env.local");
    expect(crashed.fix).toContain(".env.local");
    expect(crashed.fix).toContain("STRIPE_SECRET_KEY");
    expect(JSON.stringify(crashed)).not.toContain(SECRET);
    expect(JSON.stringify(crashed)).not.toContain("`");
    // No session is opened on an app that is not running.
    const refused = await post("/api/launcher/devserver/session", { path: dir });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toBe(crashed.reason);
    expect(sessions.opened).toEqual([]);

    const noScript = project("no-script", "");
    writeFileSync(path.join(noScript, "package.json"), JSON.stringify({ name: "no-script", scripts: { build: "vite build" } }));
    const res = await post("/api/launcher/devserver/start", { path: noScript });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toContain('no "dev" script');

    const notes = path.join(tmp, "notes");
    mkdirSync(notes, { recursive: true });
    expect((await post("/api/launcher/devserver/start", { path: notes })).status).toBe(422);
    expect((await post("/api/launcher/devserver/start", { path: "relative/path" })).status).toBe(400);
    expect((await post("/api/launcher/devserver/start", {})).status).toBe(400);
  }, 60_000);
});
