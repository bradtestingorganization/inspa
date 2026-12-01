/**
 * States per frame in the proxy (#243, master doc › PANEL-Actions › P0-2 "States are frames"): a request that names a
 * state is answered from that state's fixtures, so one frame shows Empty or Error while the others keep theirs.
 *
 * A request names its state (a frame state id) by, in order:
 * - the `x-inspa-state` header (the overlay sets it on the app's API calls),
 * - a `__inspa_state` query parameter on the request, or on the page it came from (`Referer`): the frame's URL
 *   carries it, so every call the frame's page makes is in that state.
 * The parameter is removed before the request is matched or forwarded, and the header is never forwarded.
 *
 * The state ids: `empty`, `loading` and `error` derive from the proxy's fixtures file (`deriveStates` in
 * `@inspa/core`); any other id is a fixtures file (`inspa/fixtures/<id>.json`) answered as recorded. A request no
 * fixture of the state matches, or an unknown id, goes to the app as usual. Whatever the fixtures mode.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { deriveStates, findStateVariant, isFixturesName, stateResponse, type StateVariant } from "@inspa/core";
import { FRAME_STATE_PARAM } from "@inspa/protocol/overlay/constants";
import { createDataLayout, answerAsFixture } from "./data-layout.js";
import { createFixtureStore, type FixtureStore, sendFixture } from "./fixtures.js";

export const STATE_HEADER = "x-inspa-state";
/** The frame URL's state parameter; the overlay reads the same one for a pinned state's recipe (#440). */
export const STATE_PARAM = FRAME_STATE_PARAM;
const DERIVED = new Set(["empty", "loading", "error"]);

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

function paramOf(url: string): string | null {
  const q = url.indexOf("?");
  if (q < 0) return null;
  return new URLSearchParams(url.slice(q + 1).split("#")[0]).get(STATE_PARAM);
}

/** The state a request names (header, its own query, its page's query), or null. Only fixtures-name-shaped ids. */
export function stateIdOf(req: IncomingMessage, url: string): string | null {
  const id = first(req.headers[STATE_HEADER]).trim() || paramOf(url) || refererParam(first(req.headers.referer));
  return id && isFixturesName(id) ? id : null;
}

function refererParam(raw: string): string | null {
  if (!raw) return null;
  try {
    return paramOf(new URL(raw).search);
  } catch {
    return null;
  }
}

/** The URL without its `__inspa_state` parameter (unchanged when it has none). */
export function stripStateParam(url: string): string {
  const q = url.indexOf("?");
  if (q < 0 || !url.includes(STATE_PARAM)) return url;
  const hash = url.indexOf("#", q);
  const query = new URLSearchParams(url.slice(q + 1, hash < 0 ? undefined : hash));
  if (!query.has(STATE_PARAM)) return url;
  query.delete(STATE_PARAM);
  const rest = query.toString();
  return `${url.slice(0, q)}${rest ? `?${rest}` : ""}${hash < 0 ? "" : url.slice(hash)}`;
}

export interface StateServerOptions {
  /** The loading state's hold. Default `LOADING_DELAY_MS` (`@inspa/core`). */
  loadingDelayMs?: number;
  log?: (line: string) => void;
}

export interface StateServer {
  /** The state an id names, or undefined. */
  variant(id: string): StateVariant | undefined;
  /** Answer the request from the state when one of its fixtures matches; false when it should go on as usual. */
  answer(req: IncomingMessage, res: ServerResponse, url: string, id: string): boolean;
}

export function createStateServer(store: FixtureStore, options: StateServerOptions = {}): StateServer {
  const name = path.basename(store.file, ".json");
  const layout = createDataLayout(() => path.dirname(store.file));
  const others = new Map<string, FixtureStore>();
  const fileStore = (id: string): FixtureStore => {
    let s = others.get(id);
    if (!s) {
      s = createFixtureStore({ file: path.join(path.dirname(store.file), `${id}.json`) }, options.log);
      others.set(id, s);
    }
    return s;
  };
  const variant = (id: string): StateVariant | undefined => {
    if (DERIVED.has(id)) {
      const derived = deriveStates(store.list(), { name, ...(options.loadingDelayMs === undefined ? {} : { delayMs: options.loadingDelayMs }) });
      return findStateVariant(derived, id);
    }
    const s = id === name ? store : fileStore(id);
    const list = s.list();
    return list.length ? deriveStates(list, { name: id })[0] : undefined;
  };
  return {
    variant,
    answer: (req, res, url, id) => {
      // The new layout (`@inspa/data`): the state's folder, `data/` for a missing file; `loading` is held, never answered.
      const method = req.method ?? "GET";
      const fromLayout = layout.match(method, url, id === name ? "data" : id);
      if (fromLayout?.kind === "held") {
        req.resume();
        return true;
      }
      if (fromLayout?.kind === "answer") {
        req.resume();
        const sendIt = (): void => {
          if (!res.destroyed) sendFixture(req, res, answerAsFixture(fromLayout, method, url), store.file);
        };
        if (fromLayout.answer.delayMs <= 0) sendIt();
        else {
          const timer = setTimeout(sendIt, fromLayout.answer.delayMs);
          res.on("close", () => clearTimeout(timer));
        }
        return true;
      }
      const v = variant(id);
      const hit = v && stateResponse(v, { method: req.method ?? "GET", url });
      if (!v || !hit) return false;
      req.resume();
      const file = v.kind === "as-recorded" && v.fixture !== name ? fileStore(v.fixture).file : store.file;
      if (hit.delayMs <= 0) {
        sendFixture(req, res, hit.fixture, file);
        return true;
      }
      const timer = setTimeout(() => {
        if (!res.destroyed) sendFixture(req, res, hit.fixture, file);
      }, hit.delayMs);
      res.on("close", () => clearTimeout(timer));
      return true;
    },
  };
}
