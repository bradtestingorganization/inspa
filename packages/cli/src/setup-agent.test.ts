import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claudePlatform, type FindAgentDeps } from "@inspa/agents";
import { agentInstallInfo, GET_CLAUDE_CODE } from "./agent-sign-in.js";
import { startSetup, type Setup } from "./setup.js";

const noFiles = { readFile: () => undefined, homeDir: tmpdir(), platform: "linux" };

function fakeFind(files: string[], dataDir?: string): FindAgentDeps {
  const set = new Set(files);
  return { env: { PATH: "/usr/bin" }, platform: "linux", homeDir: "/home/d", ...(dataDir ? { dataDir } : {}), isFile: (p) => set.has(p), readDir: () => [] };
}

describe("agentInstallInfo (#1390)", () => {
  it("says where the user's own Claude Code is", () => {
    expect(agentInstallInfo("claude", fakeFind(["/usr/bin/claude"]), () => undefined)).toEqual({ state: "installed", source: "path", path: "/usr/bin/claude" });
  });

  it("is installed with the SDK's own executable (a dev install), not-installed with Get Claude Code without one", () => {
    expect(agentInstallInfo("claude", fakeFind([]), () => "/sdk/claude")).toEqual({ state: "installed", source: "bundled" });
    const none = agentInstallInfo("claude", fakeFind([]), () => undefined);
    expect(none).toMatchObject({ state: "not-installed", action: GET_CLAUDE_CODE });
    expect(JSON.stringify(none)).not.toMatch(/npm ci/);
  });

  it("finds Codex the same way, with no download action; nothing for fake or cursor", () => {
    expect(agentInstallInfo("openai", fakeFind(["/usr/bin/codex"]), () => undefined)).toMatchObject({ state: "installed", path: "/usr/bin/codex" });
    expect(agentInstallInfo("openai", fakeFind([]), () => undefined)).toEqual({ state: "not-installed", message: expect.stringContaining("Codex") });
    expect(agentInstallInfo("fake", fakeFind([]), () => undefined)).toBeNull();
    expect(agentInstallInfo("cursor", fakeFind([]), () => undefined)).toBeNull();
  });
});

describe("POST /api/setup/agent/get and /cancel (#1390), against a local release server", () => {
  const BODY = Buffer.alloc(64 * 1024, 3);
  const platform = claudePlatform() ?? "linux-x64";
  let dist: Server;
  let api: Server;
  let apiUrl: string;
  let dataDir: string;
  let setup: Setup;
  let release: (() => void) | undefined;

  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "inspa-setup-agent-"));
    const checksum = createHash("sha256").update(BODY).digest("hex");
    const gate = new Promise<void>((r) => (release = r));
    dist = createServer((req, res) => {
      if (req.url === "/stable") return res.end("3.0.1");
      if (req.url === "/3.0.1/manifest.json") return res.end(JSON.stringify({ platforms: { [platform]: { checksum } } }));
      if (req.url?.startsWith(`/3.0.1/${platform}/`)) {
        res.writeHead(200, { "content-length": String(BODY.length) });
        res.write(BODY.subarray(0, 1000));
        void gate.then(() => res.end(BODY.subarray(1000)));
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => dist.listen(0, "127.0.0.1", r));
    const distUrl = `http://127.0.0.1:${(dist.address() as AddressInfo).port}`;
    setup = startSetup({
      deps: { env: { INSPA_CLAUDE_DIST_URL: distUrl }, ...noFiles },
      browser: false,
      out: () => {},
      findDeps: { ...fakeFind([], dataDir), isFile: (p) => existsSync(p) && p.startsWith(dataDir), readDir: (d) => (existsSync(d) ? readdirSync(d) : []) },
      bundled: () => undefined,
    });
    api = createServer((req, res) => {
      void setup.handle(req, res).then(async (handled) => {
        if (!handled) res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(await setup.info()));
      });
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    apiUrl = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  });

  afterEach(() => {
    release?.();
    setup.close();
    dist.closeAllConnections();
    dist.close();
    api.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const install = async () =>
    ((await (await fetch(`${apiUrl}/api/setup`)).json()) as { install: { state: string; received?: number; source?: string } }).install;
  const until = async (ok: (i: Awaited<ReturnType<typeof install>>) => boolean) => {
    for (let i = 0; i < 200; i++) {
      const s = await install();
      if (ok(s)) return s;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`timed out; last ${JSON.stringify(await install())}`);
  };

  it("downloads with progress, then reports the fetched copy as installed", async () => {
    expect(await install()).toMatchObject({ state: "not-installed", action: GET_CLAUDE_CODE });
    const r = await fetch(`${apiUrl}/api/setup/agent/get`, { method: "POST" });
    expect(r.status).toBe(200);
    expect(await until((s) => s.state === "downloading" && (s.received ?? 0) >= 1000)).toMatchObject({ state: "downloading", total: BODY.length });
    release?.();
    expect(await until((s) => s.state === "installed")).toMatchObject({ state: "installed", source: "fetched" });
  });

  it("cancel stops it and goes back to not-installed with nothing kept", async () => {
    await fetch(`${apiUrl}/api/setup/agent/get`, { method: "POST" });
    await until((s) => s.state === "downloading" && (s.received ?? 0) >= 1000);
    const r = await fetch(`${apiUrl}/api/setup/agent/cancel`, { method: "POST" });
    expect(((await r.json()) as { install: { state: string } }).install.state).toBe("not-installed");
    release?.();
    await new Promise((res) => setTimeout(res, 100));
    expect(await install()).toMatchObject({ state: "not-installed" });
    expect(existsSync(join(dataDir, "claude", "3.0.1", "claude"))).toBe(false);
  });
});
