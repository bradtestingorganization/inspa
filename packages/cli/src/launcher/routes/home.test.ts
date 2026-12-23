/** Home reads projects and their designs from disk; Settings and Agents write only what was chosen. */
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createDesign } from "@inspa/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SHOT_CACHE_DIR } from "../../canvas-shot-api.js";
import { recordRecent } from "../recents.js";
import type { LauncherCall, LauncherContext } from "../server.js";
import { setupReply } from "../setup.js";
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
      ["shop", false, false, null],
      ["gone", true, false, null],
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
