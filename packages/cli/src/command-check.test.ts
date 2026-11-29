import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { COMMANDS } from "@inspa/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { checkQuery, queryObject } from "./command-check.js";
import { TOKEN_HEADER } from "./guard.js";
import { readJsonBody, sendJson } from "./http.js";
import { createDaemonListener, type NodeHandler } from "./router.js";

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
    const r = checkQuery("GET", url("/api/tokens/usage"));
    expect(r?.command.name).toBe("tokens.usage");
    expect(r?.error).toMatch(/^tokens\.usage: invalid query: "name": /);
    expect(checkQuery("GET", url("/api/canvas/shot?w=1280&h=big"))?.error).toMatch(/"h": /);
  });

  it("passes a valid query, an undescribed path and a path that does not decode", () => {
    expect(checkQuery("GET", url("/api/tokens/usage?name=--brand"))).toBeUndefined();
    expect(checkQuery("GET", url("/api/not-a-command?x=1"))).toBeUndefined();
    expect(checkQuery("GET", url("/api/%E0%A4%A"))).toBeUndefined();
  });

  it("checks HEAD as the read it is and leaves writes alone", () => {
    expect(checkQuery("HEAD", url("/api/tokens/usage"))).toBeDefined();
    expect(checkQuery("POST", url("/api/tokens/usage"))).toBeUndefined();
  });

  it("reads an empty value as no value, as the handlers do (`theme=` is no theme)", () => {
    expect(checkQuery("GET", url("/api/canvas/shot?w=1280&h=800&theme=&branch=&cache="))).toBeUndefined();
    // An empty required value is still missing.
    expect(checkQuery("GET", url("/api/tokens/usage?name="))).toBeDefined();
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
    const r = await send(port, "/api/tokens/usage");
    expect(r.status).toBe(400);
    const body = JSON.parse(r.body) as { ok: boolean; error: string; reason: string };
    expect(body).toMatchObject({ ok: false, reason: "invalid-request" });
    expect(body.error).toMatch(/^tokens\.usage: invalid query/);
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
    const r = await send(port, "/api/tokens/usage", { method: "HEAD" });
    expect(r.status).toBe(400);
    expect(r.body).toBe("");
    expect(seen).toEqual([]);
  });
});
