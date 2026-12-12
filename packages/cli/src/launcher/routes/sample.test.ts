/**
 * `GET/POST /api/launcher/sample` (#1640) on a real launcher server: GET names the sample (or null), POST answers the
 * person's own copy in the projects folder, made once.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startLauncherServer, type LauncherServer } from "../server.js";
import { DESKTOP_SAMPLE_ENV } from "../sample.js";
import type { LauncherCall, LauncherContext } from "../server.js";
import { routes, SAMPLE_REPO_KEY } from "./sample.js";

describe("launcher sample route", () => {
  let tmp: string;
  let server: LauncherServer;

  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  const call = async (method: "GET" | "POST") => {
    const res = await fetch(new URL("/api/launcher/sample", server.url), {
      method,
      headers: { "content-type": "application/json", "x-inspa-token": server.token },
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  beforeEach(async () => {
    tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "inspa-sample-route-")));
    vi.stubEnv("INSPA_CONFIG_DIR", path.join(tmp, "config"));
    vi.stubEnv("INSPA_PROJECTS_DIR", path.join(tmp, "Inspa"));
    vi.stubEnv(DESKTOP_SAMPLE_ENV, "");
    server = await startLauncherServer({
      port: 0,
      version: "0.2.0",
      sessions: {
        open: async (folder) => ({ root: folder, editorUrl: "http://127.0.0.1:4500/", pid: 1 }),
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

  it("names Ledgerly from the repo's examples/ledgerly, and POST twice answers the same copy, made once", async () => {
    expect(await call("GET")).toEqual({ status: 200, body: { sample: { name: "Ledgerly" } } });
    const first = await call("POST");
    expect(first).toEqual({ status: 200, body: { path: path.join(tmp, "Inspa", "ledgerly"), name: "Ledgerly" } });
    const copy = first.body.path as string;
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: copy }).toString();
    expect(await call("POST")).toEqual(first);
    expect(execFileSync("git", ["rev-parse", "HEAD"], { cwd: copy }).toString()).toBe(head);
    expect(readdirSync(path.join(tmp, "Inspa"))).toEqual(["ledgerly"]);
    expect(existsSync(path.join(copy, "node_modules"))).toBe(false);
    expect(execFileSync("git", ["rev-list", "--count", "HEAD"], { cwd: copy }).toString().trim()).toBe("1");
    expect(JSON.parse(execFileSync("git", ["show", "HEAD:package.json"], { cwd: copy }).toString()).devDependencies["@inspa/vite-plugin"]).toBe("^0.2.0");
  });

  it("opens the desktop bundle's sample when the shell names one", async () => {
    const root = path.join(tmp, "resources", "sample");
    write(path.join(root, "sample.json"), JSON.stringify({ name: "Ledgerly", template: "ledgerly" }));
    write(path.join(root, "ledgerly", "package.json"), JSON.stringify({ name: "ledgerly", scripts: { dev: "vite" }, dependencies: { vite: "8.3.5" } }));
    write(path.join(root, "ledgerly", "vite.config.ts"), "export default {};\n");
    vi.stubEnv(DESKTOP_SAMPLE_ENV, root);
    expect((await call("GET")).body).toEqual({ sample: { name: "Ledgerly" } });
    const made = await call("POST");
    expect(made.status).toBe(200);
    expect(existsSync(path.join(made.body.path as string, "vite.config.ts"))).toBe(true);
  });
});

describe("launcher sample route with no sample on this computer", () => {
  const launcher = { version: "0.2.0", state: new Map<string, unknown>([[SAMPLE_REPO_KEY, null]]) } as unknown as LauncherContext;
  const handle = async (method: "GET" | "POST") => routes.find((r) => r.method === method)!.handle({ launcher } as unknown as LauncherCall);
  beforeEach(() => vi.stubEnv(DESKTOP_SAMPLE_ENV, ""));
  afterEach(() => vi.unstubAllEnvs());

  it("GET says null, so the row stays hidden", async () => {
    expect(await handle("GET")).toEqual({ body: { sample: null } });
  });

  it("POST refuses in plain words", async () => {
    await expect(handle("POST")).rejects.toMatchObject({ status: 404, message: expect.stringContaining("no sample app") });
  });
});
