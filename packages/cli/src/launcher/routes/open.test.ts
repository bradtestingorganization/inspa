// POST /api/launcher/open on a monorepo (#1440): one app opens, several answer the list, `app` picks one.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readRememberedApp, rememberedAppsPath } from "../../workspace/pick.js";
import { startLauncherServer, type LauncherServer } from "../server.js";

describe("launcher open in a monorepo", () => {
  let tmp: string;
  let server: LauncherServer;
  let opened: Array<[string, string | undefined]>;

  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  /** An npm workspace at `<tmp>/<name>` with these apps under apps/ and a ui library. */
  const workspace = (name: string, apps: string[]): string => {
    const root = path.join(tmp, name);
    write(path.join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
    write(path.join(root, "package.json"), JSON.stringify({ name, private: true, workspaces: ["apps/*", "packages/*"] }));
    write(path.join(root, "packages", "ui", "package.json"), JSON.stringify({ name: "@acme/ui", dependencies: { react: "^19.0.0" } }));
    for (const app of apps) {
      write(path.join(root, "apps", app, "package.json"), JSON.stringify({ name: `@acme/${app}`, scripts: { dev: "vite" }, dependencies: { react: "^19.0.0" }, devDependencies: { vite: "^6.0.0" } }));
      write(path.join(root, "apps", app, "vite.config.ts"), "export default {};\n");
    }
    return root;
  };
  const open = async (body: unknown) => {
    const res = await fetch(new URL("/api/launcher/open", server.url), { method: "POST", headers: { "content-type": "application/json", "x-inspa-token": server.token }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  beforeEach(async () => {
    tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "inspa-open-route-")));
    vi.stubEnv("INSPA_CONFIG_DIR", path.join(tmp, "config"));
    opened = [];
    server = await startLauncherServer({
      port: 0,
      sessions: {
        async open(folder, url) {
          opened.push([folder, url]);
          return { root: folder, editorUrl: "http://127.0.0.1:4500/", pid: 1 };
        },
        list: () => [],
        stop: async () => false,
        closeAll: async () => {},
      },
    });
  });
  afterEach(async () => {
    await server.close();
    vi.unstubAllEnvs();
    rmSync(tmp, { recursive: true, force: true });
  });

  it("a workspace root with several apps answers the list and opens nothing", async () => {
    const root = workspace("many", ["web", "admin"]);
    const res = await open({ path: root });
    expect(res.status).toBe(300);
    expect(res.body.error).toMatch(/has 2 apps\. Choose one: .*@acme\/admin.*@acme\/web/);
    const choose = res.body.chooseApp as { workspace: string; apps: Array<Record<string, string>>; remembered: string | null };
    expect(choose.workspace).toBe(root);
    expect(choose.remembered).toBeNull();
    expect(choose.apps).toEqual(expect.arrayContaining([expect.objectContaining({ name: "@acme/web", path: "apps/web", dir: path.join(root, "apps", "web"), framework: "vite" }), expect.objectContaining({ name: "@acme/admin", path: "apps/admin" })]));
    expect(opened).toEqual([]);
    // The same from a package that is not an app.
    expect((await open({ path: path.join(root, "packages", "ui") })).status).toBe(300);
  });

  it("`app` opens that app's folder, by name or path, and is remembered for the next list", async () => {
    const root = workspace("pick", ["web", "admin"]);
    const res = await open({ path: root, app: "apps/admin", url: "http://localhost:5173" });
    expect([res.status, res.body]).toEqual([200, { editorUrl: "http://127.0.0.1:4500/", root: path.join(root, "apps", "admin") }]);
    expect((await open({ path: root, app: "@acme/web" })).body.root).toBe(path.join(root, "apps", "web"));
    expect(opened).toEqual([
      [path.join(root, "apps", "admin"), "http://localhost:5173"],
      [path.join(root, "apps", "web"), undefined],
    ]);
    expect(readRememberedApp(rememberedAppsPath(), root)).toBe("apps/web");
    expect(((await open({ path: root })).body.chooseApp as { remembered: string }).remembered).toBe("apps/web");
  });

  it("`app` that names no app is refused with the list; a malformed one is a 400", async () => {
    const root = workspace("bad", ["web", "admin"]);
    const res = await open({ path: root, app: "shop" });
    expect(res.status).toBe(422);
    expect(res.body.error).toMatch(/^"app" shop is not one of the apps[\s\S]*Send a name[\s\S]*@acme\/web/);
    expect((await open({ path: root, app: 7 })).status).toBe(400);
    expect(opened).toEqual([]);
  });

  it("a workspace with one app opens it; an app's own folder opens as before", async () => {
    const root = workspace("one", ["web"]);
    const app = path.join(root, "apps", "web");
    expect((await open({ path: root })).body).toEqual({ editorUrl: "http://127.0.0.1:4500/", root: app });
    expect((await open({ path: app })).body).toEqual({ editorUrl: "http://127.0.0.1:4500/" });
    const many = workspace("several", ["web", "admin"]);
    expect((await open({ path: path.join(many, "apps", "admin") })).body).toEqual({ editorUrl: "http://127.0.0.1:4500/" });
    expect(opened.map(([folder]) => folder)).toEqual([app, app, path.join(many, "apps", "admin")]);
  });
});
