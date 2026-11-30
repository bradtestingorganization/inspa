/**
 * The project writes as Hono handlers given the body (command-routes.ts, #12): the router answers them itself, ahead of
 * the mounted node handlers, after the session guard and the command check. Through a real Node server on the router.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { commandRoute, createProjectWrites, type CommandRoute } from "./command-routes.js";
import { sendJson } from "./http.js";
import { createDaemonListener, type NodeHandler } from "./router.js";
import { putSettingsCommand } from "@inspa/protocol";

const TOKEN = ["t", "o", "k"].join("").repeat(8);
let server: Server | undefined;
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "inspa-command-routes-"));
});

afterEach(async () => {
  if (server) await new Promise<void>((ok) => server!.close(() => ok()));
  server = undefined;
  rmSync(dir, { recursive: true, force: true });
});

/** The router with `commands`, and a mounted handler that notes what reached it. */
async function start(commands: readonly CommandRoute[]): Promise<{ port: number; seen: string[] }> {
  const seen: string[] = [];
  const handle: NodeHandler = (req, res) => {
    seen.push(`${req.method} ${req.url}`);
    sendJson(res, 200, { mounted: true });
  };
  let port = -1;
  server = createServer(createDaemonListener({ token: TOKEN, port: () => port, handle, commands }));
  await new Promise<void>((ok) => server!.listen(0, "127.0.0.1", ok));
  port = (server.address() as AddressInfo).port;
  return { port, seen };
}

function send(port: number, path: string, method: string, body?: string): Promise<{ status: number; body: string; type: string }> {
  return new Promise((ok, fail) => {
    const headers = { host: `127.0.0.1:${port}`, "content-type": "application/json", "x-inspa-token": TOKEN };
    const req = request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => ok({ status: res.statusCode ?? 0, body: text, type: String(res.headers["content-type"]) }));
    });
    req.on("error", fail);
    req.end(body);
  });
}

describe("the project writes as Hono handlers (#12)", () => {
  it("answers PUT and POST /api/settings itself, given the body; reads still reach the mounted handler", async () => {
    const { port, seen } = await start(createProjectWrites({ projectRoot: dir }));
    const put = await send(port, "/api/settings", "PUT", JSON.stringify({ provider: "fake", model: "sonnet" }));
    expect(put.status).toBe(200);
    expect(put.type).toBe("application/json; charset=utf-8");
    expect(JSON.parse(put.body).settings).toMatchObject({ provider: "fake", model: "sonnet" });
    expect(JSON.parse(readFileSync(join(dir, ".inspa", "settings.json"), "utf8"))).toMatchObject({ provider: "fake", model: "sonnet" });
    // POST is the route's old alias for PUT; it is not a command, so the check does not judge it, and core does.
    const post = await send(port, "/api/settings", "POST", JSON.stringify({ model: "" }));
    expect(post.status).toBe(200);
    expect(JSON.parse(post.body).settings.model).toBeUndefined();
    // An empty body is {} for the settings: nothing changes.
    expect((await send(port, "/api/settings", "PUT", "")).status).toBe(200);
    await send(port, "/api/settings", "GET");
    await send(port, "/api/settings/drafts-location", "PUT", JSON.stringify({ drafts: "local" }));
    expect(seen).toEqual(["GET /api/settings", "PUT /api/settings/drafts-location"]);
  });

  it("keeps the routes' own refusals: the check's 400, bad JSON, too large, and core's 400", async () => {
    const { port, seen } = await start(createProjectWrites({ projectRoot: dir }));
    const checked = await send(port, "/api/settings", "PUT", JSON.stringify({ provider: "nope" }));
    expect(checked.status).toBe(400);
    expect(JSON.parse(checked.body)).toMatchObject({ ok: false, reason: "invalid-request" });
    const badJson = await send(port, "/api/settings", "PUT", "{not json");
    expect([badJson.status, JSON.parse(badJson.body)]).toEqual([400, { error: "Body must be a JSON object" }]);
    const huge = await send(port, "/api/settings", "PUT", JSON.stringify({ note: "x".repeat(100_001) }));
    expect([huge.status, JSON.parse(huge.body)]).toEqual([413, { error: "Request body too large" }]);
    // POST is not checked, so a bad provider reaches core, which refuses it in its own words.
    const core = await send(port, "/api/settings", "POST", JSON.stringify({ provider: "nope" }));
    expect(core.status).toBe(400);
    expect(JSON.parse(core.body).error).toEqual(expect.any(String));
    // An empty agent-provider body is not JSON to its route.
    const provider = await send(port, "/api/agent-provider", "PUT", "");
    expect([provider.status, JSON.parse(provider.body)]).toEqual([400, { error: "Body must be a JSON object" }]);
    expect(seen).toEqual([]);
  });

  it("answers the controls and the workspace, given the body as sent (keys the schema does not name kept)", async () => {
    const { port, seen } = await start(createProjectWrites({ projectRoot: dir }));
    const controls = await send(port, "/api/controls", "PUT", JSON.stringify({ askFirst: true, visualOnly: false }));
    expect(controls.status).toBe(200);
    expect(JSON.parse(controls.body)).toMatchObject({ askFirst: true, visualOnly: false });
    const workspace = await send(port, "/api/workspace", "PUT", JSON.stringify({ schemaVersion: 1, screens: [] }));
    expect(workspace.status).toBe(200);
    expect(JSON.parse(workspace.body).workspace).toMatchObject({ screens: [] });
    // /api/rules is not on the router yet: the mounted handler still answers it.
    await send(port, "/api/rules", "PUT", JSON.stringify({ text: "x" }));
    expect(seen).toEqual(["PUT /api/rules"]);
  });

  it("answers 404 without a project root, before reading the body; the agent provider needs none", async () => {
    const { port } = await start(createProjectWrites({}));
    for (const path of ["/api/settings", "/api/controls", "/api/workspace"]) {
      const r = await send(port, path, "POST", "{not json");
      expect([r.status, JSON.parse(r.body)]).toEqual([404, { error: "no project root" }]);
    }
  });

  it("serves a command given its body typed by the schema, on the command's own method only", async () => {
    const got: unknown[] = [];
    const route = commandRoute(putSettingsCommand, { body: { maxBytes: 1_000 } }, (body) => {
      got.push(body.model);
      return [201, { saw: body.model }];
    });
    const { port, seen } = await start([route]);
    const r = await send(port, "/api/settings", "PUT", JSON.stringify({ model: "sonnet" }));
    expect([r.status, JSON.parse(r.body)]).toEqual([201, { saw: "sonnet" }]);
    await send(port, "/api/settings", "POST", "{}");
    expect(got).toEqual(["sonnet"]);
    expect(seen).toEqual(["POST /api/settings"]);
  });
});
