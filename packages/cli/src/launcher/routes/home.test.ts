/** Home reads projects and their designs from disk; Settings and Agents write only what was chosen. */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createDesign, listDesigns } from "@inspa/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SHOT_CACHE_DIR } from "../../canvas-shot-api.js";
import { Thread } from "../../thread.js";
import { readRecents, recordRecent } from "../recents.js";
import type { LauncherCall, LauncherContext } from "../server.js";
import { setupReply } from "../setup.js";
import { moveToTrash } from "../trash.js";
import { routes } from "./home.js";
import { RECENTS_FILE_KEY } from "./recents.js";

let root = "";
let config = "";
beforeEach(() => {
  const dir = mkdtempSync(path.join(tmpdir(), "inspa-home-route-"));
  [root, config] = [path.join(dir, "shop"), path.join(dir, "config")];
  mkdirSync(path.join(root, "src"), { recursive: true });
  writeFileSync(
    path.join(root, "package.json"),
    '{"name":"shop","scripts":{"predev":"tsc","dev":"vite","start":"vite preview"},"dependencies":{"react":"19","vite":"7"}}',
  );
  writeFileSync(path.join(root, ".gitignore"), ".inspa\n");
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.test", ...args], { cwd: root, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "start");
});
afterEach(() => rmSync(path.dirname(root), { recursive: true, force: true }));

/** The top of a PNG: all that is read of one before it is sent. */
const png = (width: number, height: number) => {
  const head = Buffer.alloc(24);
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  return head;
};

const get = async (at: string) => {
  const url = new URL(at, "http://home.test");
  const route = routes.find((r) => r.method === "GET" && r.path === url.pathname)!;
  const launcher = { state: new Map([[RECENTS_FILE_KEY, path.join(config, "recents.json")]]), sessions: { list: () => [] } } as unknown as LauncherContext;
  const reply = await route.handle({ url, launcher } as unknown as LauncherCall);
  return reply!.body as Record<string, unknown>;
};

describe("Home's projects", () => {
  it("lists a project that isn't running with its designs and whole-page pictures, and a missing one", async () => {
    const file = path.join(config, "recents.json");
    const gone = path.join(path.dirname(root), "gone");
    cpSync(root, gone, { recursive: true });
    recordRecent(file, gone, { now: new Date(1) });
    rmSync(gone, { recursive: true });
    recordRecent(file, root);
    await createDesign(root, { name: "Bigger cart" });
    mkdirSync(path.join(root, SHOT_CACHE_DIR), { recursive: true });
    writeFileSync(path.join(root, SHOT_CACHE_DIR, "button.png"), png(200, 80));
    const projects = (await get("/api/launcher/home")).projects as Array<Record<string, unknown>>;
    expect(projects.map((p) => [p.name, p.missing, p.running, p.picture])).toEqual([
      ["Shop", false, false, null],
      ["Gone", true, false, null],
    ]);
    expect(projects[0]).toMatchObject({ branch: "main", designs: [{ name: "Bigger cart", changes: 0, picture: null }] });
    writeFileSync(path.join(root, SHOT_CACHE_DIR, "page.png"), png(1440, 900));
    expect(((await get("/api/launcher/home")).projects as Array<{ picture: unknown }>)[0]!.picture).toEqual(expect.any(Number));
  });

  it("refuses a relative folder and a picture that isn't there", async () => {
    await expect(get("/api/launcher/home/pages?path=shop")).rejects.toMatchObject({ status: 400 });
    await expect(get(`/api/launcher/home/picture?path=${encodeURIComponent(root)}&slug=..`)).rejects.toMatchObject({ status: 404 });
  });
});

describe("Deleting", () => {
  const post = async (at: string, body: unknown, stopped: string[] = []) => {
    const route = routes.find((r) => r.method === "POST" && r.path === `/api/launcher/home/${at}`)!;
    const launcher = {
      state: new Map([[RECENTS_FILE_KEY, path.join(config, "recents.json")]]),
      onClose: () => undefined,
      sessions: { list: () => [], stop: async (f: string) => stopped.push(f) },
    } as unknown as LauncherContext;
    return (await route.handle({ json: async () => body, launcher } as unknown as LauncherCall))!.body;
  };

  it("deletes a design of a project that isn't open, with its chats, and nothing else", async () => {
    const [one, two] = [await createDesign(root, { name: "One" }), await createDesign(root, { name: "Two" })];
    for (const s of [one, two]) new Thread(root).createChat(s.id, s.name);
    const status = () => execFileSync("git", ["status", "--porcelain", "-b"], { cwd: root, encoding: "utf8" });
    writeFileSync(path.join(root, "mine.txt"), "not saved yet");
    const before = status();
    expect(await post("design/delete", { path: root, slug: "one" })).toEqual({ ok: true });
    expect((await listDesigns(root)).map((s) => s.name)).toEqual(["Two"]);
    expect(new Thread(root).chatsOf(one.id, undefined).chats).toEqual([]);
    expect(new Thread(root).chatsOf(two.id, undefined).chats).toHaveLength(1);
    expect(status()).toBe(before);
    await expect(post("design/delete", { path: root, slug: "one" })).rejects.toMatchObject({ status: 404 });
  });

  it("moves a folder to the Trash only when Home lists it, and never the home folder", async () => {
    const home = path.join(path.dirname(root), "me");
    mkdirSync(home);
    const was = [process.env.HOME, process.env.XDG_DATA_HOME];
    process.env.HOME = home;
    delete process.env.XDG_DATA_HOME;
    try {
      await expect(post("trash", { path: root })).rejects.toMatchObject({ status: 404 });
      expect(existsSync(root)).toBe(true);
      const file = path.join(config, "recents.json");
      recordRecent(file, root);
      const stopped: string[] = [];
      expect(await post("trash", { path: root }, stopped)).toEqual({ ok: true });
      expect([stopped, existsSync(root), readRecents(file)]).toEqual([[root], false, []]);
      const trash = process.platform === "darwin" ? path.join(home, ".Trash") : path.join(home, ".local/share/Trash/files");
      expect(existsSync(path.join(trash, "shop", "package.json"))).toBe(true);
      await expect(moveToTrash(home, { home })).rejects.toMatchObject({ status: 400 });
      await expect(moveToTrash(path.dirname(home), { home })).rejects.toMatchObject({ status: 400 });
    } finally {
      process.env.HOME = was[0];
      if (was[1] !== undefined) process.env.XDG_DATA_HOME = was[1];
    }
  });
});

describe("Settings", () => {
  const send = (body: unknown) => setupReply(root, "POST", "", async () => body);
  it("keeps a script and branch the project has, and refuses others", async () => {
    expect(await send({ script: "start", branch: "main" })).toMatchObject({
      body: { project: { start: { script: "start", choices: [{ script: "dev" }, { script: "start" }] }, base: { branch: "main" } } },
    });
    expect(await send({})).toMatchObject({ body: { project: { askPackages: false } } });
    expect(await send({ askPackages: true })).toMatchObject({ body: { project: { askPackages: true } } });
    await expect(send({ script: "rm" })).rejects.toMatchObject({ status: 400 });
    await expect(send({ branch: "gone" })).rejects.toMatchObject({ status: 400 });
    await expect(setupReply(root, "POST", "/agents", async () => ({ agent: "nope" }))).rejects.toMatchObject({ status: 400 });
    await expect(setupReply(null, "POST", "", async () => ({}))).rejects.toMatchObject({ status: 400 });
  });
});
