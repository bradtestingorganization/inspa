/**
 * `node --import @inspa/data/register` (DA-2): answers the dev server's own `fetch` (server components, loaders, route
 * handlers, SSR) from `inspa/fixtures`, any host, through the DA-3 matcher. The app's code is never changed; the dev-server
 * manager sets INSPA_DATA_FIXTURES (and this preload) only for the process it starts. No match: the real fetch runs.
 *
 * State: `INSPA_DATA_STATE` (the daemon sets it for the process), else `data`. An outgoing request can pick its own with an
 * `x-inspa-state` header. shortcut: one state per server process, since a global patch cannot see the incoming request
 * (AsyncLocalStorage is the framework's); per-frame states for SSR need the framework to forward the header, upgrade then.
 */
import { createFixtureDirReader } from "./node.js";
import { answerBody } from "./match.js";
import { createWriteStore, matchWithWrites } from "./writes.js";

type Fetch = typeof globalThis.fetch;
export interface PatchOptions {
  dir: string;
  /** The frame state when the request names none. */
  state?: string;
  /** The fetch to wrap; default `globalThis.fetch`. */
  fetch?: Fetch;
}

/** The fetch that answers from fixtures `dir` and passes everything else to `fetch`. */
export function createFixtureFetch(opts: PatchOptions): Fetch {
  const real = opts.fetch ?? globalThis.fetch;
  const reader = createFixtureDirReader(opts.dir);
  // DA-7: server-side writes change this process's in-memory copy (process-wide: a restart starts clean), never the files.
  const store = createWriteStore();
  return async (input, init) => {
    try {
      const set = reader.load();
      if (set) {
        const req = new Request(input, init);
        const url = new URL(req.url);
        if (url.protocol === "http:" || url.protocol === "https:") {
          const body = req.method === "GET" || req.method === "HEAD" ? undefined : await req.clone().text();
          const state = req.headers.get("x-inspa-state") ?? opts.state;
          const res = matchWithWrites(set, store, { method: req.method, url: req.url, ...(body ? { body } : {}), ...(state ? { state } : {}) });
          if (res.kind === "held")
            return await new Promise<Response>((_, reject) => req.signal.addEventListener("abort", () => reject(req.signal.reason), { once: true }));
          if (res.kind === "answer") {
            if (res.answer.delayMs > 0) await new Promise((r) => setTimeout(r, res.answer.delayMs));
            const { text, contentType } = answerBody(res.answer);
            const nullBody = [101, 204, 205, 304].includes(res.answer.status);
            return new Response(nullBody ? null : text, { status: res.answer.status, headers: { "content-type": contentType, ...res.answer.headers } });
          }
        }
      }
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") throw e;
      // A fixture problem never breaks the app's own request: fall through to the real fetch.
    }
    return real(input, init);
  };
}

/** Patch `globalThis.fetch` when `env.INSPA_DATA_FIXTURES` names a folder. Returns whether it did. */
export function installFixtureFetch(env: NodeJS.ProcessEnv = process.env): boolean {
  const dir = env.INSPA_DATA_FIXTURES;
  if (!dir || typeof globalThis.fetch !== "function") return false;
  globalThis.fetch = createFixtureFetch({ dir, ...(env.INSPA_DATA_STATE ? { state: env.INSPA_DATA_STATE } : {}) });
  return true;
}

installFixtureFetch();
