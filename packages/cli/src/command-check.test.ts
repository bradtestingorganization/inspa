import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { COMMANDS } from "@inspa/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { CHECKED_WRITES, EMPTY_AS_OBJECT, MAX_CHECKED_BODY, ROUTE_REFUSALS, checkBody, checkQuery, checkedWrite, queryObject } from "./command-check.js";
import { TOKEN_HEADER } from "./guard.js";
import { BAD_JSON_MESSAGE, bodyErrorStatus, readJsonBody, sendJson } from "./http.js";
import { createDaemonListener, type NodeHandler } from "./router.js";
import { guardEditRoutes } from "./source-rev.js";
import { BadRequest, MAX_BODY as MAX_EDIT_ROUTE_BODY, readBody as readEditBody } from "./edit-routes/shared.js";

const TOKEN = "t".repeat(48);
let server: Server | undefined;

afterEach(async () => {
  await new Promise<void>((ok) => (server ? server.close(() => ok()) : ok()));
  server = undefined;
});

/** A router whose mounted handler records each request it was given and echoes it. */
async function start(): Promise<{ port: number; seen: string[] }> {
  const seen: string[] = [];
  const handle: NodeHandler = (req, res) => {
    seen.push(`${req.method} ${req.url}`);
    if (req.method === "GET" || req.method === "HEAD") return sendJson(res, 200, { url: req.url });
    void readJsonBody(req, { maxBytes: 1_000 }).then((body) => sendJson(res, 200, { body }));
  };
  let port = -1;
  server = createServer(createDaemonListener({ token: TOKEN, port: () => port, handle }));
  await new Promise<void>((ok) => server!.listen(0, "127.0.0.1", ok));
  port = (server.address() as AddressInfo).port;
  return { port, seen };
}

function send(port: number, path: string, opts: { method?: string; body?: string } = {}): Promise<{ status: number; body: string }> {
  return new Promise((ok, fail) => {
    const headers: Record<string, string> = { host: `127.0.0.1:${port}` };
    if (opts.body !== undefined) Object.assign(headers, { "content-type": "application/json", [TOKEN_HEADER]: TOKEN });
    const req = request({ host: "127.0.0.1", port, method: opts.method ?? "GET", path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => ok({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", fail);
    req.end(opts.body);
  });
}

const url = (pathAndQuery: string) => new URL(pathAndQuery, "http://127.0.0.1:1");

describe("queryObject", () => {
  it("keeps the first value of a repeated name, as URLSearchParams.get does", () => {
    expect(queryObject(new URLSearchParams("a=1&b=2&a=3"))).toEqual({ a: "1", b: "2" });
  });

  it("makes names like __proto__ and constructor plain own values", () => {
    const q = queryObject(new URLSearchParams("__proto__=x&constructor=y&constructor=z"));
    expect(Object.getPrototypeOf(q)).toBe(Object.prototype);
    expect(Object.keys(q)).toEqual(["__proto__", "constructor"]);
    expect(q.constructor).toBe("y");
  });
});

describe("checkQuery (#11): a read's query against its command schema", () => {
  it("refuses a described read whose query the schema refuses, naming the command and the field", () => {
    const r = checkQuery("GET", url("/api/tokens/modes"));
    expect(r?.command.name).toBe("tokens.modes");
    expect(r?.error).toMatch(/^tokens\.modes: invalid query: "name": /);
    expect(checkQuery("GET", url("/api/canvas/shot?w=1280&h=big"))?.error).toMatch(/"h": /);
  });

  it("passes a valid query, an undescribed path and a path that does not decode", () => {
    expect(checkQuery("GET", url("/api/tokens/modes?name=--brand"))).toBeUndefined();
    expect(checkQuery("GET", url("/api/tokens/usage"))).toBeUndefined();
    expect(checkQuery("GET", url("/api/tokens/usage?token=--brand"))).toBeUndefined();
    expect(checkQuery("GET", url("/api/tokens/usage?token=brand"))?.error).toMatch(/"token": /);
    expect(checkQuery("GET", url("/api/not-a-command?x=1"))).toBeUndefined();
    expect(checkQuery("GET", url("/api/%E0%A4%A"))).toBeUndefined();
  });

  it("checks HEAD as the read it is and leaves writes alone", () => {
    expect(checkQuery("HEAD", url("/api/tokens/modes"))).toBeDefined();
    expect(checkQuery("POST", url("/api/tokens/modes"))).toBeUndefined();
  });

  it("reads an empty value as no value, as the handlers do (`theme=` is no theme)", () => {
    expect(checkQuery("GET", url("/api/canvas/shot?w=1280&h=800&theme=&branch=&cache="))).toBeUndefined();
    // An empty required value is still missing.
    expect(checkQuery("GET", url("/api/tokens/modes?name="))).toBeDefined();
    // A non-empty value the schema refuses is refused, empty siblings or not.
    expect(checkQuery("GET", url("/api/canvas/shot?w=1280&h=800&theme=&branch=dev"))?.error).toMatch(/"branch": /);
  });

  it("passes every described read that takes no query, whatever extra parameters it gets", () => {
    for (const c of COMMANDS) {
      if (c.method !== "GET" || !c.request.safeParse({}).success) continue;
      const concrete = c.path.replace(/:[^/]+/g, "x").replace(/\*$/, "x");
      expect(checkQuery("GET", url(`${concrete}?v=1&_=2`)), c.name).toBeUndefined();
    }
  });
});

describe("the router runs the check after the guard (#11)", () => {
  it("answers a refused read 400 { ok: false, error, reason: invalid-request } before the handler runs", async () => {
    const { port, seen } = await start();
    const r = await send(port, "/api/tokens/modes");
    expect(r.status).toBe(400);
    const body = JSON.parse(r.body) as { ok: boolean; error: string; reason: string };
    expect(body).toMatchObject({ ok: false, reason: "invalid-request" });
    expect(body.error).toMatch(/^tokens\.modes: invalid query/);
    expect(seen).toEqual([]);
  });

  it("hands a valid read, an undescribed read and a write to the handler unchanged", async () => {
    const { port, seen } = await start();
    expect((await send(port, "/api/tokens/usage?name=--brand")).status).toBe(200);
    expect((await send(port, "/api/elsewhere?anything=at-all")).status).toBe(200);
    const write = await send(port, "/api/tokens/usage", { method: "POST", body: JSON.stringify({ any: "body" }) });
    expect(write.status).toBe(200);
    expect(JSON.parse(write.body)).toEqual({ body: { any: "body" } });
    expect(seen).toEqual(["GET /api/tokens/usage?name=--brand", "GET /api/elsewhere?anything=at-all", "POST /api/tokens/usage"]);
  });

  it("refuses a bad HEAD without a body", async () => {
    const { port, seen } = await start();
    const r = await send(port, "/api/tokens/modes", { method: "HEAD" });
    expect(r.status).toBe(400);
    expect(r.body).toBe("");
    expect(seen).toEqual([]);
  });
});

/** A write whose body goes out as the given chunks, one at a time, so a character can be split across two. */
function sendChunks(port: number, path: string, chunks: Buffer[]): Promise<{ status: number; body: string }> {
  return new Promise((ok, fail) => {
    const headers = { host: `127.0.0.1:${port}`, "content-type": "application/json", [TOKEN_HEADER]: TOKEN };
    const req = request({ host: "127.0.0.1", port, method: "POST", path, headers }, (res) => {
      const got: Buffer[] = [];
      res.on("data", (c: Buffer) => got.push(c));
      res.on("end", () => ok({ status: res.statusCode ?? 0, body: Buffer.concat(got).toString("utf8") }));
    });
    req.on("error", fail);
    const next = (i: number): void => {
      if (i === chunks.length) return void req.end();
      req.write(chunks[i]);
      setTimeout(() => next(i + 1), 10);
    };
    next(0);
  });
}

/** A router whose handler answers body errors the way the routes do (413 / 400), with its own byte limit. */
async function startStrict(maxBytes: number): Promise<{ port: number; seen: string[] }> {
  const seen: string[] = [];
  const handle: NodeHandler = (req, res) => {
    seen.push(`${req.method} ${req.url}`);
    readJsonBody(req, { maxBytes }).then(
      (body) => sendJson(res, 200, { body }),
      (e: unknown) => sendJson(res, bodyErrorStatus(e), { error: (e as Error).message }),
    );
  };
  let port = -1;
  server = createServer(createDaemonListener({ token: TOKEN, port: () => port, handle }));
  await new Promise<void>((ok) => server!.listen(0, "127.0.0.1", ok));
  port = (server.address() as AddressInfo).port;
  return { port, seen };
}

describe("checkBody (#11 part 3): a write's body against its command schema", () => {
  const rename = COMMANDS.find((c) => c.name === "tokens.rename")!;
  const bytes = (text: string) => ({ over: false as const, bytes: Buffer.from(text, "utf8") });

  it("refuses a body the schema refuses, naming the command and the field but never the value", () => {
    const error = checkBody(rename, bytes(JSON.stringify({ from: "--brand", to: 7, extra: "do-not-echo" })));
    expect(error).toMatch(/^tokens\.rename: invalid request: "to": /);
    expect(error).not.toContain("do-not-echo");
  });

  it("leaves a valid, empty, malformed or over-the-cap body to the handler", () => {
    expect(checkBody(rename, bytes(JSON.stringify({ from: "--a", to: "--b" })))).toBeUndefined();
    expect(checkBody(rename, bytes("  "))).toBeUndefined();
    expect(checkBody(rename, bytes("{not json"))).toBeUndefined();
    expect(checkBody(rename, { over: true })).toBeUndefined();
  });

  it("lets a bad `route` through to the handler, which drops it, but not a bad body that also has one (#12)", () => {
    const textEdit = COMMANDS.find((c) => c.name === "edit.textEdit")!;
    for (const route of ["https://elsewhere.example/", "//x", "invoices", 7])
      expect(checkBody(textEdit, bytes(JSON.stringify({ src: "src/App.tsx:3:5", text: "Hi", route }))), String(route)).toBeUndefined();
    expect(checkBody(textEdit, bytes(JSON.stringify({ src: 5, text: "Hi", route: "//x" })))).toMatch(/^edit\.textEdit: invalid request: "src": .*; "route": /);
    // A required field is never let through for being named `route`: only a body that passes without it goes on.
    const requiredRoute = {
      safeParse: (v: { route?: unknown }) =>
        typeof v.route === "string" && v.route.startsWith("/")
          ? { success: true, data: v }
          : { success: false, error: { issues: [{ path: ["route"], message: "Required" }] } },
    };
    const needsRoute = { ...textEdit, request: requiredRoute as unknown as typeof textEdit.request };
    expect(checkBody(needsRoute, bytes(JSON.stringify({ route: "x" })))).toMatch(/"route": /);
    expect(checkBody(needsRoute, bytes(JSON.stringify({})))).toMatch(/"route": /);
  });

  it("checks an empty body as {} for a write whose handler reads it as {} (#12 item 2)", () => {
    const workspace = COMMANDS.find((c) => c.name === "project.saveWorkspace")!;
    const settings = COMMANDS.find((c) => c.name === "project.saveSettings")!;
    for (const empty of ["", "  \n\t"]) {
      expect(checkBody(workspace, bytes(empty))).toMatch(/^project\.saveWorkspace: invalid request: "screens": /);
      expect(checkBody(settings, bytes(empty))).toBeUndefined();
      // Off the list, the handler's readJsonBody refuses an empty body itself.
      expect(checkBody(workspace, bytes(empty), new Set())).toBeUndefined();
      expect(checkBody(rename, bytes(empty), new Set(["tokens.rename"]))).toMatch(/^tokens\.rename: invalid request: /);
    }
  });

  it("lists only checked writes as reading an empty body as {}", () => {
    expect([...EMPTY_AS_OBJECT].filter((n) => !CHECKED_WRITES.has(n))).toEqual([]);
  });

  it("checks only the writes on the list", () => {
    expect(checkedWrite("POST", url("/api/tokens/rename"))?.name).toBe("tokens.rename");
    expect(checkedWrite("GET", url("/api/tokens/rename"))).toBeUndefined();
    expect(checkedWrite("POST", url("/api/proposals"))).toBeUndefined();
    expect(checkedWrite("POST", url("/api/elsewhere"))).toBeUndefined();
    expect(checkedWrite("POST", url("/api/proposals"), new Set(["components.propose"]))?.name).toBe("components.propose");
  });

  it("never quotes a sent key or value back, for every checked write (#1572)", () => {
    const key = ["sentinel", "key", "q7"].join("-");
    const value = ["sentinel", "value", "q7"].join("-");
    for (const name of CHECKED_WRITES) {
      const command = COMMANDS.find((c) => c.name === name)!;
      // Every field the wrong type, plus an unknown key: whatever the schema refuses, the reply names no sent text.
      const shape = (command.request as unknown as { shape?: Record<string, unknown> }).shape ?? {};
      const body: Record<string, unknown> = { [key]: value };
      for (const field of Object.keys(shape)) body[field] = { [key]: [value] };
      const refused = checkBody(command, bytes(JSON.stringify(body)));
      // A write that refuses in its route's words sends that reply instead of the check's words (commandCheck), so
      // that reply is what must name no sent text.
      const own = refused ? ROUTE_REFUSALS.get(name) : undefined;
      const error = own ? JSON.stringify(own(body) ?? "") : (refused ?? "");
      expect(error, name).not.toContain(key);
      expect(error, name).not.toContain(value);
    }
  });

  it("lists only described write commands", () => {
    const writes = new Set(COMMANDS.filter((c) => c.method !== "GET").map((c) => c.name));
    expect([...CHECKED_WRITES].filter((n) => !writes.has(n))).toEqual([]);
  });
});

describe("the router checks a listed write's body and hands it on (#11 part 3)", () => {
  it("answers a refused body 400 { ok: false, error, reason: invalid-request } before the handler runs", async () => {
    const { port, seen } = await start();
    const r = await send(port, "/api/tokens/rename", { method: "POST", body: JSON.stringify({ from: "--brand" }) });
    expect(r.status).toBe(400);
    const body = JSON.parse(r.body) as { ok: boolean; error: string; reason: string };
    expect(body).toMatchObject({ ok: false, reason: "invalid-request" });
    expect(body.error).toMatch(/^tokens\.rename: invalid request: "to"/);
    expect(seen).toEqual([]);
  });

  it("hands a valid body to the handler's readJsonBody byte for byte, a character split across chunks included", async () => {
    const { port, seen } = await start();
    const text = Buffer.from(JSON.stringify({ from: "--é", to: "--😀" }), "utf8");
    const at = text.indexOf(Buffer.from("😀", "utf8")) + 2; // inside the emoji's four bytes
    const r = await sendChunks(port, "/api/tokens/rename", [text.subarray(0, at), text.subarray(at)]);
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ body: { from: "--é", to: "--😀" } });
    expect(seen).toEqual(["POST /api/tokens/rename"]);
  });

  it("leaves a malformed body to the handler's own 400, and a body over the handler's limit to its 413", async () => {
    const { port, seen } = await startStrict(100);
    const bad = await send(port, "/api/tokens/rename", { method: "POST", body: "{not json" });
    expect(bad.status).toBe(400);
    expect(JSON.parse(bad.body)).toEqual({ error: BAD_JSON_MESSAGE });
    const big = await send(port, "/api/tokens/rename", { method: "POST", body: JSON.stringify({ from: "x".repeat(200), to: "y" }) });
    expect(big.status).toBe(413);
    expect(seen).toEqual(["POST /api/tokens/rename", "POST /api/tokens/rename"]);
  });

  it("drains a body over the check's cap and hands it on as too large, so the handler answers its 413", async () => {
    const { port, seen } = await startStrict(MAX_CHECKED_BODY);
    const huge = JSON.stringify({ from: "x".repeat(MAX_CHECKED_BODY + 10), to: "y" });
    const r = await send(port, "/api/tokens/rename", { method: "POST", body: huge });
    expect(r.status).toBe(413);
    expect(seen).toEqual(["POST /api/tokens/rename"]);
  });

  it("feeds the checked body through the edit routes' stand-in (guardEditRoutes), split character and all", async () => {
    const seen: string[] = [];
    const edit = guardEditRoutes([
      (req, res, path) => {
        if (path !== "/api/tokens/rename") return false;
        seen.push(`${req.method} ${path}`);
        readJsonBody(req, { maxBytes: 16 * 1024 }).then(
          (body) => sendJson(res, 200, { body }),
          (e: unknown) => sendJson(res, bodyErrorStatus(e), { error: (e as Error).message }),
        );
        return true;
      },
    ]);
    const handle: NodeHandler = (req, res) => {
      if (!edit(req, res, new URL(req.url ?? "/", "http://x").pathname)) sendJson(res, 404, {});
    };
    let port = -1;
    server = createServer(createDaemonListener({ token: TOKEN, port: () => port, handle }));
    await new Promise<void>((ok) => server!.listen(0, "127.0.0.1", ok));
    port = (server.address() as AddressInfo).port;
    const text = Buffer.from(JSON.stringify({ from: "--é", to: "--😀" }), "utf8");
    const at = text.indexOf(Buffer.from("😀", "utf8")) + 2;
    const ok = await sendChunks(port, "/api/tokens/rename", [text.subarray(0, at), text.subarray(at)]);
    expect(ok.status).toBe(200);
    expect(JSON.parse(ok.body)).toEqual({ body: { from: "--é", to: "--😀" } });
    const bad = await send(port, "/api/tokens/rename", { method: "POST", body: JSON.stringify({ to: "--b" }) });
    expect(bad.status).toBe(400);
    expect(JSON.parse(bad.body)).toMatchObject({ ok: false, reason: "invalid-request" });
    const huge = await send(port, "/api/tokens/rename", { method: "POST", body: JSON.stringify({ from: "x".repeat(MAX_CHECKED_BODY), to: "y" }) });
    expect(huge.status).toBe(413);
    expect(seen).toEqual(["POST /api/tokens/rename", "POST /api/tokens/rename"]);
  });

  it("hands a checked body to an edit route that reads with edit-routes/shared.ts readBody, through the stand-in (#12)", async () => {
    const seen: string[] = [];
    const edit = guardEditRoutes([
      (req, res, path) => {
        if (path !== "/api/wrap") return false;
        seen.push(`${req.method} ${path}`);
        readEditBody(req).then(
          (raw) => sendJson(res, 200, { body: JSON.parse(raw) as unknown }),
          (e: unknown) => sendJson(res, e instanceof BadRequest ? 400 : 500, { error: (e as Error).message }),
        );
        return true;
      },
    ]);
    const handle: NodeHandler = (req, res) => {
      if (!edit(req, res, new URL(req.url ?? "/", "http://x").pathname)) sendJson(res, 404, {});
    };
    let port = -1;
    server = createServer(createDaemonListener({ token: TOKEN, port: () => port, handle }));
    await new Promise<void>((ok) => server!.listen(0, "127.0.0.1", ok));
    port = (server.address() as AddressInfo).port;
    const body = JSON.stringify({ items: [{ src: "src/App.tsx:3:5" }, { src: "src/App.tsx:4:5" }] });
    const r = await send(port, "/api/wrap", { method: "POST", body });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ body: JSON.parse(body) });
    const bad = await send(port, "/api/wrap", { method: "POST", body: JSON.stringify({ items: "a" }) });
    expect(bad.status).toBe(400);
    expect(JSON.parse(bad.body)).toMatchObject({ ok: false, reason: "invalid-request" });
    expect(JSON.parse(bad.body).error).toMatch(/^edit\.wrap: invalid request: "items"/);
    // Over the edit routes' 1 MiB: the route's own 400, as before the check.
    const huge = await send(port, "/api/wrap", { method: "POST", body: JSON.stringify({ items: [{ src: "x".repeat(MAX_EDIT_ROUTE_BODY) }] }) });
    expect(huge.status).toBe(400);
    expect(JSON.parse(huge.body)).toEqual({ error: "Request body is too large" });
    // A body just under 1 MiB (over the old 1 MB cap) is still the route's to read.
    const nearly = await send(port, "/api/wrap", { method: "POST", body: JSON.stringify({ items: [{ src: "x".repeat(MAX_EDIT_ROUTE_BODY - 64) }] }) });
    expect(nearly.status).toBe(200);
    expect(seen).toEqual(Array(3).fill("POST /api/wrap"));
  });

  it("refuses an empty body for a write whose handler would read it as {}, before the handler runs (#12 item 2)", async () => {
    const { port, seen } = await startStrict(1_000);
    const r = await send(port, "/api/workspace", { method: "PUT", body: "" });
    expect(r.status).toBe(400);
    const body = JSON.parse(r.body) as { ok: boolean; error: string; reason: string };
    expect(body).toMatchObject({ ok: false, reason: "invalid-request" });
    expect(body.error).toMatch(/^project\.saveWorkspace: invalid request: "screens"/);
    // An empty body the schema accepts as {} goes on to the handler; so does one off the list, for the handler's own 400.
    await send(port, "/api/settings", { method: "PUT", body: "" });
    const rename = await send(port, "/api/tokens/rename", { method: "POST", body: "" });
    expect(rename.status).toBe(400);
    expect(JSON.parse(rename.body)).toEqual({ error: BAD_JSON_MESSAGE });
    expect(seen).toEqual(["PUT /api/settings", "POST /api/tokens/rename"]);
  });

  it("leaves a write that is not on the list to read its own stream", async () => {
    const { port, seen } = await startStrict(1_000);
    const r = await send(port, "/api/proposals", { method: "POST", body: JSON.stringify({ title: 7 }) });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ body: { title: 7 } });
    expect(seen).toEqual(["POST /api/proposals"]);
  });
});
