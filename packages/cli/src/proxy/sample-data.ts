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
  clerkFrontend,
  createSampleReader,
  dataCall,
  refreshSampleModel,
  sampleAsk,
  sampleDirOf,
  sampleOn,
  samplePaths,
  type SampleSession,
} from "@inspa/data/node";
import { rendersOnServer } from "../data-env.js";
import { readBody } from "../http.js";
import { FIREBASE_PATH, firebaseServer } from "../stand-in/firebase.js";
import { CLERK_PATH, clerkHandshake, clerkHost, clerkToken } from "../stand-in/clerk.js";
import { standInDirOf, standInNote } from "../stand-in/index.js";
import { SIGN_IN_PAGE, signInOf } from "../stand-in/sign-in.js";

const ANSWER = "/__inspa/sample";
const SERVER = "/__inspa/sample/server";
const SAW = "/__inspa/sample/saw";
const FAILED = "/__inspa/sample/failed";
const MAX_BODY = 20 * 1024 * 1024;

type Reports = Record<string, unknown>;
/**
 * What each page's requests did at its last load, by path: `/api/fixtures/sample` tells the editor. Kept beside the pages'
 * pictures, as those are, and like those for sample data on and off apart: turned off again, a page whose picture is still
 * there isn't opened, and says nothing new.
 */
const saw = new Map<string, { on: Reports; off: Reports }>();
const sawFile = (root: string) => path.join(root, ".inspa", "cache", "sample-pages.json");
function kept(root: string): { on: Reports; off: Reports } {
  let pages = saw.get(root);
  if (!pages) {
    let had: Partial<{ on: Reports; off: Reports }> = {};
    try {
      had = JSON.parse(readFileSync(sawFile(root), "utf8")) as typeof had;
    } catch {
      // None yet.
    }
    pages = { on: had.on ?? {}, off: had.off ?? {} };
    saw.set(root, pages);
  }
  return pages;
}
export const sampleReports = (root: string, on: boolean): Reports => kept(root)[on ? "on" : "off"];
function keepReport(root: string, page: string, report: Record<string, unknown>): void {
  const pages = sampleReports(root, report.on === true);
  if (Object.keys(pages).length > 500 || JSON.stringify(pages[page]) === JSON.stringify(report)) return;
  pages[page] = report;
  try {
    mkdirSync(path.dirname(sawFile(root)), { recursive: true });
    writeFileSync(sawFile(root), JSON.stringify(kept(root)));
  } catch {
    // A folder that can't be written to: known until Inspa closes, and the page still gets its answer.
  }
}

export interface SampleHandler {
  /** What the app's server said to a page: one it sent to sign in, or broke on, says nothing itself. */
  answered(url: string, status: number, location: string | undefined): void;
  /** The page's script for this load, or nothing. */
  script(): string;
  /** Answer one of this module's own addresses. */
  serve(req: IncomingMessage, res: ServerResponse): boolean;
  /** While sample data is on, answer a write that would have gone to the app's server; false for anything else. */
  hold(req: IncomingMessage, res: ServerResponse, url: string): boolean;
  /** The `cookie` a request goes on with: the sample person's session is in it, but for a page that signs people in. Null to leave it as it is. */
  cookie(req: IncomingMessage, url: string): string | null;
  /** While sample data is on, and for a little after: the app's server keeps no answer from the other time. */
  fresh(): boolean;
}

export function createSampleHandler(root: string | undefined): SampleHandler {
  const none: SampleHandler = { script: () => "", serve: () => false, hold: () => false, cookie: () => null, fresh: () => false, answered: () => {} };
  if (!root) return none;
  const dir = sampleDirOf(root);
  const read = createSampleReader(dir);
  const onServer = rendersOnServer(root);
  /** The app's own server keeps its data in the stand-in database: what a page writes to it stays there. */
  const ownDatabase = () => {
    const database = onServer && standInNote(root)?.database;
    return !!database && database !== "firebase";
  };
  const firebase = firebaseServer(standInDirOf(root));
  let lastOn = 0;
  const isOn = () => {
    const on = sampleOn(dir);
    if (on) lastOn = Date.now();
    return on;
  };
  const clerk = () => clerkHost(standInDirOf(root));
  /** Clerk's script, and what it asks (`@inspa/data`'s `clerk.ts`): the app has no keys of its own. */
  const serveClerk = (req: IncomingMessage, res: ServerResponse, url: URL): void => {
    const at = url.pathname.slice(CLERK_PATH.length);
    req.resume();
    if (at.startsWith("/npm/")) return void res.writeHead(307, { Location: `https://cdn.jsdelivr.net${at}`, "Cache-Control": "no-store" }).end();
    const back = url.searchParams.get("redirect_url");
    if (at.endsWith("/handshake") && back && URL.canParse(back) && new URL(back).host === req.headers.host)
      return void res.writeHead(307, { Location: clerkHandshake(standInDirOf(root), back), "Cache-Control": "no-store" }).end();
    const token = isOn() && !SIGN_IN_PAGE.test(pageOf(req) ?? "/") ? clerkToken(standInDirOf(root), `http://${req.headers.host}`, signInOf(root)?.clerk) : null;
    const a = clerkFrontend(url.searchParams.get("_method") ?? req.method ?? "GET", at, token, Date.now(), url.searchParams.get("payer_type") ?? undefined);
    res.writeHead(a.status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify(a.body));
  };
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
    await refreshSampleModel(dir, root);
    return true;
  };

  const reply = async (req: IncomingMessage, res: ServerResponse, method: string, url: string, session: string, state: string | null): Promise<void> => {
    try {
      const body = await readBody(req, { maxBytes: MAX_BODY });
      // A page that signs people in is asked by nobody it knows.
      if (
        method === "GET" &&
        SIGN_IN_PAGE.test(pageOf(req) ?? "/") &&
        /\/(?:me|whoami|session|user|profile|account|current[-_]?user)\/?$/i.test(new URL(url, "http://x").pathname)
      ) {
        res.writeHead(401, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        return void res.end('{"message":"Not signed in"}');
      }
      const ask = () => read()?.sample.answer({ method, url, body, accept: String(req.headers.accept ?? ""), ...sampleAsk(state) }, sessionOf(session));
      let a = ask();
      if (a?.guessed && method === "GET" && (await learn().catch(() => false))) a = ask();
      a ??= { status: 503, body: { message: "No sample data yet" }, guessed: true };
      const text = a.status === 204 || method === "HEAD" ? "" : JSON.stringify(a.body ?? null);
      res.writeHead(a.status, {
        "Cache-Control": "no-store",
        ...a.headers,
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
      const on = isOn();
      const person = on ? signInOf(root) : null;
      const cfg = {
        on,
        clerk: clerk() ? [clerk()!, CLERK_PATH] : null,
        firebase: standInNote(root)?.database === "firebase" && (on || standInNote(root)?.firebase) ? FIREBASE_PATH : null,
        signIn: person,
        walls: SIGN_IN_PAGE.source,
        server: onServer,
        own: ownDatabase(),
        known: on ? samplePaths(read()?.model ?? null) : [],
      };
      return `try {\n  (${pageSample.toString()})(window, ${JSON.stringify(cfg).replace(/</g, "\\u003c")}, ${dataCall.toString()});\n} catch {}\n`;
    },
    serve(req, res) {
      const url = new URL(req.url ?? "/", "http://x");
      if (url.pathname.startsWith(`${CLERK_PATH}/`)) {
        serveClerk(req, res, url);
        return true;
      }
      if (url.pathname.startsWith(`${FIREBASE_PATH}/`)) {
        firebase(req, res, url);
        return true;
      }
      if (url.pathname === SERVER) {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(JSON.stringify(serverSince(dir, Number(url.searchParams.get("since")) || 0)));
        return true;
      }
      if (url.pathname === SAW && req.method === "POST") {
        readBody(req, { maxBytes: 100_000 })
          .then((text) => keepReport(root, url.searchParams.get("p") ?? "/", JSON.parse(text) as Record<string, unknown>))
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
    answered(url, status, location) {
      const at = new URL(url, "http://x").pathname;
      if (isOn()) return;
      const to = location && URL.canParse(location, "http://x") ? new URL(location, "http://x").pathname : null;
      const nothing = { type: "inspa:sample", on: false, failed: [] as string[], used: [], ok: 0 };
      if (status >= 500) keepReport(root, at, { ...nothing, failed: [at] });
      else if (to && status >= 300 && status < 400 && SIGN_IN_PAGE.test(to) && !SIGN_IN_PAGE.test(at)) keepReport(root, at, { ...nothing, wall: true });
    },
    fresh: () => isOn() || Date.now() - lastOn < 60_000,
    cookie(req, url) {
      const stood = clerk();
      const person = isOn() ? signInOf(root) : null;
      if (!person && !stood) return null;
      const page = req.headers["sec-fetch-mode"] === "navigate" || !req.headers.referer ? new URL(url, "http://x").pathname : pageOf(req);
      const mine =
        person && !SIGN_IN_PAGE.test(page ?? "/")
          ? { ...person.cookies, ...(stood ? { __session: clerkToken(standInDirOf(root), `http://${req.headers.host}`, signInOf(root)?.clerk) ?? "" } : {}) }
          : stood
            ? NO_ONE
            : {};
      const theirs = (req.headers.cookie ?? "")
        .split(/;\s*/)
        .filter((c) => c && !(c.split("=")[0]! in (person?.cookies ?? {})) && !(stood && /^__(?:session|client_uat|clerk|refresh)/.test(c)));
      return [...theirs, ...Object.entries(mine).map(([n, v]) => `${n}=${v}`)].join("; ");
    },
    hold(req, res, url) {
      const method = req.method ?? "GET";
      if (method === "GET" || method === "HEAD" || method === "OPTIONS" || !sampleOn(dir) || ownDatabase()) return false;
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

/** Clerk's cookies in a browser it has seen, with nobody signed in. */
const NO_ONE = { __clerk_db_jwt: "dvb_sample", __client_uat: "0" };

/** The page a request was made from. */
function pageOf(req: IncomingMessage): string | null {
  const from = req.headers.referer;
  return from && URL.canParse(from) ? new URL(from).pathname : null;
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

interface PageConfig {
  on: boolean;
  server: boolean;
  own: boolean;
  known: string[];
  /** The made-up Clerk instance's address, and where it is answered. */
  clerk: string[] | null;
  /** Where Firebase is answered, when the page is not to ask the real one. */
  firebase: string | null;
  /** The sample person's session (`stand-in/sign-in.ts`), or null. */
  signIn: { cookies: Record<string, string>; storage: Record<string, string> } | null;
  /** Pages that sign people in: nobody is signed in there. */
  walls: string;
}

/** Runs in the page, as source text, before the app's own scripts: nothing from outside itself. */
function pageSample(w: Page, cfg: PageConfig, kindOf: typeof dataCall): void {
  const here = w.location;
  const realFetch = w.fetch;
  const asked = new URLSearchParams(here.search);
  // The overlay holds the page's own `fetch` calls to its own address; everything else is held here, also while sample data is off.
  const hold = asked.has("__inspa_requests_match") ? null : asked.get("__inspa_requests");
  const state = (asked.get("__inspa_state") ?? "").replace("sample-", "");
  /** The status a page held in a failed state gets for its requests; 0 when it isn't. */
  const failure = (h: string | null) => (h === "error" ? 500 : h === "not-found" ? 404 : h === "no-access" ? 403 : 0);
  const load = Math.random().toString(36).slice(2);
  const report = { type: "inspa:sample", on: cfg.on, failed: [] as string[], used: [] as string[], ok: 0, wall: false, bare: false };
  /** The page it is on: behind the `#` in an app that keeps it there. */
  const at = (): string => (w.__INSPA_HASH__ && here.hash.startsWith("#/") ? here.hash.slice(1).split("?")[0] : here.pathname);
  let page = at();
  /** Asked for here, and sent on to a page that signs people in. */
  let first = at();
  const isWall = (at: string) => new RegExp(cfg.walls, "i").test(at);
  /** An app that changes page by itself: what the last page asked for is not this one's. */
  const moved = () => {
    if (at() === page) return;
    page = at();
    Object.assign(report, { failed: [], used: [], ok: 0 });
  };
  const EMPTY =
    /\b(?:no (?:\w+ ){0,2}(?:found|yet|available|to (?:show|display))|no (?:data|results|records|items|entries|products|posts|projects|orders|messages)\b|nothing (?:here|to (?:show|see)|yet)|(?:you )?(?:don['’]t|do not|haven['’]t|have not) (?:have |created? |added? |got )?any\b|get started by (?:creating|adding))/i;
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
      moved();
      // Nobody is signed in on a page that signs people in: what it is refused says nothing.
      if (isWall(first)) report.failed = [];
      report.wall = !cfg.on && page !== first && isWall(page) && !isWall(first);
      report.bare = !cfg.on && !isWall(page) && EMPTY.test(String(w.document.body?.innerText ?? "").slice(0, 20_000));
      if (w.parent !== w) w.parent.postMessage(report, "*");
      // A page shown loading or failing on purpose says nothing about the backend.
      if (!asked.has("__inspa_requests") && !asked.has("__inspa_state"))
        realFetch
          ?.call(w, `/__inspa/sample/saw?p=${encodeURIComponent(report.wall ? first : page)}`, { method: "POST", body: JSON.stringify(report) })
          .catch(() => {});
    }, 150);
  };
  // A page can say it has nothing, or send its visitor to sign in, without asking for anything more.
  w.addEventListener("load", () => {
    for (const ms of [1200, 4000]) w.setTimeout(tell, ms);
  });
  /** Asked for from inside the app. */
  const asks = () => {
    first = at();
    tell();
  };
  w.addEventListener("popstate", asks, true);
  for (const name of ["pushState", "replaceState"] as const) {
    const real = w.history[name];
    w.history[name] = function (this: unknown, ...a: unknown[]) {
      real.apply(this, a);
      tell();
    };
  }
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

  /** The app's own server answers its own addresses, from the sample data it was given; made up here only when it can't. */
  const serves = (method: string, url: URL) => cfg.server && url.origin === here.origin && !hold && !state && (cfg.own || method === "GET");

  if (cfg.signIn) {
    const { cookies, storage } = cfg.signIn;
    const signedIn = () => !isWall(at());
    const jar = Object.getOwnPropertyDescriptor(w.Document.prototype, "cookie");
    if (jar?.get)
      Object.defineProperty(w.document, "cookie", {
        configurable: true,
        get: () => {
          const theirs = String(jar.get!.call(w.document))
            .split("; ")
            .filter((c) => c && !(c.split("=")[0]! in cookies));
          return [...theirs, ...(signedIn() ? Object.entries(cookies).map(([n, v]) => `${n}=${v}`) : [])].join("; ");
        },
        set: (v) => jar.set!.call(w.document, v),
      });
    const { getItem } = w.Storage.prototype;
    w.Storage.prototype.getItem = function (name: string) {
      const real = getItem.call(this, name);
      return real === null && Object.hasOwn(storage, name) && this === w.localStorage && signedIn() ? storage[name] : real;
    };
  }
  if (cfg.clerk) {
    // An app that builds Clerk's address from its key alone (no setting for another one).
    const [host, to] = cfg.clerk as [string, string];
    const src = Object.getOwnPropertyDescriptor(w.HTMLScriptElement.prototype, "src")!;
    // Clerk 4 puts https before any address it is given.
    const moved = (u: unknown) => String(u).replace(`https://${host}/`, `${here.origin}${to}/`).replace(`https://${here.host}${to}/`, `${here.origin}${to}/`);
    Object.defineProperty(w.HTMLScriptElement.prototype, "src", {
      ...src,
      set(v) {
        src.set!.call(this, moved(v));
      },
    });
  }

  if (typeof realFetch === "function")
    w.fetch = function fetch(input: Page, init?: Page): Promise<Page> {
      if (cfg.clerk && String(input?.url ?? input).startsWith(`https://${cfg.clerk[0]!}/`))
        return realFetch.call(w, String(input?.url ?? input).replace(`https://${cfg.clerk[0]!}`, here.origin + cfg.clerk[1]!), init);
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
      if (serves(method, url)) {
        const again = method === "GET" ? null : input instanceof w.Request ? input.clone() : input;
        const sent = realFetch.call(w, input, init);
        return sent.then((r: Page) => {
          if (!broken(r.status, r.headers.get("content-type") ?? "", url, accept) || waits(method, url, (n) => headers.get(n))) return r;
          return (again ? new w.Request(again, init).text() : Promise.resolve("")).then((text: string) =>
            realFetch.call(w, answerUrl(method, url), { method: "POST", body: text, headers: { accept } }),
          );
        });
      }
      const status = failure(hold);
      if (status) return Promise.resolve(new w.Response('{"message":"Something went wrong"}', { status, headers: { "content-type": "application/json" } }));
      if (hold === "network") return Promise.reject(new TypeError("Failed to fetch"));
      const signal = init?.signal ?? input?.signal;
      if (hold === "loading" || waits(method, url, (n) => headers.get(n)))
        return new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new w.DOMException("Aborted", "AbortError"))));
      const body = method === "GET" || method === "HEAD" ? Promise.resolve("") : new w.Request(input, init).text();
      return body.then((text: string) =>
        realFetch.call(w, answerUrl(method, url), { method: "POST", body: text, headers: { accept }, ...(signal ? { signal } : {}) }),
      );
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
      if (kind === "pass" || (cfg.on && serves(r.method, r.url))) {
        if (kind === "data") saw("used", r.url);
        return send.call(this, body);
      }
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

  if (cfg.firebase) {
    // Its library asks these by itself, with whichever way of asking the browser has. Outside the two above, which see the new address.
    const to = (u: unknown) => String(u).replace(/^https:\/\/(firestore|identitytoolkit|securetoken)\.googleapis\.com\//, `${here.origin}${cfg.firebase!}/$1/`);
    const asksWith = w.fetch;
    w.fetch = (input: Page, init?: Page) => {
      const url = String(input?.url ?? input);
      if (to(url) === url) return asksWith.call(w, input, init);
      if (!input?.url) return asksWith.call(w, to(url), init);
      // A request made beforehand holds its body as a stream, which can't be sent on.
      const { method, headers, signal } = input;
      const body = /^(?:GET|HEAD)$/.test(method) ? Promise.resolve(undefined) : input.text();
      return body.then((text: string | undefined) => asksWith.call(w, to(url), { method, headers, signal, body: text, ...init }));
    };
    const { open } = w.XMLHttpRequest.prototype;
    w.XMLHttpRequest.prototype.open = function (method: string, url: unknown, ...rest: unknown[]) {
      return open.call(this, method, to(url), ...rest);
    };
    // Who is signed in is found in this page's own store, not in the browser's: it has no place for them there.
    const asks = w.indexedDB?.open;
    if (asks)
      w.IDBFactory.prototype.open = function (name: string, ...rest: unknown[]) {
        if (name === "firebaseLocalStorageDb") throw new w.DOMException("Not here", "InvalidStateError");
        return asks.call(this, name, ...rest);
      };
    const { setItem } = w.Storage.prototype;
    w.Storage.prototype.setItem = function (name: string, value: string) {
      if (!name.startsWith("firebase:authUser:")) setItem.call(this, name, value);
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
