/* eslint-disable @typescript-eslint/no-require-imports -- a CommonJS preload, for every Node a project may pin */
/**
 * Preloaded (`--require`) into a dev server Inspa starts for an app that loads data on the server. While sample data is
 * on (`$INSPA_SAMPLE_DATA/on` is there) the server's own `fetch` is answered from it and nothing reaches a real backend.
 * While it is off, requests go out as always, and one that fails is noted in `server.log` so the page can offer sample
 * data. Nothing is loaded until it is needed: this runs in every process the dev server starts.
 */
import fs = require("node:fs");
import path = require("node:path");
import url = require("node:url");

type Fetch = typeof globalThis.fetch;
interface Answering {
  dataCall: (method: string, url: URL, origin: null, accept: string, known: readonly string[]) => "data" | "drop" | "pass";
  createSampleReader: (
    dir: string,
  ) => () => { sample: { answer(r: { method: string; url: string; body?: string }, s: Map<string, never>): { status: number; body: unknown } } } | null;
}

const dir = process.env.INSPA_SAMPLE_DATA;
const MARK = Symbol.for("inspa.sample-data");
const g = globalThis as unknown as Record<symbol, boolean> & { fetch: Fetch };

if (dir && typeof g.fetch === "function" && !g[MARK]) {
  g[MARK] = true;
  const real = g.fetch;
  const log = path.join(dir, "server.log");
  const session = new Map<string, never>();
  let answering: Promise<{ dataCall: Answering["dataCall"]; read: ReturnType<Answering["createSampleReader"]> }> | null = null;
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
      dataCall: m.dataCall,
      read: m.createSampleReader(dir),
    })));

  g.fetch = async function fetch(input: Parameters<Fetch>[0], init?: Parameters<Fetch>[1]): Promise<Response> {
    const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!/^https?:/.test(target)) return real(input, init);
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    if (fs.existsSync(path.join(dir, "on"))) {
      const { dataCall, read } = await load();
      const kind = dataCall(method, new URL(target), null, "", []);
      if (kind === "drop") return new Response(null, { status: 204 });
      if (kind === "data") {
        const body = method === "GET" || method === "HEAD" ? undefined : await new Request(input, init).text();
        const a = read()?.sample.answer({ method, url: target, ...(body === undefined ? {} : { body }) }, session) ?? {
          status: 503,
          body: { error: "No sample data" },
        };
        note("used", target);
        return a.status === 204 ? new Response(null, { status: 204 }) : Response.json(a.body ?? null, { status: a.status });
      }
      return real(input, init);
    }
    try {
      const res = await real(input, init);
      if (res.status >= 500 && method === "GET") note("failed", target);
      return res;
    } catch (e) {
      if (method === "GET" && (e as Error).name !== "AbortError") note("failed", target);
      throw e;
    }
  };
}
