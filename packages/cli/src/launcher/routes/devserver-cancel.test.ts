/**
 * Cancelling an open that is under way (#1570): `POST /api/launcher/devserver/cancel` stops the dev server the
 * open started, with its whole process tree, and forgets it; an app whose editor is open (or being opened) is
 * left alone. Closing the launcher during a start leaves no process either. Against a real `npm run dev` of a
 * tiny fixture project whose dev script writes its process id to a file.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startLauncherServer, type LauncherServer } from "../server.js";
import type { ProjectSession, ProjectSessions } from "../session.js";
import type { DevServerView } from "./devserver.js";

const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "inspa-launcher-cancel-")));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));

function project(name: string, devScript: string): string {
  const dir = path.join(tmp, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "vite.config.js"), "export default {};\n");
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name, private: true, type: "module", scripts: { dev: "node dev.mjs" } }));
  writeFileSync(path.join(dir, "dev.mjs"), `import { writeFileSync } from "node:fs";\nwriteFileSync("dev.pid", String(process.pid));\n${devScript}`);
  return dir;
}

/** Starts and stays alive, but never listens: the start never finishes by itself. */
const NEVER_LISTENS = `setInterval(() => {}, 1000);\n`;
const SERVES = `
import { createServer } from "node:http";
const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
createServer((req, res) => res.end("ok")).listen(port, "localhost");
`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The process id the fixture's dev script wrote, once it runs. */
async function devPid(dir: string): Promise<number> {
  const file = path.join(dir, "dev.pid");
  for (let i = 0; i < 400; i++) {
    if (existsSync(file)) {
      const pid = Number(readFileSync(file, "utf8"));
      if (pid > 0) return pid;
    }
    await sleep(50);
  }
  throw new Error("the dev script never started");
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function gone(pid: number): Promise<boolean> {
  for (let i = 0; i < 100 && alive(pid); i++) await sleep(50);
  return !alive(pid);
}

const up = (url: string) =>
  fetch(url, { signal: AbortSignal.timeout(2000) }).then(
    () => true,
    () => false,
  );

function fakeSessions(openDelay?: Promise<void>): ProjectSessions {
  const live: ProjectSession[] = [];
  return {
    async open(folder: string) {
      await openDelay;
      const s = { root: folder, editorUrl: "http://127.0.0.1:4599/", pid: 4242 };
      live.push(s);
      return s;
    },
    list: () => live,
    stop: async () => false,
    closeAll: async () => undefined,
  };
}

const servers: LauncherServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

async function start(sessions = fakeSessions()) {
  const s = await startLauncherServer({ port: 0, sessions });
  servers.push(s);
  const get = async <T>(route: string): Promise<T> => (await fetch(new URL(route, s.url))).json() as Promise<T>;
  const post = async <T>(route: string, dir: string): Promise<T> =>
    (await fetch(new URL(route, s.url), { method: "POST", headers: { "content-type": "application/json", "x-inspa-token": s.token }, body: JSON.stringify({ path: dir }) })).json() as Promise<T>;
  const view = (dir: string) => get<DevServerView>(`/api/launcher/devserver?path=${encodeURIComponent(dir)}`);
  const listed = async () => (await get<{ servers: DevServerView[] }>("/api/launcher/devserver")).servers.map((v) => v.path);
  const until = async (dir: string, state: DevServerView["state"]) => {
    for (let i = 0; i < 400; i++) {
      const v = await view(dir);
      if (v.state === state) return v;
      await sleep(50);
    }
    throw new Error(`never ${state}: ${JSON.stringify(await view(dir))}`);
  };
  return { s, get, post, view, listed, until };
}

describe("cancelling an open that is under way (#1570)", () => {
  it("stops a start that never finishes, with its process tree, and forgets it", async () => {
    const dir = project("never-listens", NEVER_LISTENS);
    const { post, view, listed } = await start();
    expect((await post<DevServerView>("/api/launcher/devserver/start", dir)).state).toBe("starting");
    const pid = await devPid(dir);
    expect(alive(pid)).toBe(true);
    expect((await view(dir)).state).toBe("starting");
    expect(await listed()).toContain(dir);

    const after = await post<DevServerView>("/api/launcher/devserver/cancel", dir);
    expect(after).toMatchObject({ path: dir, state: "stopped", editorUrl: null });
    // The route answers once the tree is gone: no waiting here.
    expect(alive(pid)).toBe(false);
    expect(await listed()).not.toContain(dir);
    expect((await view(dir)).state).toBe("stopped");

    // Cancelling again, or a project that was never started, is not an error.
    expect((await post<DevServerView>("/api/launcher/devserver/cancel", dir)).state).toBe("stopped");
  }, 60_000);

  it("can be started again right after a cancel", async () => {
    const dir = project("again", NEVER_LISTENS);
    const { post, listed } = await start();
    await post("/api/launcher/devserver/start", dir);
    const first = await devPid(dir);
    rmSync(path.join(dir, "dev.pid"));
    // Not awaited: the start arrives while the cancelled one is still being stopped.
    const cancelled = post("/api/launcher/devserver/cancel", dir);
    await sleep(20);
    expect((await post<DevServerView>("/api/launcher/devserver/start", dir)).state).toBe("starting");
    await cancelled;
    const second = await devPid(dir);
    expect(second).not.toBe(first);
    expect(await gone(first)).toBe(true);
    expect(alive(second)).toBe(true);
    // Wanted again, so it is still listed, and still stopped with the launcher.
    expect(await listed()).toContain(dir);
    await post("/api/launcher/devserver/cancel", dir);
    expect(alive(second)).toBe(false);
  }, 60_000);

  it("leaves an app alone when its editor is open, or being opened", async () => {
    const dir = project("in-use", SERVES);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const { post, until, listed } = await start(fakeSessions(held));
    await post("/api/launcher/devserver/start", dir);
    const running = await until(dir, "running");
    const pid = await devPid(dir);

    // The editor is being started on the app.
    const session = post<{ editorUrl: string }>("/api/launcher/devserver/session", dir);
    await sleep(100);
    expect((await post<DevServerView>("/api/launcher/devserver/cancel", dir)).state).toBe("running");
    expect(alive(pid)).toBe(true);
    release();
    expect((await session).editorUrl).toBe("http://127.0.0.1:4599/");

    // The editor is open.
    expect(await post<DevServerView>("/api/launcher/devserver/cancel", dir)).toMatchObject({ state: "running", editorUrl: "http://127.0.0.1:4599/" });
    expect(alive(pid)).toBe(true);
    expect(await up(running.url!)).toBe(true);
    expect(await listed()).toContain(dir);
  }, 60_000);

  it("with `session`, stops the editor that was being started for the cancelled open, then the app (#1484)", async () => {
    const dir = project("abandoned", SERVES);
    // Sessions that can be stopped while they start, as the real ones can (session.ts).
    const live: ProjectSession[] = [];
    const stopped: string[] = [];
    let fail: ((e: Error) => void) | undefined;
    const sessions: ProjectSessions = {
      open: (folder) =>
        new Promise<ProjectSession>((_, no) => {
          fail = no;
          void folder;
        }),
      list: () => live,
      stop: async (folder) => {
        stopped.push(folder);
        fail?.(new Error("stopped while starting"));
        return true;
      },
      closeAll: async () => undefined,
    };
    const { s, post, until, listed } = await start(sessions);
    const send = async (body: object) => (await fetch(new URL("/api/launcher/devserver/cancel", s.url), { method: "POST", headers: { "content-type": "application/json", "x-inspa-token": s.token }, body: JSON.stringify(body) })).json() as Promise<DevServerView>;
    await post("/api/launcher/devserver/start", dir);
    const running = await until(dir, "running");
    const pid = await devPid(dir);
    const session = post<{ error?: string }>("/api/launcher/devserver/session", dir);
    await sleep(100);

    // `app: false`: the app ran before the open began. Only the editor goes.
    expect((await send({ path: dir, session: true, app: false })).state).toBe("running");
    expect(stopped).toEqual([dir]);
    expect(alive(pid)).toBe(true);
    expect((await session).error).toContain("stopped while starting");

    // The step started the app too: both go, and the launcher forgets the project.
    const again = post("/api/launcher/devserver/session", dir);
    await sleep(100);
    expect(await send({ path: dir, session: true })).toMatchObject({ state: "stopped", editorUrl: null });
    expect(stopped).toEqual([dir, dir]);
    expect(alive(pid)).toBe(false);
    expect(await up(running.url!)).toBe(false);
    expect(await listed()).not.toContain(dir);
    await again;
  }, 60_000);

  it("with `session`, never stops an editor that was open before the open began (#1484)", async () => {
    const dir = project("kept", SERVES);
    const stops: string[] = [];
    const sessions = { ...fakeSessions(), stop: async (folder: string) => (stops.push(folder), true) };
    const { s, post, until } = await start(sessions);
    await post("/api/launcher/devserver/start", dir);
    await until(dir, "running");
    const pid = await devPid(dir);
    await post("/api/launcher/devserver/session", dir); // the editor opens, and is in use
    await post("/api/launcher/devserver/session", dir); // a second open finds it
    const res = await fetch(new URL("/api/launcher/devserver/cancel", s.url), { method: "POST", headers: { "content-type": "application/json", "x-inspa-token": s.token }, body: JSON.stringify({ path: dir, session: true }) });
    expect(((await res.json()) as DevServerView).state).toBe("running");
    expect(stops).toEqual([]);
    expect(alive(pid)).toBe(true);
  }, 60_000);

  it("closing the launcher during a start leaves no process", async () => {
    const dir = project("closed", NEVER_LISTENS);
    const { s, post } = await start();
    await post("/api/launcher/devserver/start", dir);
    const pid = await devPid(dir);
    expect(alive(pid)).toBe(true);
    await s.close();
    expect(alive(pid)).toBe(false);
  }, 60_000);
});
