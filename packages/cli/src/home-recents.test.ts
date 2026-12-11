/**
 * `GET /api/home/recents` (#1296): the project daemon serves the launcher's recent projects (its `recents.json`, filled
 * by `POST /api/launcher/recents` on every open) so the editor's Switch to can list them. Read-only, newest first, the
 * same list as the launcher's Recent projects, and every entry: the editor leaves out missing folders and the open one.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { listHomeRecentsCommand } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HOME_RECENTS_PATH, handleHomeApi } from "./home-api.js";
import { listRecents, readRecents, recordRecent } from "./launcher/recents.js";

let dir: string;
let recentsFile: string;
let server: Server;
let base: string;

/** A Vite-shaped project folder, enough for the launcher's gate (`checkProjectFolder`). */
function project(name: string): string {
  const root = path.join(dir, name);
  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, "package.json"), JSON.stringify({ name, scripts: { dev: "vite" }, devDependencies: { vite: "^6.0.0" } }));
  writeFileSync(path.join(root, "vite.config.js"), "export default {};\n");
  return root;
}

beforeEach(async () => {
  dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "inspa-home-recents-")));
  recentsFile = path.join(dir, "cfg", "recents.json");
  server = createServer((req, res) => {
    void handleHomeApi(req, res, { root: path.join(dir, "open"), recentsFile }).then((handled) => {
      if (!handled) res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(dir, { recursive: true, force: true });
});

const get = async (method = "GET") => {
  const res = await fetch(base + HOME_RECENTS_PATH, { method });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
};

describe("GET /api/home/recents (#1296)", () => {
  it("answers no projects when the launcher has recorded none (no recents file yet)", async () => {
    expect(await get()).toEqual({ status: 200, json: { projects: [] } });
  });

  it("serves the launcher's recent projects, newest first, with the fields Switch to needs", async () => {
    const ledgerly = project("ledgerly");
    const acme = project("acme-console");
    recordRecent(recentsFile, ledgerly, { now: new Date("2026-12-10T09:00:00Z") });
    recordRecent(recentsFile, acme, { now: new Date("2026-12-11T09:00:00Z") });

    const { status, json } = await get();
    expect(status).toBe(200);
    expect(listHomeRecentsCommand.response.safeParse(json).success).toBe(true);
    expect(json.projects).toEqual([
      { path: acme, name: "acme-console", framework: "vite", lastOpened: "2026-12-11T09:00:00.000Z", missing: false },
      { path: ledgerly, name: "ledgerly", framework: "vite", lastOpened: "2026-12-10T09:00:00.000Z", missing: false },
    ]);
    // The same list, in the same order, as the launcher's Recent projects.
    expect((json.projects as Array<{ path: string }>).map((p) => p.path)).toEqual(listRecents(recentsFile).map((p) => p.path));
  });

  it("sends a folder that is gone with missing: true (the editor drops it), and never the remote's repo", async () => {
    const gone = project("gone");
    const kept = project("kept");
    mkdirSync(path.join(kept, ".git"));
    writeFileSync(path.join(kept, ".git", "config"), '[remote "origin"]\n\turl = https://example.com/acme/kept.git\n');
    recordRecent(recentsFile, gone, { now: new Date("2026-12-10T09:00:00Z") });
    recordRecent(recentsFile, kept, { now: new Date("2026-12-11T09:00:00Z") });
    rmSync(gone, { recursive: true, force: true });

    const { json } = await get();
    const projects = json.projects as Array<Record<string, unknown>>;
    expect(projects.map((p) => [p.name, p.missing])).toEqual([
      ["kept", false],
      ["gone", true],
    ]);
    expect(projects.every((p) => !("repo" in p))).toBe(true);
    expect(readRecents(recentsFile)[0]?.repo).toBe("acme/kept");
  });

  it("is read-only: any other method is refused with 405 and the file is left as it was", async () => {
    const ledgerly = project("ledgerly");
    recordRecent(recentsFile, ledgerly, { now: new Date("2026-12-10T09:00:00Z") });
    const before = readRecents(recentsFile);
    for (const method of ["POST", "PATCH", "PUT", "DELETE"]) {
      const { status, json } = await get(method);
      expect(status, method).toBe(405);
      expect(json).toMatchObject({ ok: false, error: "method-not-allowed" });
    }
    expect(readRecents(recentsFile)).toEqual(before);
  });

  it("reads <configDir>/recents.json when no file is given, the launcher's own", async () => {
    const cfg = path.join(dir, "config");
    const ledgerly = project("ledgerly");
    recordRecent(path.join(cfg, "recents.json"), ledgerly);
    const saved = process.env.INSPA_CONFIG_DIR;
    process.env.INSPA_CONFIG_DIR = cfg;
    const local = createServer((req, res) => void handleHomeApi(req, res, { root: ledgerly }));
    try {
      await new Promise<void>((r) => local.listen(0, "127.0.0.1", r));
      const res = await fetch(`http://127.0.0.1:${(local.address() as AddressInfo).port}${HOME_RECENTS_PATH}`);
      const body = (await res.json()) as { projects: Array<{ path: string }> };
      expect(body.projects.map((p) => p.path)).toEqual([ledgerly]);
    } finally {
      if (saved === undefined) delete process.env.INSPA_CONFIG_DIR;
      else process.env.INSPA_CONFIG_DIR = saved;
      await new Promise<void>((r) => local.close(() => r()));
    }
  });
});
