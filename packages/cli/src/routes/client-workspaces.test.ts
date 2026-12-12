/**
 * Client workspaces (#1014): GET /api/workspaces and POST /api/workspaces/current through the real server and its
 * guard, with the contract from #278's 29 Nov comment, and GET /api/settings `resolved` after a pick.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startInspaServer, type InspaServer } from "../server.js";

const fakeUi = fileURLToPath(new URL("../../test/fixtures/fake-ui/", import.meta.url));
let dir: string;
let cfg: string;
let server: InspaServer;
const savedCfg = process.env.INSPA_CONFIG_DIR;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "inspa-client-ws-route-"));
  cfg = mkdtempSync(join(tmpdir(), "inspa-client-ws-cfg-"));
  process.env.INSPA_CONFIG_DIR = cfg;
  mkdirSync(join(dir, ".inspa"), { recursive: true });
  writeFileSync(join(dir, ".inspa", "settings.json"), JSON.stringify({ schemaVersion: 1, model: "sonnet" }));
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://localhost:5999/", port: 0, projectRoot: dir });
});

afterEach(async () => {
  await server.close();
  if (savedCfg === undefined) delete process.env.INSPA_CONFIG_DIR;
  else process.env.INSPA_CONFIG_DIR = savedCfg;
  rmSync(dir, { recursive: true, force: true });
  rmSync(cfg, { recursive: true, force: true });
});

interface Reply {
  current?: string | null;
  workspaces?: unknown[];
  resolved?: Record<string, unknown>;
  error?: string;
}

function send(method: string, path: string, body?: string): Promise<{ status: number; json: Reply }> {
  const headers = { host: `127.0.0.1:${server.port}`, "content-type": "application/json", "x-inspa-token": server.token };
  return new Promise((ok, fail) => {
    const req = request({ host: "127.0.0.1", port: server.port, method, path, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => ok({ status: res.statusCode ?? 0, json: text ? (JSON.parse(text) as Reply) : {} }));
    });
    req.on("error", fail);
    req.end(body);
  });
}

describe("GET /api/workspaces, POST /api/workspaces/current (#1014)", () => {
  it("answers 200 with an empty list when the user has no workspaces (#1156: never 404)", async () => {
    const r = await send("GET", "/api/workspaces");
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ current: null, workspaces: [] });
  });

  it("lists, picks, applies to settings, and clears; never sends the cloud account", async () => {
    writeFileSync(
      join(cfg, "workspaces.json"),
      JSON.stringify({
        schemaVersion: 1,
        workspaces: [
          {
            id: "acme",
            name: "Acme",
            provider: "claude",
            model: "opus",
            rules: "- Visual only",
            agentProvider: { kind: "vertex", projectId: "acme-prod", region: "us-east5" },
          },
        ],
      }),
    );
    const list = await send("GET", "/api/workspaces");
    expect(list.json).toEqual({ current: null, workspaces: [{ id: "acme", name: "Acme", provider: "claude", model: "opus", rulesSummary: "Visual only" }] });
    expect(JSON.stringify(list.json)).not.toContain("acme-prod");
    expect((await send("GET", "/api/settings")).json.resolved).toMatchObject({ edit: "sonnet" });

    const pick = await send("POST", "/api/workspaces/current", JSON.stringify({ id: "acme" }));
    expect(pick.status).toBe(200);
    expect(pick.json).toEqual({ ...list.json, current: "acme" });
    expect(JSON.stringify(pick.json)).not.toContain("acme-prod");
    expect((await send("GET", "/api/workspaces")).json.current).toBe("acme");
    // What runs will use under the workspace: its model (the provider is pinned by INSPA_AGENT in tests).
    expect((await send("GET", "/api/settings")).json.resolved).toMatchObject({ edit: "opus", plan: "opus", workspace: { id: "acme", name: "Acme" } });
    // Remembered per user, outside the repo.
    expect(Object.values(JSON.parse(readFileSync(join(cfg, "workspaces.json"), "utf8")).projects)).toEqual(["acme"]);
    expect(readFileSync(join(dir, ".inspa", "settings.json"), "utf8")).not.toContain("acme");

    const clear = await send("POST", "/api/workspaces/current", JSON.stringify({ id: null }));
    expect(clear.json.current).toBeNull();
    expect((await send("GET", "/api/settings")).json.resolved).toMatchObject({ edit: "sonnet" });
    expect((await send("GET", "/api/settings")).json.resolved?.workspace).toBeUndefined();
  });

  it("an unknown id or a bad body is 4xx with one line, and changes nothing", async () => {
    const unknown = await send("POST", "/api/workspaces/current", JSON.stringify({ id: "initech" }));
    expect(unknown.status).toBe(400);
    expect(unknown.json).toEqual({ error: expect.any(String) });
    expect(unknown.json.error).not.toContain("initech");
    expect((await send("POST", "/api/workspaces/current", JSON.stringify({ name: "x" }))).status).toBe(400);
    expect((await send("POST", "/api/workspaces/current", "nope")).status).toBe(400);
    expect((await send("DELETE", "/api/workspaces/current")).status).toBe(405);
    expect((await send("GET", "/api/workspaces")).json.current).toBeNull();
  });
});
