/**
 * `POST /api/launcher` (the Inspa logo → the launcher), through the real server and its guard. The launcher is a real
 * one, found through the record `inspa desktop` writes (launcher/reach.ts) in the test's own config folder.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { launcherInfoPath, writeLauncherInfo } from "../launcher/reach.js";
import { startLauncherServer, type LauncherServer } from "../launcher/server.js";
import { startInspaServer, type InspaServer } from "../server.js";

const fakeUi = fileURLToPath(new URL("../../test/fixtures/fake-ui/", import.meta.url));
let server: InspaServer;
let launcher: LauncherServer;

let configBefore: string | undefined;

beforeEach(async () => {
  // A config folder of this file's own: other files' launchers (`inspa desktop` tests) write their record too.
  configBefore = process.env.INSPA_CONFIG_DIR;
  process.env.INSPA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "inspa-launcher-route-"));
  launcher = await startLauncherServer({ port: 0, version: "test" });
  writeLauncherInfo(launcherInfoPath(), { url: launcher.url, pid: launcher.pid, version: "test" });
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://localhost:5999/", port: 0 });
});

afterEach(async () => {
  await server.close();
  await launcher.close();
  rmSync(process.env.INSPA_CONFIG_DIR!, { recursive: true, force: true });
  if (configBefore === undefined) delete process.env.INSPA_CONFIG_DIR;
  else process.env.INSPA_CONFIG_DIR = configBefore;
});

function send(method: string, path: string, headers: Record<string, string>, body?: string): Promise<{ status: number; body: string }> {
  return new Promise((ok, fail) => {
    const req = request({ host: "127.0.0.1", port: server.port, method, path, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => ok({ status: res.statusCode ?? 0, body: text }));
    });
    req.on("error", fail);
    req.end(body);
  });
}

describe("POST /api/launcher", () => {
  const host = () => ({ host: `127.0.0.1:${server.port}` });

  it("answers the running launcher's address to the editor's own page", async () => {
    const r = await send("POST", "/api/launcher", { ...host(), origin: `http://127.0.0.1:${server.port}`, "content-type": "application/json" }, "{}");
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ url: launcher.url });
  });

  it("is guarded: another page cannot set it off, and a GET is refused", async () => {
    expect((await send("POST", "/api/launcher", { ...host(), origin: "http://evil.example", "content-type": "application/json" }, "{}")).status).toBe(403);
    expect((await send("POST", "/api/launcher", { ...host(), "content-type": "application/json" }, "{}")).status).toBe(403);
    expect((await send("GET", "/api/launcher", host())).status).toBe(405);
  });
});
