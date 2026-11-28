import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { connect } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { TOKEN_HEADER } from "./guard.js";
import { readJsonBody, sendJson } from "./http.js";
import { createDaemonListener, type NodeHandler } from "./router.js";

const TOKEN = "t".repeat(48);
let server: Server | undefined;

afterEach(async () => {
  await new Promise<void>((ok) => (server ? server.close(() => ok()) : ok()));
  server = undefined;
});

async function start(handle: NodeHandler): Promise<number> {
  let port = -1;
  server = createServer(createDaemonListener({ token: TOKEN, port: () => port, handle }));
  await new Promise<void>((ok) => server!.listen(0, "127.0.0.1", ok));
  port = (server.address() as AddressInfo).port;
  return port;
}

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function send(port: number, opts: { method?: string; path?: string; headers?: Record<string, string>; body?: string }): Promise<Reply> {
  return new Promise((ok, fail) => {
    const req = request(
      { host: "127.0.0.1", port, method: opts.method ?? "GET", path: opts.path ?? "/api/x", headers: { host: `127.0.0.1:${port}`, ...opts.headers } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => ok({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
      },
    );
    req.on("error", fail);
    if (opts.body !== undefined) {
      // Two writes, the second splitting a multi-byte character: the handler must still get it whole.
      const buf = Buffer.from(opts.body, "utf8");
      const cut = Math.max(1, buf.length - 1);
      req.write(buf.subarray(0, cut));
      setTimeout(() => req.end(buf.subarray(cut)), 10);
    } else req.end();
  });
}

const echo: NodeHandler = (req, res) => {
  if (req.method === "GET" || req.method === "HEAD") return sendJson(res, 200, { method: req.method, url: req.url });
  void readJsonBody(req, { maxBytes: 1_000 }).then((body) => sendJson(res, 200, { body }));
};

describe("daemon router (#11)", () => {
  it("hands a guarded request to the mounted handler, which answers on the Node response", async () => {
    const port = await start(echo);
    const r = await send(port, { path: "/api/x?a=1" });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ method: "GET", url: "/api/x?a=1" });
    expect(r.headers["content-type"]).toBe("application/json; charset=utf-8");
  });

  it("leaves the request body to the handler, read whole even when a character is split across chunks", async () => {
    const port = await start(echo);
    const r = await send(port, { method: "POST", headers: { "content-type": "application/json", [TOKEN_HEADER]: TOKEN }, body: JSON.stringify({ text: "café 🎨" }) });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ body: { text: "café 🎨" } });
  });

  it("answers HEAD through the handler without a body", async () => {
    const port = await start(echo);
    const r = await send(port, { method: "HEAD" });
    expect(r.status).toBe(200);
    expect(r.body).toBe("");
  });

  describe("the session guard is the one middleware", () => {
    it("refuses a foreign Host before any handler runs", async () => {
      let ran = false;
      const port = await start((req, res) => {
        ran = true;
        echo(req, res);
      });
      const r = await send(port, { headers: { host: "evil.example:80" } });
      expect(r.status).toBe(403);
      expect(JSON.parse(r.body).error).toMatch(/unknown Host/);
      expect(r.headers["content-type"]).toBe("application/json; charset=utf-8");
      expect(r.headers["cache-control"]).toBe("no-store");
      expect(ran).toBe(false);
    });

    it("refuses a mutation with neither Origin nor token (403) and one that is not JSON (415)", async () => {
      const port = await start(echo);
      const noToken = await send(port, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      expect(noToken.status).toBe(403);
      const notJson = await send(port, { method: "POST", headers: { "content-type": "text/plain", [TOKEN_HEADER]: TOKEN }, body: "{}" });
      expect(notJson.status).toBe(415);
    });

    it("lets a same-origin mutation through without the token", async () => {
      const port = await start(echo);
      const r = await send(port, { method: "PUT", headers: { "content-type": "application/json", origin: `http://localhost:${port}` }, body: "{}" });
      expect(r.status).toBe(200);
    });

    it("refuses a request with no Host header the way it refuses an unknown Host", async () => {
      const port = await start(echo);
      const raw = await new Promise<string>((ok, fail) => {
        const socket = connect(port, "127.0.0.1", () => socket.write("GET /api/x HTTP/1.0\r\n\r\n"));
        let got = "";
        socket.on("data", (c) => (got += c.toString("utf8")));
        socket.on("end", () => ok(got));
        socket.on("error", fail);
      });
      expect(raw).toMatch(/^HTTP\/1\.[01] 403/);
      expect(raw).toMatch(/unknown Host/);
    });
  });

  it("answers a handler that throws with a JSON 500 instead of crashing the server", async () => {
    const port = await start(() => {
      throw new Error("boom");
    });
    const r = await send(port, {});
    expect(r.status).toBe(500);
    expect(JSON.parse(r.body)).toEqual({ error: "boom" });
    const again = await send(port, {});
    expect(again.status).toBe(500);
  });
});
