/**
 * The project writes as Hono handlers given the body (command-routes.ts, #12): the router answers them itself, ahead of
 * the mounted node handlers, after the session guard and the command check. Through a real Node server on the router.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { commandRead, commandReadReply, commandRoute, createProjectCommands, type CommandRoute } from "./command-routes.js";
import { createRecipeCommands } from "./routes/recipes.js";
import { createTokenCommands } from "./routes/tokens.js";
import { sendJson } from "./http.js";
import { createDaemonListener, type NodeHandler } from "./router.js";
import { getControlsCommand, getSettingsCommand, putSettingsCommand } from "@inspa/protocol";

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
  it("answers PUT and POST /api/settings itself, given the body; other paths still reach the mounted handler", async () => {
    const { port, seen } = await start(createProjectCommands({ projectRoot: dir }));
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
    expect(JSON.parse((await send(port, "/api/settings", "GET")).body).settings).toMatchObject({ provider: "fake" });
    await send(port, "/api/settings/drafts-location", "PUT", JSON.stringify({ drafts: "local" }));
    expect(seen).toEqual(["PUT /api/settings/drafts-location"]);
  });

  it("keeps the routes' own refusals: the check's 400, bad JSON, too large, and core's 400", async () => {
    const { port, seen } = await start(createProjectCommands({ projectRoot: dir }));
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
    const { port, seen } = await start(createProjectCommands({ projectRoot: dir }));
    const controls = await send(port, "/api/controls", "PUT", JSON.stringify({ askFirst: true, visualOnly: false }));
    expect(controls.status).toBe(200);
    expect(JSON.parse(controls.body)).toMatchObject({ askFirst: true, visualOnly: false });
    const workspace = await send(port, "/api/workspace", "PUT", JSON.stringify({ schemaVersion: 1, screens: [] }));
    expect(workspace.status).toBe(200);
    expect(JSON.parse(workspace.body).workspace).toMatchObject({ screens: [] });
    // The House rules too: PUT and its POST alias, then GET reads what was saved.
    const rules = await send(port, "/api/rules", "PUT", JSON.stringify({ text: "- Use tokens" }));
    expect(rules.status).toBe(200);
    expect(JSON.parse(rules.body)).toMatchObject({ text: expect.stringContaining("Use tokens") });
    expect((await send(port, "/api/rules", "POST", JSON.stringify({ text: "- Allow `#fff`" }))).status).toBe(200);
    expect(JSON.parse((await send(port, "/api/rules", "GET")).body)).toMatchObject({ allow: ["#fff"] });
    expect(seen).toEqual([]);
  });

  it("answers 404 without a project root, before reading the body; the agent provider needs none", async () => {
    const { port, seen } = await start(createProjectCommands({}));
    for (const path of ["/api/settings", "/api/controls", "/api/workspace", "/api/rules"]) {
      for (const [method, body] of [
        ["POST", "{not json"],
        ["GET", undefined],
        ["DELETE", undefined],
      ] as const) {
        const r = await send(port, path, method, body);
        expect([path, method, r.status, JSON.parse(r.body)]).toEqual([path, method, 404, { error: "no project root" }]);
      }
    }
    const provider = await send(port, "/api/agent-provider", "GET");
    expect(provider.status).toBe(200);
    expect(JSON.parse(provider.body)).toHaveProperty("file");
    expect(seen).toEqual([]);
  });

  it("serves the project's reads itself (#12): GET and HEAD, 405 for any other method, 500 when the file can't be read", async () => {
    const { port, seen } = await start(createProjectCommands({ projectRoot: dir }));
    const settings = await send(port, "/api/settings", "GET");
    expect(settings.status).toBe(200);
    expect(settings.type).toBe("application/json; charset=utf-8");
    expect(JSON.parse(settings.body)).toHaveProperty("providers");
    expect(JSON.parse((await send(port, "/api/controls", "GET")).body)).toMatchObject({ scope: expect.any(String), askFirst: expect.any(Boolean) });
    expect(JSON.parse((await send(port, "/api/rules", "GET")).body)).toEqual({ file: expect.any(String), text: "", truncated: false, allow: [] });
    expect(JSON.parse((await send(port, "/api/workspace", "GET")).body)).toHaveProperty("workspace");
    const head = await send(port, "/api/controls", "HEAD");
    expect([head.status, head.body]).toEqual([200, ""]);
    for (const path of ["/api/settings", "/api/controls", "/api/rules", "/api/workspace", "/api/agent-provider"]) {
      const r = await send(port, path, "DELETE");
      expect([path, r.status, JSON.parse(r.body)]).toEqual([path, 405, { error: "method not allowed" }]);
    }
    expect((await send(port, "/api/agent-provider", "POST", "{}")).status).toBe(405);
    // A settings file that isn't JSON reads as the defaults, as it always has.
    mkdirSync(join(dir, ".inspa"), { recursive: true });
    writeFileSync(join(dir, ".inspa", "settings.json"), "{not json");
    const broken = await send(port, "/api/settings", "GET");
    expect([broken.status, JSON.parse(broken.body).settings]).toEqual([200, { schemaVersion: expect.any(Number) }]);
    expect(seen).toEqual([]);
  });

  it("answers a read that throws with 500 and its message; another method falls through", async () => {
    const route = commandRead(getSettingsCommand, {}, () => {
      throw new Error("disk on fire");
    });
    const { port, seen } = await start([route]);
    const r = await send(port, "/api/settings", "GET");
    expect([r.status, JSON.parse(r.body)]).toEqual([500, { error: "disk on fire" }]);
    // A method the read does not take falls through to the mounted handler (no otherMethods route here).
    await send(port, "/api/settings", "DELETE");
    expect(seen).toEqual(["DELETE /api/settings"]);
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

describe("the token reads as Hono handlers (#12)", () => {
  /** A project with one token, declared for the base and dark modes, used once. */
  function project(): void {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "p" }));
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "tokens.css"), ":root {\n  --brand: #f00;\n}\n.dark {\n  --brand: #0f0;\n}\n");
    writeFileSync(join(dir, "src", "app.css"), ".a {\n  color: var(--brand);\n}\n");
  }

  it("serves /api/tokens, /usage, /modes and /model itself, GET and HEAD; other methods still reach the mounted handler", async () => {
    project();
    const { port, seen } = await start(createTokenCommands({ projectRoot: dir }));
    const tokens = await send(port, "/api/tokens", "GET");
    expect(tokens.status).toBe(200);
    expect(tokens.type).toBe("application/json; charset=utf-8");
    expect(JSON.parse(tokens.body).tokens).toEqual(expect.arrayContaining([expect.objectContaining({ name: "--brand", value: "#f00" })]));
    const head = await send(port, "/api/tokens", "HEAD");
    expect(head).toMatchObject({ status: 200, body: "", type: "application/json; charset=utf-8" });
    const refs = await send(port, "/api/tokens/usage?name=--brand", "GET");
    expect(refs.status).toBe(200);
    expect(JSON.parse(refs.body).name).toBe("--brand");
    expect((await send(port, "/api/tokens/usage", "GET")).status).toBe(200);
    expect((await send(port, "/api/tokens/usage?token=--brand", "GET")).status).toBe(200);
    const modes = await send(port, "/api/tokens/modes?name=--brand", "GET");
    expect(modes.status).toBe(200);
    expect(JSON.parse(modes.body)).toMatchObject({ name: "--brand", modes: expect.any(Array) });
    const model = await send(port, "/api/tokens/model?usages=1", "GET");
    expect(model.status).toBe(200);
    expect(JSON.parse(model.body).tokens).toEqual(expect.arrayContaining([expect.objectContaining({ name: "--brand" })]));
    // The token writes have paths of their own; any other method on a read's path is not the read's.
    await send(port, "/api/tokens", "POST", "{}");
    await send(port, "/api/tokens/model", "DELETE");
    expect(seen).toEqual(["POST /api/tokens", "DELETE /api/tokens/model"]);
  });

  it("keeps the routes' own refusals: 400 for a name that is not a custom property, 404 without a project", async () => {
    project();
    const { port } = await start(createTokenCommands({ projectRoot: dir }));
    const modes = await send(port, "/api/tokens/modes?name=brand", "GET");
    expect(modes.status).toBe(400);
    expect(JSON.parse(modes.body).error).toMatch(/name/);
    expect((await send(port, "/api/tokens/usage?token=brand", "GET")).status).toBe(400);
    expect((await send(port, "/api/tokens/usage?name=", "GET")).status).toBe(400);
    await new Promise<void>((ok) => server!.close(() => ok()));
    const bare = await start(createTokenCommands({}));
    for (const path of ["/api/tokens", "/api/tokens/usage", "/api/tokens/modes?name=--brand", "/api/tokens/model"]) {
      const got = await send(bare.port, path, "GET");
      expect([path, got.status, JSON.parse(got.body)]).toEqual([path, 404, { error: "no project root" }]);
    }
    expect(bare.seen).toEqual([]);
  });

  it("answers a token read that throws or rejects with 500 and its message", async () => {
    const throws = commandReadReply(getSettingsCommand, {}, () => {
      throw new Error("broken");
    });
    const rejects = commandReadReply(getControlsCommand, {}, () => Promise.reject(new Error("gone")));
    const { port } = await start([throws, rejects]);
    expect(await send(port, "/api/settings", "GET")).toMatchObject({ status: 500, body: JSON.stringify({ error: "broken" }) });
    expect(await send(port, "/api/controls", "GET")).toMatchObject({ status: 500, body: JSON.stringify({ error: "gone" }) });
  });
});

describe("the prompt recipes as Hono handlers (#12)", () => {
  it("serves GET, HEAD and POST /api/recipes itself, and 405 for any other method; nothing reaches the mounted handler", async () => {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "p" }));
    const { port, seen } = await start(createRecipeCommands({ projectRoot: dir }));
    const listed = await send(port, "/api/recipes", "GET");
    expect(listed.status).toBe(200);
    expect(listed.type).toBe("application/json; charset=utf-8");
    const builtIn = JSON.parse(listed.body).recipes as Array<{ name: string; builtIn?: true }>;
    expect(builtIn.length).toBeGreaterThan(0);
    expect(builtIn.every((r) => r.builtIn)).toBe(true);
    expect(await send(port, "/api/recipes", "HEAD")).toMatchObject({ status: 200, body: "", type: "application/json; charset=utf-8" });
    const saved = await send(port, "/api/recipes", "POST", JSON.stringify({ name: "Tidy", prompt: "Tidy up spacing", scope: "screen" }));
    expect(saved.status).toBe(200);
    const savedBody = JSON.parse(saved.body) as { file: string; recipes: unknown[] };
    expect(savedBody.file).toBe("inspa.config.json");
    expect(savedBody.recipes[0]).toEqual({ name: "Tidy", prompt: "Tidy up spacing", scope: "screen" });
    expect(JSON.parse(readFileSync(join(dir, "inspa.config.json"), "utf8")).recipes).toEqual([{ name: "Tidy", prompt: "Tidy up spacing", scope: "screen" }]);
    expect(JSON.parse((await send(port, "/api/recipes", "GET")).body).recipes[0]).toMatchObject({ name: "Tidy" });
    for (const method of ["PUT", "DELETE", "PATCH"]) {
      expect([method, await send(port, "/api/recipes", method)]).toMatchObject([
        method,
        { status: 405, body: JSON.stringify({ error: "method not allowed" }) },
      ]);
    }
    expect(seen).toEqual([]);
  });

  it("keeps the route's own refusals: missing name or prompt, bad JSON, too large, core's 400 for a bad scope", async () => {
    const { port } = await start(createRecipeCommands({ projectRoot: dir }));
    expect(await send(port, "/api/recipes", "POST", JSON.stringify({ prompt: "p" }))).toMatchObject({
      status: 400,
      body: JSON.stringify({ error: '"name" is required' }),
    });
    expect(await send(port, "/api/recipes", "POST", JSON.stringify({ name: "n" }))).toMatchObject({
      status: 400,
      body: JSON.stringify({ error: '"prompt" is required' }),
    });
    expect(await send(port, "/api/recipes", "POST", "")).toMatchObject({ status: 400, body: JSON.stringify({ error: '"name" is required' }) });
    expect(await send(port, "/api/recipes", "POST", "{nope")).toMatchObject({ status: 400, body: JSON.stringify({ error: "Body must be a JSON object" }) });
    const big = JSON.stringify({ name: "n", prompt: "x".repeat(100_001) });
    expect(await send(port, "/api/recipes", "POST", big)).toMatchObject({ status: 413, body: JSON.stringify({ error: "Request body too large" }) });
    const scope = await send(port, "/api/recipes", "POST", JSON.stringify({ name: "n", prompt: "p", scope: "planet" }));
    expect(scope.status).toBe(400);
  });

  it("without a project: lists the built-in recipes, saving answers 404 before reading the body, other methods 405", async () => {
    const { port, seen } = await start(createRecipeCommands({}));
    const listed = await send(port, "/api/recipes", "GET");
    expect(listed.status).toBe(200);
    expect((JSON.parse(listed.body).recipes as Array<{ builtIn?: true }>).every((r) => r.builtIn)).toBe(true);
    expect(await send(port, "/api/recipes", "POST", JSON.stringify({ name: "n", prompt: "p" }))).toMatchObject({
      status: 404,
      body: JSON.stringify({ error: "no project root" }),
    });
    expect((await send(port, "/api/recipes", "PUT", "{}")).status).toBe(405);
    expect(seen).toEqual([]);
  });
});
