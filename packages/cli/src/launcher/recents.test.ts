/** Recent projects (#1483): the store (recents.ts) and its routes (routes/recents.ts). */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { listRecents, MAX_RECENTS, readRecents, recentsPath, recordRecent, removeRecent, repoOf } from "./recents.js";
import { RECENTS_FILE_KEY, routes } from "./routes/recents.js";
import { discoverRoutes, startLauncherServer, type LauncherServer } from "./server.js";
import { OpenError } from "./session.js";
import { fakeCredentialUrl, fakeSecret } from "../../test-secrets.js";

const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "inspa-recents-")));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));
let n = 0;

/** A folder Inspa can open: it has a vite.config. */
function project(name: string, files: Record<string, string> = {}): string {
  const dir = path.join(tmp, `${++n}`, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "vite.config.ts"), "export default {};\n");
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}
const store = () => path.join(tmp, `${++n}`, "config", "recents.json");
const at = (minute: number) => new Date(Date.UTC(2026, 10, 14, 12, minute));

describe("recents store", () => {
  it("lives in the config dir next to the launcher's other files", () => {
    expect(recentsPath({ INSPA_CONFIG_DIR: "/cfg" })).toBe(path.join("/cfg", "recents.json"));
  });

  it("records path, name, repo, lastOpened and framework, newest first, and nothing else", () => {
    const file = store();
    const PAT = fakeSecret("github-pat", "secret");
    const shop = project("shop", {
      ".git/config": `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${fakeCredentialUrl("https", "dana", PAT, "github.com/acme/shop.git")}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`,
      ".env": "API_KEY=sk-live-123\n",
    });
    const blog = project("blog", { "next.config.mjs": "export default {};\n" });
    rmSync(path.join(blog, "vite.config.ts"));
    recordRecent(file, shop, { now: at(1) });
    recordRecent(file, blog, { now: at(2) });

    expect(readRecents(file)).toEqual([
      { path: blog, name: "blog", lastOpened: at(2).toISOString(), framework: "next" },
      { path: shop, name: "shop", repo: "acme/shop", lastOpened: at(1).toISOString(), framework: "vite" },
    ]);
    const raw = readFileSync(file, "utf8");
    expect(raw).not.toMatch(new RegExp(`${PAT}|sk-live|API_KEY|dana`));
    for (const entry of (JSON.parse(raw) as { projects: object[] }).projects) {
      expect(Object.keys(entry).filter((k) => !["path", "name", "repo", "lastOpened", "framework"].includes(k))).toEqual([]);
    }
  });

  it.skipIf(process.platform === "win32")("writes the file for the user only, with no temp file left behind", () => {
    const file = store();
    recordRecent(file, project("shop"));
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
    expect(readdirSync(path.dirname(file))).toEqual(["recents.json"]);
  });

  it("opening a project again moves it to the top instead of listing it twice, whatever the spelling", () => {
    const file = store();
    const shop = project("shop");
    const blog = project("blog");
    recordRecent(file, shop, { now: at(1) });
    recordRecent(file, blog, { now: at(2) });
    recordRecent(file, `${shop}${path.sep}`, { now: at(3) });
    expect(readRecents(file).map((e) => e.path)).toEqual([shop, blog]);
    if (process.platform !== "win32") {
      const link = path.join(tmp, `link-${++n}`);
      symlinkSync(blog, link);
      recordRecent(file, link, { now: at(4) });
      expect(readRecents(file).map((e) => e.path)).toEqual([blog, shop]);
    }
  });

  it(`keeps at most ${MAX_RECENTS}, dropping the oldest`, () => {
    const file = store();
    const all = Array.from({ length: MAX_RECENTS + 3 }, (_, i) => project(`app-${i}`));
    all.forEach((dir, i) => recordRecent(file, dir, { now: at(i) }));
    const kept = readRecents(file).map((e) => e.path);
    expect(kept).toHaveLength(MAX_RECENTS);
    expect(kept[0]).toBe(all.at(-1));
    expect(kept).not.toContain(all[0]);
  });

  it("refuses a folder that is not a project, in the words opening it would use", () => {
    const file = store();
    const notes = path.join(tmp, `notes-${++n}`);
    mkdirSync(notes);
    expect(() => recordRecent(file, notes)).toThrow(OpenError);
    expect(() => recordRecent(file, notes)).toThrow(/doesn't look like an app/);
    expect(existsSync(file)).toBe(false);
  });

  it("a project whose folder is gone is listed as missing and stays until it is removed", () => {
    const file = store();
    const shop = project("shop");
    const blog = project("blog");
    recordRecent(file, shop, { now: at(1) });
    recordRecent(file, blog, { now: at(2) });
    rmSync(shop, { recursive: true });
    expect(listRecents(file).map((e) => [e.name, e.missing])).toEqual([
      ["blog", false],
      ["shop", true],
    ]);
    expect(listRecents(file)).toHaveLength(2); // listing twice does not drop it
    expect(removeRecent(file, shop).map((e) => e.name)).toEqual(["blog"]);
    expect(readRecents(file).map((e) => e.name)).toEqual(["blog"]);
  });

  it("removing from the list never deletes the project's files", () => {
    const file = store();
    const shop = project("shop", { "src/App.tsx": "export default () => null;\n" });
    recordRecent(file, shop);
    expect(removeRecent(file, shop)).toEqual([]);
    expect(existsSync(path.join(shop, "src", "App.tsx"))).toBe(true);
    expect(existsSync(path.join(shop, "vite.config.ts"))).toBe(true);
  });

  it("locating a moved project replaces its missing entry", () => {
    const file = store();
    const old = project("shop");
    recordRecent(file, old, { now: at(1) });
    rmSync(old, { recursive: true });
    const moved = project("shop");
    recordRecent(file, moved, { replaces: old, now: at(2) });
    expect(readRecents(file).map((e) => e.path)).toEqual([moved]);
  });

  it.each([
    ["bad JSON", "{ not json"],
    ["another shape", '{"projects": "none"}'],
    ["an entry that is not one", '{"projects": [{"path": "relative/path", "name": "x", "lastOpened": "2026-11-14T00:00:00.000Z", "framework": "vite"}]}'],
  ])("a corrupt recents.json (%s) is moved aside and the list starts empty", (_, text) => {
    const file = store();
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
    expect(listRecents(file)).toEqual([]);
    expect(existsSync(file)).toBe(false);
    const aside = readdirSync(path.dirname(file)).filter((f) => f.startsWith("recents.json.corrupt-"));
    expect(aside).toHaveLength(1);
    expect(readFileSync(path.join(path.dirname(file), aside[0]!), "utf8")).toBe(text);
    // and the list works again from empty
    const shop = project("shop");
    expect(recordRecent(file, shop).map((e) => e.path)).toEqual([shop]);
  });

  it("reads owner/name from the origin remote and never the rest of its URL", () => {
    const git = (url: string) =>
      project("p", { ".git/config": `[remote "upstream"]\n\turl = https://github.com/other/thing.git\n[remote "origin"]\n\turl = ${url}\n` });
    expect(repoOf(git("git@github.com:acme/shop.git"))).toBe("acme/shop");
    expect(repoOf(git(fakeCredentialUrl("https", "x-access-token", fakeSecret("github-app", "abc"), "github.com/acme/shop")))).toBe("acme/shop");
    expect(repoOf(git("ssh://git@gitlab.example.com:2222/team/site.web.git/"))).toBe("team/site.web");
    expect(repoOf(project("no-git"))).toBeUndefined();
  });
});

describe("recents routes", () => {
  const servers: LauncherServer[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => s.close()));
  });

  /** The real server and route folder, with the store pointed at a temp file. */
  async function start(file: string): Promise<LauncherServer> {
    const pointAt = "/test/recents-file";
    const dir = path.join(tmp, `routes-${++n}`);
    mkdirSync(dir);
    writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}\n');
    writeFileSync(path.join(dir, "recents.js"), `export { routes } from ${JSON.stringify(new URL("./routes/recents.ts", import.meta.url).href)};\n`);
    writeFileSync(
      path.join(dir, "test-file.js"),
      `export const route = { method: "POST", path: ${JSON.stringify(pointAt)}, handle: ({ launcher }) => { launcher.state.set(${JSON.stringify(RECENTS_FILE_KEY)}, ${JSON.stringify(file)}); return { body: {} }; } };\n`,
    );
    const s = await startLauncherServer({ port: 0, routesDir: dir });
    servers.push(s);
    expect((await post(s, pointAt, {})).status).toBe(200);
    return s;
  }
  const post = (s: LauncherServer, route: string, body: unknown) =>
    fetch(new URL(route, s.url), { method: "POST", headers: { "content-type": "application/json", "x-inspa-token": s.token }, body: JSON.stringify(body) });
  const names = async (res: Response) =>
    ((await res.json()) as { projects: Array<{ name: string; missing: boolean }> }).projects.map((p) => `${p.name}${p.missing ? " (missing)" : ""}`);

  it("the launcher finds the routes in its folder", async () => {
    const found = (await discoverRoutes()).map((r) => `${r.method} ${r.path}`);
    for (const r of routes) expect(found).toContain(`${r.method} ${r.path}`);
  });

  it("records an open, lists newest first, marks a deleted folder missing, and removes on request", async () => {
    const file = store();
    const s = await start(file);
    const shop = project("shop");
    const blog = project("blog");
    expect(await names(await fetch(new URL("/api/launcher/recents", s.url)))).toEqual([]);
    expect((await post(s, "/api/launcher/recents", { path: shop })).status).toBe(200);
    await new Promise((ok) => setTimeout(ok, 5));
    expect(await names(await post(s, "/api/launcher/recents", { path: blog }))).toEqual(["blog", "shop"]);

    rmSync(shop, { recursive: true });
    expect(await names(await fetch(new URL("/api/launcher/recents", s.url)))).toEqual(["blog", "shop (missing)"]);
    expect(await names(await post(s, "/api/launcher/recents/remove", { path: shop }))).toEqual(["blog"]);
    expect(existsSync(blog)).toBe(true);
  });

  it("puts a removed project back where it stood", async () => {
    const s = await start(store());
    const old = project("old");
    const recent = project("recent");
    await post(s, "/api/launcher/recents", { path: old });
    await new Promise((ok) => setTimeout(ok, 5));
    await post(s, "/api/launcher/recents", { path: recent });
    const { removed } = (await (await post(s, "/api/launcher/recents/remove", { path: old })).json()) as { removed: { lastOpened: string } };
    expect(await names(await post(s, "/api/launcher/recents", { path: old, lastOpened: removed.lastOpened }))).toEqual(["recent", "old"]);
  });

  it("answers 422 with the reason for a folder that is not a project, and 400 for a malformed request", async () => {
    const s = await start(store());
    const notes = path.join(tmp, `notes-${++n}`);
    mkdirSync(notes);
    const refused = await post(s, "/api/launcher/recents", { path: notes });
    expect(refused.status).toBe(422);
    expect(((await refused.json()) as { error: string }).error).toMatch(/doesn't look like an app/);
    expect((await post(s, "/api/launcher/recents", { path: "relative" })).status).toBe(400);
    expect((await post(s, "/api/launcher/recents/remove", {})).status).toBe(400);
    expect((await post(s, "/api/launcher/recents", { path: project("ok"), replaces: 7 })).status).toBe(400);
  });
});
