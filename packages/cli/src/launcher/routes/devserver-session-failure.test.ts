/**
 * A failed editor start leaves no dev server behind (#1608), against a real `npm run dev` of a tiny fixture:
 * `/api/launcher/devserver/session` stops and forgets the app it started when the session cannot be opened, and
 * says so; an app that already had an editor is the person's and keeps running. Also: the session's command names
 * the app when the folder is a workspace root that is an app itself, so the child never has to ask.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startLauncherServer, type LauncherServer } from "../server.js";
import { chosenAppArgs, defaultSessionCommand, OpenError, type ProjectSession, type ProjectSessions } from "../session.js";
import type { DevServerView } from "./devserver.js";

const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "inspa-launcher-session-failure-")));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));

const SERVES = `
import { createServer } from "node:http";
const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
import { writeFileSync } from "node:fs";
createServer((req, res) => res.end("ok")).listen(port, "localhost", () => writeFileSync("port.txt", String(port)));
`;

const write = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};

function project(name: string): string {
  const dir = path.join(tmp, name);
  write(path.join(dir, "vite.config.js"), "export default {};\n");
  write(path.join(dir, "package.json"), JSON.stringify({ name, private: true, type: "module", scripts: { dev: "node dev.mjs" } }));
  write(path.join(dir, "dev.mjs"), SERVES);
  return dir;
}

/** Sessions that fail to open while `failing` is set. */
function sessions() {
  const live: ProjectSession[] = [];
  const fake = {
    failing: true,
    async open(folder: string) {
      if (fake.failing) throw new OpenError(500, `Could not open ${folder}: it exited with code 1`);
      const s = { root: folder, editorUrl: "http://127.0.0.1:4599/", pid: 4242 };
      if (!live.some((l) => l.root === folder)) live.push(s);
      return s;
    },
    list: () => live,
    drop: () => void live.splice(0),
    stop: async () => false,
    closeAll: async () => undefined,
  };
  return fake satisfies ProjectSessions;
}

const up = async (url: string): Promise<boolean> => {
  try {
    await fetch(url, { signal: AbortSignal.timeout(2000) });
    return true;
  } catch {
    return false;
  }
};

const servers: LauncherServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

async function start(fake = sessions()) {
  const s = await startLauncherServer({ port: 0, sessions: fake });
  servers.push(s);
  const post = (route: string, body: unknown) =>
    fetch(new URL(route, s.url), { method: "POST", headers: { "content-type": "application/json", "x-inspa-token": s.token }, body: JSON.stringify(body) });
  const listed = async () => ((await (await fetch(new URL("/api/launcher/devserver", s.url))).json()) as { servers: DevServerView[] }).servers;
  return { fake, post, listed };
}

describe("a failed editor start (#1608)", () => {
  it("stops and forgets the app that was started for it, and says so", async () => {
    const dir = project("fails");
    const { post, listed } = await start();
    const res = await post("/api/launcher/devserver/session", { path: dir });
    expect(res.status).toBe(500);
    const { error } = (await res.json()) as { error: string };
    expect(error).toContain(`Could not open ${dir}: it exited with code 1`);
    expect(error).toContain("Inspa stopped the app it had started for this project.");
    expect(await listed()).toEqual([]);
    // It did run (it wrote the port it listened on), and nothing answers there now.
    const port = Number(readFileSync(path.join(dir, "port.txt"), "utf8"));
    expect(port).toBeGreaterThan(0);
    expect(await up(`http://localhost:${port}/`)).toBe(false);
  }, 60_000);

  it("leaves an app that already had its editor running", async () => {
    const dir = project("had-editor");
    const { fake, post, listed } = await start();
    fake.failing = false;
    const first = (await (await post("/api/launcher/devserver/session", { path: dir })).json()) as { server: DevServerView };
    // The editor went away; opening it again fails. The app is the person's by now.
    fake.drop();
    fake.failing = true;
    const res = await post("/api/launcher/devserver/session", { path: dir });
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: string }).error).not.toContain("Inspa stopped");
    expect((await listed()).map((s) => [s.path, s.state])).toEqual([[dir, "running"]]);
    expect(await up(first.server.url!)).toBe(true);
  }, 60_000);
});

describe("the session's command names the chosen app (#1608)", () => {
  const app = (dir: string, name: string) => {
    write(path.join(dir, "package.json"), JSON.stringify({ name, private: true, scripts: { dev: "vite" }, dependencies: { react: "^19.0.0" }, devDependencies: { vite: "^6.0.0" } }));
    write(path.join(dir, "vite.config.ts"), "export default {};\n");
    write(path.join(dir, "index.html"), "<!doctype html>\n");
  };

  it("passes --app for a workspace root that is an app among others, and nothing for any other folder", () => {
    const root = path.join(tmp, "root-app");
    app(root, "site");
    write(path.join(root, "package.json"), JSON.stringify({ name: "site", private: true, workspaces: ["apps/*"], scripts: { dev: "vite" }, dependencies: { react: "^19.0.0" }, devDependencies: { vite: "^6.0.0" } }));
    write(path.join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
    app(path.join(root, "apps", "admin"), "admin");
    expect(chosenAppArgs(root)).toEqual(["--app", root]);
    expect(defaultSessionCommand(root, "http://localhost:5173/").args.slice(-4)).toEqual(["--url", "http://localhost:5173/", "--app", root]);
    expect(chosenAppArgs(path.join(root, "apps", "admin"))).toEqual([]);
    expect(chosenAppArgs(project("plain"))).toEqual([]);
    expect(chosenAppArgs(path.join(tmp, "nowhere"))).toEqual([]);
    expect(defaultSessionCommand(project("plain-2")).args).not.toContain("--app");
  });
});
