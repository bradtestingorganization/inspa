// The launcher's app-choice routes (#1608): they say whether opening a folder would ask which app, and which
// workspaces have a remembered app on the recent projects list. They never open anything.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startLauncherServer, type LauncherServer } from "../server.js";

describe("launcher app choice", () => {
  let tmp: string;
  let server: LauncherServer;
  let opened: string[];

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
  const call = async (method: "GET" | "POST", route: string, body?: unknown) => {
    const res = await fetch(new URL(route, server.url), {
      method,
      headers: { "content-type": "application/json", "x-inspa-token": server.token },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const ask = (folder: unknown) => call("POST", "/api/launcher/apps", { path: folder });
  const remembered = async () => (await call("GET", "/api/launcher/apps")).body.workspaces as Array<{ workspace: string; name: string; app: { name: string; path: string; dir: string } }>;

  beforeEach(async () => {
    tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "inspa-apps-route-")));
    vi.stubEnv("INSPA_CONFIG_DIR", path.join(tmp, "config"));
    opened = [];
    server = await startLauncherServer({
      port: 0,
      sessions: {
        async open(folder) {
          opened.push(folder);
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

  it("a folder with several apps answers the same list the open route's 300 carries, and opens nothing", async () => {
    const root = workspace("many", ["web", "admin"]);
    const res = await ask(root);
    expect(res.status).toBe(200);
    const choose = res.body.chooseApp as { workspace: string; apps: Array<Record<string, string>>; remembered: string | null };
    expect(choose.workspace).toBe(root);
    expect(choose.remembered).toBeNull();
    expect(choose.apps).toEqual(expect.arrayContaining([expect.objectContaining({ name: "@acme/web", path: "apps/web", dir: path.join(root, "apps", "web"), framework: "vite" }), expect.objectContaining({ name: "@acme/admin", path: "apps/admin" })]));
    const open = await call("POST", "/api/launcher/open", { path: root });
    expect(open.status).toBe(300);
    expect(open.body.chooseApp).toEqual(res.body.chooseApp);
    expect(opened).toEqual([]);
  });

  it("answers no list for one app, an app's own folder, a plain folder and a folder that is not there", async () => {
    const one = workspace("one", ["web"]);
    const many = workspace("many", ["web", "admin"]);
    for (const folder of [path.join(many, "apps", "web"), tmp, path.join(tmp, "nowhere")]) {
      expect((await ask(folder)).body).toEqual({ chooseApp: null, root: null });
    }
    // The folder opening would start in, when it is not the one that was sent: what the open route answers as `root`.
    const web = path.join(one, "apps", "web");
    expect((await ask(one)).body).toEqual({ chooseApp: null, root: web });
    write(path.join(web, "src", "main.tsx"), "export {};\n");
    expect((await ask(path.join(web, "src"))).body).toEqual({ chooseApp: null, root: web });
    expect(opened).toEqual([]);
    expect((await call("POST", "/api/launcher/open", { path: one })).body.root).toBe(web);
  });

  it("refuses a request without a full path", async () => {
    for (const bad of [undefined, "", "apps/web", 3]) expect((await ask(bad)).status).toBe(400);
  });

  it("the choice sent to the open route comes back as remembered", async () => {
    const root = workspace("many", ["web", "admin"]);
    const web = path.join(root, "apps", "web");
    // What the launcher page sends after a choice: the app's own folder, with the app named.
    const open = await call("POST", "/api/launcher/open", { path: web, app: web });
    expect(open.status).toBe(200);
    expect(opened).toEqual([web]);
    expect(((await ask(root)).body.chooseApp as { remembered: string }).remembered).toBe("apps/web");
  });

  it("lists a workspace for Change app only while its remembered app is a recent project", async () => {
    const root = workspace("many", ["web", "admin"]);
    const web = path.join(root, "apps", "web");
    expect(await remembered()).toEqual([]);
    await call("POST", "/api/launcher/open", { path: web, app: web });
    expect(await remembered()).toEqual([]); // remembered, but not on the recents list
    expect((await call("POST", "/api/launcher/recents", { path: web })).status).toBe(200);
    expect(await remembered()).toEqual([{ workspace: root, name: "many", app: { name: "@acme/web", path: "apps/web", dir: web } }]);
    await call("POST", "/api/launcher/recents/remove", { path: web });
    expect(await remembered()).toEqual([]);
    // A workspace that no longer has several apps has nothing to change to.
    await call("POST", "/api/launcher/recents", { path: web });
    rmSync(path.join(root, "apps", "admin"), { recursive: true });
    expect(await remembered()).toEqual([]);
  });
});
