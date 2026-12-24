/**
 * Sample data in the proxy: the app's own requests answered with made-up data, with no change to the app.
 *
 * The page gets a small script before any of its own (`script()`, added to the early one). While sample data is off it
 * watches the page's data requests and tells the editor when they fail, so the page can offer to be filled. While it is
 * on, every data request of the page, to any address, goes to `POST /__inspa/sample` here instead of out: writes too, so
 * a real backend never hears of it. A write that reaches the proxy another way (a plain form, a worker) is answered here.
 *
 *   POST /__inspa/sample?m=<method>&u=<address>&c=<page load>&s=<empty|few|lots|is-…>   the answer
 *   POST /__inspa/sample/saw?p=<page>         what a page's requests did, also from the ones only photographed for the canvas
 *   ANY  /__inspa/sample/failed?s=<status>   that status, for a request of a page held in a failed state
 *   GET  /__inspa/sample/server?since=<ms>    what the dev server's own requests did since: { failed, used } paths
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import {
  createSampleReader,
  dataCall,
  readAppForSample,
  readSampleModel,
  sampleAsk,
  sampleDirOf,
  sampleOn,
  samplePaths,
  type SampleSession,
  writeSampleModel,
} from "@inspa/data/node";
import { rendersOnServer } from "../data-env.js";
import { readBody } from "../http.js";

const ANSWER = "/__inspa/sample";
const SERVER = "/__inspa/sample/server";
const SAW = "/__inspa/sample/saw";
const FAILED = "/__inspa/sample/failed";
const MAX_BODY = 20 * 1024 * 1024;

/** What each page's requests did at its last load, by path: `/api/fixtures/sample` tells the editor. Kept beside the pages' pictures, as those are. */
const saw = new Map<string, Record<string, unknown>>();
const sawFile = (root: string) => path.join(root, ".inspa", "cache", "sample-pages.json");
export function sampleReports(root: string): Record<string, unknown> {
  let pages = saw.get(root);
  if (!pages) {
    try {
      pages = JSON.parse(readFileSync(sawFile(root), "utf8")) as Record<string, unknown>;
    } catch {
      pages = {};
    }
    saw.set(root, pages);
  }
  return pages;
}
function keepReport(root: string, page: string, report: unknown): void {
  const pages = sampleReports(root);
  if (Object.keys(pages).length > 500 || JSON.stringify(pages[page]) === JSON.stringify(report)) return;
  pages[page] = report;
  mkdirSync(path.dirname(sawFile(root)), { recursive: true });
  writeFileSync(sawFile(root), JSON.stringify(pages));
}

export interface SampleHandler {
  /** The page's script for this load, or nothing. */
  script(): string;
  /** Answer one of this module's own addresses. */
  serve(req: IncomingMessage, res: ServerResponse): boolean;
  /** While sample data is on, answer a write that would have gone to the app's server; false for anything else. */
  hold(req: IncomingMessage, res: ServerResponse, url: string): boolean;
}

export function createSampleHandler(root: string | undefined): SampleHandler {
  const none: SampleHandler = { script: () => "", serve: () => false, hold: () => false };
  if (!root) return none;
  const dir = sampleDirOf(root);
  const read = createSampleReader(dir);
  const onServer = rendersOnServer(root);
  /** What each page load changed, so a customer it added is in its list. */
  const sessions = new Map<string, SampleSession>();
  const sessionOf = (id: string): SampleSession => {
    const s = sessions.get(id) ?? new Map();
    sessions.delete(id);
    sessions.set(id, s);
    if (sessions.size > 100) sessions.delete(sessions.keys().next().value!);
    return s;
  };

  // A request the app has gained since its code was read (the agent added a page): read it again, at most once a minute.
  let readAt = 0;
  const learn = async (): Promise<boolean> => {
    if (Date.now() - readAt < 60_000) return false;
    readAt = Date.now();
    writeSampleModel(dir, await readAppForSample(root, readSampleModel(dir)));
    return true;
  };

  const reply = async (req: IncomingMessage, res: ServerResponse, method: string, url: string, session: string, state: string | null): Promise<void> => {
    try {
      const body = await readBody(req, { maxBytes: MAX_BODY });
      const ask = () => read()?.sample.answer({ method, url, body, ...sampleAsk(state) }, sessionOf(session));
      let a = ask();
      if (a?.guessed && method === "GET" && (await learn().catch(() => false))) a = ask();
      a ??= { status: 503, body: { message: "No sample data yet" }, guessed: true };
      const text = a.status === 204 ? "" : JSON.stringify(a.body ?? null);
      res.writeHead(a.status, {
        "Cache-Control": "no-store",
        "x-inspa-sample": a.guessed ? "guessed" : "1",
        ...(a.status === 204 ? {} : { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(text) }),
      });
      res.end(text);
    } catch {
      if (!res.headersSent) res.writeHead(500, { "Cache-Control": "no-store" });
      res.end();
    }
  };

  return {
    script() {
      const on = sampleOn(dir);
      const cfg = { on, server: onServer, known: on ? samplePaths(read()?.model ?? null) : [] };
      return `try {\n  (${pageSample.toString()})(window, ${JSON.stringify(cfg).replace(/</g, "\\u003c")}, ${dataCall.toString()});\n} catch {}\n`;
    },
    serve(req, res) {
      const url = new URL(req.url ?? "/", "http://x");
      if (url.pathname === SERVER) {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(JSON.stringify(serverSince(dir, Number(url.searchParams.get("since")) || 0)));
        return true;
      }
      if (url.pathname === SAW && req.method === "POST") {
        readBody(req, { maxBytes: 100_000 })
          .then((text) => keepReport(root, url.searchParams.get("p") ?? "/", JSON.parse(text)))
          .catch(() => undefined)
          .finally(() => (res.writeHead(204, { "Cache-Control": "no-store" }), res.end()));
        return true;
      }
      if (url.pathname === FAILED) {
        const s = Number(url.searchParams.get("s"));
        res.writeHead(s >= 400 && s < 600 ? s : 500, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end('{"message":"Something went wrong"}');
        return true;
      }
      if (url.pathname !== ANSWER) return false;
      if (req.method !== "POST" || !sampleOn(dir)) {
        res.writeHead(404, { "Cache-Control": "no-store" });
        res.end();
        return true;
      }
      const q = url.searchParams;
      void reply(req, res, (q.get("m") ?? "GET").toUpperCase(), q.get("u") ?? "/", q.get("c") ?? "", q.get("s"));
      return true;
    },
    hold(req, res, url) {
      const method = req.method ?? "GET";
      if (method === "GET" || method === "HEAD" || method === "OPTIONS" || !sampleOn(dir)) return false;
      const at = new URL(url, "http://x");
      if (dataCall(method, at, at.origin, "", []) === "pass") return false;
      if (req.headers["sec-fetch-mode"] === "navigate") {
        // A plain form: the page it was on, as it was.
        req.resume();
        res.writeHead(303, { Location: req.headers.referer ?? "/", "Cache-Control": "no-store" });
        res.end();
        return true;
      }
      void reply(req, res, method, url, "server", null);
      return true;
    },
  };
}

/** What the dev server's own requests did since `since`, from `server.log`. */
function serverSince(dir: string, since: number): { failed: string[]; used: string[] } {
  const out = { failed: new Set<string>(), used: new Set<string>() };
  try {
    for (const line of readFileSync(path.join(dir, "server.log"), "utf8").trimEnd().split("\n").slice(-200)) {
      const e = JSON.parse(line) as { t: number; kind: "failed" | "used"; path: string };
      if (e.t >= since) out[e.kind].add(e.path);
    }
  } catch {
    // None yet.
  }
  return { failed: [...out.failed], used: [...out.used] };
}

/** What the page's script uses of the browser (this package has no DOM types). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the page's own window, whatever the app did to it
type Page = any;

/** Runs in the page, as source text, before the app's own scripts: nothing from outside itself. */
function pageSample(w: Page, cfg: { on: boolean; server: boolean; known: string[] }, kindOf: typeof dataCall): void {
  const here = w.location;
  const realFetch = w.fetch;
  const asked = new URLSearchParams(here.search);
  // The overlay holds the page's own `fetch` calls to its own address; everything else is held here, also while sample data is off.
  const hold = asked.has("__inspa_requests_match") ? null : asked.get("__inspa_requests");
  const state = (asked.get("__inspa_state") ?? "").replace("sample-", "");
  /** The status a page held in a failed state gets for its requests; 0 when it isn't. */
  const failure = (h: string | null) => (h === "error" ? 500 : h === "not-found" ? 404 : h === "no-access" ? 403 : 0);
  const load = Math.random().toString(36).slice(2);
  const report = { type: "inspa:sample", on: cfg.on, failed: [] as string[], used: [] as string[], ok: 0 };
  let page = here.pathname;
  /** An app that changes page by itself: what the last page asked for is not this one's. */
  const moved = () => {
    if (here.pathname === page) return;
    page = here.pathname;
    Object.assign(report, { failed: [], used: [], ok: 0 });
  };
  let timer = 0;
  /** Data requests still out: a page is only judged once they are back, and never once it is being left. */
  let out = 0;
  let left = false;
  w.addEventListener("pagehide", () => {
    left = true;
  });
  const tell = () => {
    clearTimeout(timer);
    if (out > 0 || left) return;
    timer = w.setTimeout(() => {
      if (w.parent !== w) w.parent.postMessage(report, "*");
      // A page shown loading or failing on purpose says nothing about the backend.
      if (!asked.has("__inspa_requests") && !asked.has("__inspa_state"))
        realFetch?.call(w, `/__inspa/sample/saw?p=${encodeURIComponent(page)}`, { method: "POST", body: JSON.stringify(report) }).catch(() => {});
    }, 150);
  };
  const saw = (list: "failed" | "used", url: URL) => {
    moved();
    if (!report[list].includes(url.pathname) && report[list].length < 50) report[list].push(url.pathname);
    tell();
  };
  const parse = (u: unknown): URL | null => {
    try {
      return new URL(String(u), w.document.baseURI);
    } catch {
      return null;
    }
  };
  const answerUrl = (method: string, url: URL) =>
    `${here.origin}/__inspa/sample?${new URLSearchParams({ m: method, u: url.href, c: load, s: asked.get("__inspa_state")?.startsWith("sample-") ? state : "" })}`;
  /** A server action or a router's own write: the app's server would pass it on, and only it knows the answer. It waits. */
  const waits = (method: string, url: URL, header: (n: string) => string | null) =>
    method !== "GET" && url.origin === here.origin && (!!header("next-action") || /\.data$/.test(url.pathname) || url.searchParams.has("_data"));
  /** Does this answer say the backend isn't there? A refusal (401, 403) or a plain "not found" is the app's own business. */
  const broken = (status: number, type: string, url: URL, accept: string) =>
    status >= 500 ||
    (/text\/html/.test(type) &&
      (status < 400 || status === 404 || status === 405) &&
      (/\/(?:api|graphql|trpc|v\d+)(?:\/|$)/.test(url.pathname) || /json/.test(accept))) ||
    (status === 404 && !/json/.test(type) && url.origin === here.origin);

  if (typeof realFetch === "function")
    w.fetch = function fetch(input: Page, init?: Page): Promise<Page> {
      const url = parse(input?.url ?? input);
      const method = String(init?.method ?? input?.method ?? "GET").toUpperCase();
      const headers = new w.Headers(init?.headers ?? input?.headers ?? {});
      const accept = headers.get("accept") ?? "";
      const kind = url ? kindOf(method, url, here.origin, accept, cfg.known) : "pass";
      if (!url || kind === "pass") return realFetch.call(w, input, init);
      if (!cfg.on && !(hold && kind === "data" && url.origin !== here.origin)) {
        const sent = realFetch.call(w, input, init);
        if (kind === "data" && method === "GET") {
          out++;
          sent
            .then(
              (r: Page) => {
                if (r.type === "opaque") return;
                if (broken(r.status, r.headers.get("content-type") ?? "", url, accept)) saw("failed", url);
                else if (r.ok) {
                  moved();
                  report.ok++;
                }
              },
              (e: Page) => void (e?.name !== "AbortError" && !(init?.signal ?? input?.signal)?.aborted && saw("failed", url)),
            )
            .finally(() => {
              out--;
              tell();
            });
        }
        return sent;
      }
      if (kind === "drop") return Promise.resolve(new w.Response(null, { status: 204 }));
      saw("used", url);
      const status = failure(hold);
      if (status)
        return Promise.resolve(new w.Response('{"message":"Something went wrong"}', { status, headers: { "content-type": "application/json" } }));
      if (hold === "network") return Promise.reject(new TypeError("Failed to fetch"));
      const signal = init?.signal ?? input?.signal;
      if (hold === "loading" || waits(method, url, (n) => headers.get(n)))
        return new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new w.DOMException("Aborted", "AbortError"))));
      const body = method === "GET" || method === "HEAD" ? Promise.resolve("") : new w.Request(input, init).text();
      return body.then((text: string) => realFetch.call(w, answerUrl(method, url), { method: "POST", body: text, ...(signal ? { signal } : {}) }));
    };

  const X = w.XMLHttpRequest?.prototype;
  if (X) {
    const { open, send, setRequestHeader } = X;
    X.open = function (method: string, target: unknown, ...rest: unknown[]) {
      this.__inspa = { method: String(method).toUpperCase(), url: parse(target), accept: "", rest };
      return open.call(this, method, target, ...(rest.length ? rest : [true]));
    };
    X.setRequestHeader = function (name: string, value: string) {
      if (this.__inspa) {
        (this.__inspa.headers ??= []).push([name, value]);
        if (name.toLowerCase() === "accept") this.__inspa.accept = value;
      }
      return setRequestHeader.call(this, name, value);
    };
    X.send = function (body: unknown) {
      const r = this.__inspa;
      const kind = r?.url ? kindOf(r.method, r.url, here.origin, r.accept, cfg.known) : "pass";
      if (kind === "pass") return send.call(this, body);
      if (!cfg.on && !(hold && kind === "data")) {
        if (kind === "data" && r.method === "GET") {
          let stopped = false;
          out++;
          this.addEventListener("abort", () => {
            stopped = true;
          });
          this.addEventListener("loadend", () => {
            out--;
            if (stopped) return tell();
            if (this.status === 0 || broken(this.status, this.getResponseHeader("content-type") ?? "", r.url, r.accept)) saw("failed", r.url);
            else if (this.status < 400) {
              moved();
              report.ok++;
            }
            tell();
          });
        }
        return send.call(this, body);
      }
      if (kind === "data") saw("used", r.url);
      if (hold === "loading") return undefined;
      const { responseType, timeout } = this;
      const to = hold === "network" || failure(hold) ? `${here.origin}/__inspa/sample/failed?s=${failure(hold) || 500}` : answerUrl(r.method, r.url);
      open.call(this, "POST", to, r.rest[0] ?? true);
      this.withCredentials = false;
      if (r.rest[0] !== false) {
        this.responseType = responseType;
        this.timeout = timeout;
      }
      for (const [n, v] of r.headers ?? []) if (/^(?:accept|content-type)$/i.test(n)) setRequestHeader.call(this, n, v);
      return send.call(
        this,
        typeof body === "string" || body == null
          ? body
          : body instanceof w.FormData
            ? JSON.stringify(Object.fromEntries(body as Iterable<[string, unknown]>))
            : body,
      );
    };
  }

  if (cfg.on) {
    const other = (u: unknown) => {
      const url = parse(u);
      return !!url && url.host !== here.host;
    };
    if (w.navigator.sendBeacon) w.navigator.sendBeacon = () => true;
    // A live connection to a backend stays closed; the dev server's own (hot reload) opens as always.
    const quiet = (Real: Page, keep: (u: unknown, p: unknown) => boolean) => {
      if (!Real) return Real;
      const Quiet: Page = function (this: Page, u: unknown, p?: unknown) {
        if (keep(u, p)) return p === undefined ? new Real(u) : new Real(u, p);
        return Object.assign(new w.EventTarget(), { url: String(u), readyState: 0, send() {}, close() {} });
      };
      Quiet.prototype = Real.prototype;
      return Object.assign(Quiet, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
    };
    w.WebSocket = quiet(w.WebSocket, (u, p) => !other(u) || /vite/.test(String(p)) || /webpack|hmr|sockjs|parcel/.test(String(u)));
    w.EventSource = quiet(w.EventSource, (u) => !other(u));
    w.addEventListener("submit", (e: Page) => {
      const f = e.target;
      if (!e.defaultPrevented && String(f?.method).toLowerCase() === "post") e.preventDefault();
    });
    w.HTMLFormElement.prototype.submit = () => {};
  }
  // A page that asks for nothing says so too: its header had the last page's word.
  w.addEventListener("load", () => w.setTimeout(tell, 600));
  w.addEventListener("popstate", () =>
    w.setTimeout(() => {
      moved();
      tell();
    }, 300),
  );
  if (cfg.server)
    w.addEventListener("load", () => {
      const since = Math.floor(w.performance.timeOrigin) - 50;
      realFetch
        .call(w, `/__inspa/sample/server?since=${since}`)
        .then((r: Page) => r.json())
        .then((s: { failed: string[]; used: string[] }) => {
          for (const k of ["failed", "used"] as const) for (const p of s[k]) saw(k, new URL(p, here.href));
        })
        .catch(() => {});
    });
}
