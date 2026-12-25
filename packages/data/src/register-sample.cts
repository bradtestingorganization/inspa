/**
 * Preloaded (`--require`) into a dev server Inspa starts for an app that loads data on the server. While sample data is
 * on (`$INSPA_SAMPLE_DATA/on` is there) what the server asks others for is answered from it, its `fetch` and its
 * `http(s).request` alike (axios, Stripe's library), and nothing reaches a real backend. While it is off, requests go out as always, and
 * one that fails is noted in `server.log` so the page can offer sample data. Nothing is loaded until it is needed: this
 * runs in every process the dev server starts.
 *
 * With a stand-in database (`$INSPA_STAND_IN_DATABASE`, the file that says where it is) the drivers that reach Postgres over
 * the web (Neon, Vercel), and PlanetScale's for MySQL, are brought to it too, on or off.
 */
import crypto = require("node:crypto");
import fs = require("node:fs");
import http = require("node:http");
import https = require("node:https");
import net = require("node:net");
import nodeModule = require("node:module");
import path = require("node:path");
import url = require("node:url");

type Fetch = typeof globalThis.fetch;
interface Answer {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}
interface EdgeOptions {
  extend?: (world: typeof globalThis) => typeof globalThis;
}
interface Answering {
  serviceAnswer: (method: string, url: URL, now: number) => Answer | undefined;
  sampleRedis: () => (path: string, body: unknown, base64: boolean) => unknown;
  dataCall: (method: string, url: URL, origin: null, accept: string, known: readonly string[]) => "data" | "drop" | "pass";
  createSampleReader: (
    dir: string,
  ) => () => { sample: { answer(r: { method: string; url: string; body?: string; accept?: string }, s: Map<string, never>): Answer } } | null;
}

const dir = process.env.INSPA_SAMPLE_DATA;
const database = process.env.INSPA_STAND_IN_DATABASE;
const MARK = Symbol.for("inspa.sample-data");
const g = globalThis as unknown as Record<symbol, boolean> & { fetch: Fetch; WebSocket?: unknown };

const LOCAL = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[?::1\]?)$/;
/** The app's own server, asked by itself: its answer is the app's, made from what is sampled further on. */
const own = (u: URL): boolean => LOCAL.test(u.hostname) && u.port === (process.env.PORT ?? "");

if (dir && typeof g.fetch === "function" && !g[MARK]) {
  g[MARK] = true;
  const real = g.fetch;
  const log = path.join(dir, "server.log");
  const session = new Map<string, never>();
  const isOn = () => fs.existsSync(path.join(dir, "on"));
  let answering: Promise<{
    sampleRedis: Answering["sampleRedis"];
    dataCall: Answering["dataCall"];
    serviceAnswer: Answering["serviceAnswer"];
    read: ReturnType<Answering["createSampleReader"]>;
  }> | null = null;
  const note = (kind: "failed" | "used", target: string) => {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const old = fs.statSync(log, { throwIfNoEntry: false });
      const line = `${JSON.stringify({ t: Date.now(), kind, path: new URL(target).pathname })}\n`;
      if (old && old.size > 200_000) fs.writeFileSync(log, line);
      else fs.appendFileSync(log, line);
    } catch {
      // Only the offer is lost.
    }
  };
  const load = () =>
    (answering ??= (import(url.pathToFileURL(path.join(__dirname, "sample", "index.js")).href) as Promise<Answering>).then((m) => ({
      sampleRedis: m.sampleRedis,
      dataCall: m.dataCall,
      serviceAnswer: m.serviceAnswer,
      read: m.createSampleReader(dir),
    })));
  const answer = async (method: string, target: string, body: string | undefined, accept: string): Promise<Answer> => {
    const { read } = await load();
    note("used", target);
    return (
      read()?.sample.answer({ method, url: target, accept, ...(body === undefined ? {} : { body }) }, session) ?? {
        status: 503,
        body: { error: "No sample data" },
      }
    );
  };

  let redis: ReturnType<Awaited<ReturnType<typeof load>>["sampleRedis"]> | undefined;
  /** Clerk's keys are made up: its service is never asked, on or off. */
  const clerk = process.env.INSPA_STAND_IN_CLERK;
  /** `fetch` of one of Next's worlds: its own classes, so the app's `instanceof` holds. */
  const sampled = (real: Fetch, { Response, Request, Headers }: Pick<typeof globalThis, "Response" | "Request" | "Headers">): Fetch =>
    async function fetch(input: Parameters<Fetch>[0], init?: Parameters<Fetch>[1]): Promise<Response> {
      const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (!/^https?:/.test(target)) return real(input, init);
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      if (database && headers.has("neon-connection-string"))
        return neonOverHttp(headers, String(init?.body ?? (input instanceof Request ? await input.clone().text() : "")));
      if (database && target.includes("/psdb.v1alpha1.Database/"))
        return new Response(await askDatabase(String(init?.body ?? (input instanceof Request ? await input.clone().text() : ""))), {
          headers: { "content-type": "application/json" },
        });
      // Redis over the web, at the address Inspa makes up for an app without one.
      if (target.startsWith("https://stand-in.upstash.io")) {
        redis ??= (await load()).sampleRedis();
        const said = String(init?.body ?? (input instanceof Request ? await input.clone().text() : ""));
        return Response.json(redis(new URL(target).pathname, said ? JSON.parse(said) : null, headers.get("upstash-encoding") === "base64"));
      }
      // Clerk 4 asks for the keys where the page was told Clerk is.
      if (clerk && target.endsWith("/__inspa/clerk/.well-known/jwks.json")) return Response.json(JSON.parse(fs.readFileSync(clerk, "utf8")).jwks);
      if (clerk && /^https:\/\/api\.clerk\.(?:com|dev)\//.test(target)) {
        const at = new URL(target);
        if (at.pathname.endsWith("/jwks")) return Response.json(JSON.parse(fs.readFileSync(clerk, "utf8")).jwks);
        const a = (await load()).serviceAnswer("GET", at, Date.now());
        return Response.json(a?.body ?? null, { status: a?.status ?? 200 });
      }
      const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      if (isOn() && !own(new URL(target))) {
        const { dataCall } = await load();
        const accept = headers.get("accept") ?? "";
        const kind = dataCall(method, new URL(target), null, accept, []);
        if (kind === "drop") return new Response(null, { status: 204 });
        if (kind === "data") {
          const body = method === "GET" || method === "HEAD" ? undefined : await new Request(input, init).text();
          const a = await answer(method, target, body, accept);
          return a.status === 204
            ? new Response(null, { status: 204 })
            : Response.json(a.body ?? null, { status: a.status, ...(a.headers ? { headers: a.headers } : {}) });
        }
        return real(input, init);
      }
      try {
        const res = await real(input, init);
        if (res.status >= 500 || (res.status === 401 && process.env.INSPA_STAND_IN_SETTINGS)) note("failed", target);
        return res;
      } catch (e) {
        if ((e as Error).name !== "AbortError") note("failed", target);
        throw e;
      }
    };
  g.fetch = sampled(real, globalThis);
  // Next's middleware runs in a world of its own, with its own fetch.
  const modules = nodeModule as unknown as { _load: (request: string, ...rest: unknown[]) => unknown };
  const loadModule = modules._load;
  modules._load = function (this: unknown, request: string, ...rest: unknown[]) {
    const got = loadModule.call(this, request, ...rest) as { EdgeRuntime?: new (o?: EdgeOptions) => object };
    if (!request.endsWith("/compiled/edge-runtime") || typeof got.EdgeRuntime !== "function") return got;
    const Real = got.EdgeRuntime;
    return {
      ...got,
      EdgeRuntime: class extends Real {
        constructor(o: EdgeOptions = {}) {
          super({
            ...o,
            extend: (world) => {
              if (typeof world.fetch === "function") world.fetch = sampled(world.fetch, world);
              return o.extend ? o.extend(world) : world;
            },
          });
        }
      },
    };
  };

  // ---- http.request and https.request: sent to a small server in this process that gives the sample answer ----

  const listen = net.Server.prototype.listen;
  let answers: Promise<number> | null = null;
  const answerPort = () =>
    (answers ??= new Promise<number>((ok, no) => {
      const server = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          const target = String(req.headers["x-inspa-for"]);
          const method = req.method ?? "GET";
          load()
            .then(({ dataCall }) =>
              dataCall(method, new URL(target), null, "", []) === "drop"
                ? { status: 204, body: null }
                : answer(method, target, chunks.length ? Buffer.concat(chunks).toString() : undefined, String(req.headers.accept ?? "")),
            )
            .catch((): Answer => ({ status: 500, body: { error: "No sample data" } }))
            .then((a) => {
              res.writeHead(a.status, { ...a.headers, "content-type": "application/json" });
              res.end(a.status === 204 ? undefined : JSON.stringify(a.body ?? null));
            });
        });
      });
      server.on("upgrade", (req, socket) => bridgeSocket(req, socket as net.Socket));
      server.once("error", no);
      (listen as (...a: unknown[]) => net.Server).call(server, 0, "127.0.0.1", () => {
        server.unref();
        ok((server.address() as net.AddressInfo).port);
      });
    }));

  const wrap = (mod: typeof http | typeof https, scheme: string) => {
    const realRequest = mod.request;
    const request = function (this: unknown, ...args: unknown[]) {
      const first = args[0];
      const at = typeof first === "string" ? new URL(first) : first instanceof URL ? first : null;
      const opts = { ...((at ? args[1] : first) as http.RequestOptions | undefined) };
      const done = args.find((a) => typeof a === "function") as ((r: http.IncomingMessage) => void) | undefined;
      // Sent through a proxy of the person's own, the way older axios does: the address is all in the path.
      const through = /^https?:\/\//.test(String(opts.path)) && URL.canParse(String(opts.path)) ? new URL(String(opts.path)) : null;
      const host = (through?.hostname ?? String(at?.hostname ?? opts.hostname ?? opts.host ?? "localhost")).replace(/:\d+$/, "");
      const target = through?.href ?? at?.href ?? `${scheme}//${host}${opts.port ? `:${opts.port}` : ""}${opts.path ?? "/"}`;
      // `ws`, as the Neon and Vercel pools use it.
      if (database && port !== 0 && /^\/v2(?:\?address=|$)/.test(String(opts.path ?? (at ? at.pathname + at.search : "")))) {
        const { agent: _g, host: _n, hostname: _m, createConnection: _c, servername: _s, ...ws } = opts as Record<string, unknown>;
        return realHttp({ ...ws, protocol: "http:", hostname: "127.0.0.1", port, path: "/v2" }, done);
      }
      const pass = LOCAL.test(host) || opts.socketPath || !URL.canParse(target) || !isOn() || port === 0 || isFile(target);
      if (pass) {
        const req = (realRequest as (...a: unknown[]) => http.ClientRequest).apply(this, args);
        if (!LOCAL.test(host) && !opts.socketPath) {
          req.once("error", () => note("failed", target));
          req.once("response", (r) => (r.statusCode ?? 0) >= 500 && note("failed", target));
          if (process.env.INSPA_STAND_IN_SETTINGS) req.once("response", (r) => r.statusCode === 401 && note("failed", target));
        }
        return req;
      }
      const { agent: _a, host: _h, protocol: _p, ...rest } = opts;
      const headers = Array.isArray(rest.headers) ? {} : { ...(rest.headers as http.OutgoingHttpHeaders) };
      const sent = realHttp(
        {
          ...rest,
          headers: { ...headers, "x-inspa-for": target },
          protocol: "http:",
          hostname: "127.0.0.1",
          port,
          path: "/",
          ...(at ? { method: opts.method ?? "GET" } : {}),
        },
        done,
      );
      // Stripe's library sends once the connection is safe, which this one never says.
      if (scheme === "https:") sent.once("socket", (s) => s.connecting && s.once("connect", () => s.emit("secureConnect")));
      return sent;
    };
    mod.request = request as typeof mod.request;
    mod.get = ((...args: unknown[]) => {
      const req = (request as (...a: unknown[]) => http.ClientRequest)(...args);
      req.end();
      return req;
    }) as typeof mod.get;
  };
  const isFile = (t: string) =>
    /\.(?:m?js|css|woff2?|ttf|png|jpe?g|svg|tgz|wasm|node)$/.test(new URL(t).pathname) ||
    /(?:fonts\.(?:googleapis|gstatic)\.com|registry\.|npmjs\.org|github(?:usercontent)?\.com|nextjs\.org|vercel\.com)/.test(new URL(t).hostname);
  const realHttp = http.request;
  // Asked for once, ahead: `request` has to answer at once.
  let port = 0;
  /** Only the app's own server needs one, not every tool it runs. */
  const ready = () =>
    void answerPort().then(
      (p) => (port = p),
      () => undefined,
    );
  net.Server.prototype.listen = function (this: net.Server, ...args: unknown[]) {
    if (!answers) ready();
    return (listen as (...a: unknown[]) => net.Server).apply(this, args);
  } as typeof listen;
  wrap(http, "http:");
  wrap(https, "https:");
  nodeModule.syncBuiltinESMExports();
}

// ---- Postgres over the web ----

interface Where {
  port: number;
  http: number;
  key: string;
}
const where = (): Where => JSON.parse(fs.readFileSync(database!, "utf8")) as Where;

/** The stand-in database's own address on the web. */
function askDatabase(said: string): Promise<string> {
  const { http: port, key } = where();
  return new Promise((ok, no) => {
    const req = http.request({ host: "127.0.0.1", port, method: "POST", headers: { "x-stand-in": key } }, (r) => {
      let text = "";
      r.on("data", (c) => (text += c));
      r.on("end", () => ok(text));
    });
    req.on("error", no);
    req.end(said);
  });
}
/** Neon's one-request queries: `{ query, params }`, or a list of them. */
async function neonOverHttp(headers: Headers, body: string): Promise<Response> {
  const raw = headers.get("neon-raw-text-output") === "true";
  const arrays = headers.get("neon-array-mode") === "true";
  const run = async (q: { query: string; params?: unknown[] }) => {
    const res = await askDatabase(JSON.stringify({ sql: q.query, params: q.params ?? [], ...(raw ? { raw: true } : {}) }));
    const got = JSON.parse(res) as { rows: Record<string, unknown>[]; fields: { name: string; dataTypeID: number }[]; affected: number; error?: string };
    if (got.error) throw new Error(got.error);
    return {
      command: q.query.trim().split(/\s+/)[0]!.toUpperCase(),
      rowCount: got.rows.length || got.affected,
      fields: got.fields,
      rows: arrays ? got.rows.map((r) => got.fields.map((f) => r[f.name])) : got.rows,
      rowAsArray: arrays,
    };
  };
  try {
    const sent = JSON.parse(body) as { query: string; params?: unknown[]; queries?: { query: string; params?: unknown[] }[] };
    if (!sent.queries) return Response.json(await run(sent));
    const results = [];
    for (const q of sent.queries) results.push(await run(q));
    return Response.json({ results });
  } catch (e) {
    return Response.json({ message: (e as Error).message, code: "XX000" }, { status: 400 });
  }
}

/** What a driver says to Postgres, less the password it sends without being asked: the stand-in wants none. */
function withoutPassword(): (b: Buffer) => Buffer {
  let rest = Buffer.alloc(0);
  let started = false;
  return (b) => {
    rest = Buffer.concat([rest, b]);
    const out: Buffer[] = [];
    for (;;) {
      const at = started ? 1 : 0;
      if (rest.length < at + 4) break;
      const size = at + rest.readInt32BE(at);
      if (rest.length < size) break;
      if (!started || rest[0] !== 0x70) out.push(rest.subarray(0, size));
      started = true;
      rest = rest.subarray(size);
    }
    return Buffer.concat(out);
  };
}

/** One end of a WebSocket: the bytes in its messages go to the stand-in Postgres, and what that says comes back. */
function bridgeSocket(req: http.IncomingMessage, socket: net.Socket): void {
  const accept = crypto.createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
  const to = net.connect(where().port, "127.0.0.1", () =>
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`),
  );
  const end = () => (socket.destroy(), to.destroy());
  for (const s of [socket, to]) s.on("error", end).on("close", end);
  const frame = (kind: number, b: Buffer): Buffer => {
    const head = Buffer.alloc(b.length < 126 ? 2 : b.length < 65_536 ? 4 : 10);
    head[0] = 0x80 | kind;
    head[1] = b.length < 126 ? b.length : b.length < 65_536 ? 126 : 127;
    if (head.length === 4) head.writeUInt16BE(b.length, 2);
    if (head.length === 10) head.writeBigUInt64BE(BigInt(b.length), 2);
    return Buffer.concat([head, b]);
  };
  to.on("data", (b: Buffer) => socket.write(frame(2, b)));
  const said = withoutPassword();
  let rest = Buffer.alloc(0);
  socket.on("data", (b: Buffer) => {
    rest = Buffer.concat([rest, b]);
    while (rest.length >= 6) {
      const short = rest[1]! & 127;
      const at = short === 126 ? 4 : short === 127 ? 10 : 2;
      if (rest.length < at + 4) return;
      const size = short === 126 ? rest.readUInt16BE(2) : short === 127 ? Number(rest.readBigUInt64BE(2)) : short;
      if (rest.length < at + 4 + size) return;
      const mask = rest.subarray(at, at + 4);
      const data = Buffer.from(rest.subarray(at + 4, at + 4 + size).map((x, i) => x ^ mask[i % 4]!));
      const kind = rest[0]! & 15;
      rest = rest.subarray(at + 4 + size);
      if (kind === 8) return void socket.end(frame(8, Buffer.alloc(0)));
      if (kind === 9) socket.write(frame(10, data));
      else if (kind < 3) to.write(said(data));
    }
  });
}

if (database && !g[Symbol.for("inspa.stand-in-database")]) {
  g[Symbol.for("inspa.stand-in-database")] = true;
  // Neon's and Vercel's pools speak Postgres through a WebSocket (`wss://…/v2?address=host:port`): the same words, on a plain socket.
  const Real = g.WebSocket as (new (u: string, p?: unknown) => EventTarget) | undefined;
  class Bridge extends EventTarget {
    binaryType = "arraybuffer";
    readyState = 0;
    url: string;
    #socket: net.Socket;
    #said = withoutPassword();
    constructor(target: string) {
      super();
      this.url = target;
      this.#socket = net.connect(where().port, "127.0.0.1");
      this.#socket.on("connect", () => {
        this.readyState = 1;
        this.dispatchEvent(new Event("open"));
      });
      this.#socket.on("data", (b: Buffer) =>
        this.dispatchEvent(new MessageEvent("message", { data: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) })),
      );
      this.#socket.on("error", () => this.dispatchEvent(new Event("error")));
      this.#socket.on("close", () => {
        this.readyState = 3;
        this.dispatchEvent(new Event("close"));
      });
    }
    send(data: Uint8Array | ArrayBuffer | string) {
      this.#socket.write(
        this.#said(
          typeof data === "string"
            ? Buffer.from(data)
            : ArrayBuffer.isView(data)
              ? Buffer.from(data.buffer, data.byteOffset, data.byteLength)
              : Buffer.from(data),
        ),
      );
    }
    close() {
      this.readyState = 2;
      this.#socket.end();
    }
  }
  const Either = function (this: unknown, target: string | URL, protocols?: unknown) {
    if (/\/v2(?:\?address=|$)/.test(String(target))) return new Bridge(String(target));
    if (!Real) throw new Error("WebSocket is not available");
    return new Real(String(target), protocols);
  };
  Object.assign(Either, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
  if (Real) (Either as unknown as { prototype: unknown }).prototype = (Real as unknown as { prototype: unknown }).prototype;
  g.WebSocket = Either;
}
