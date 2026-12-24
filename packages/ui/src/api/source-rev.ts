/**
 * Selection tokens: a location never travels to the server without proof of what it is (#1422).
 *
 * In a project without the Inspa build plugin the app frame reads source locations from the
 * running app, and such a location is only true of one text of its file. So when the frame
 * reports a selection (`inspa:select`) it also gives, for the element's location and its call
 * site, a token: `src/A.tsx:42:5#<rev>.<mark>`, the location bound to the identity of the file's
 * text it was read against and to what is written there. The token is made once, at that moment,
 * and belongs to that selection: this module holds the tokens of the current selection and of
 * nothing else, and never combines one with anything heard later.
 *
 * A request to a route that edits by location has each location it names (anywhere in its JSON
 * body, and in its query) replaced by that location's token (see `withSelection` for how the
 * client learns which routes those are). The server takes the token out again, and the
 * one function that resolves a location there (`resolveSource` in @inspa/core) holds it to the
 * file on disk: the text must be exactly the one the token names, so a token from before any
 * change to its file, Inspa's own edits included, is refused (`409`, reason `stale-source`).
 * After its own edit the server answers with the new token of the location it edited when it can
 * tell it exactly (`X-Inspa-Selection-Update`); for everything else the frame describes the
 * elements again after the hot update, and the designer reselects.
 *
 * A page of the build plugin gives no tokens: its locations go as they are, and the server, which
 * knows the session has the plugin, takes them as it always did.
 *
 * This module listens to the frames' messages itself, so no caller has to pass the selection along.
 */

import { PROTOCOL_VERSION } from "../protocol.js";

export const SELECTION_UPDATE_HEADER = "X-Inspa-Selection-Update";
/** The request header with the current selection's tokens (#1754, see `withSelection`). */
export const SELECTION_TOKENS_HEADER = "X-Inspa-Selection-Tokens";

const TOKEN = /^([\s\S]*)#[0-9a-f]{16}\.[0-9a-f]{16}$/;
const LOCATION = /^[^\n]+:\d+:\d+$/;
/** Most elements of one selection looked at. */
const MAX_TOKENS = 500;

/**
 * The tokens of the current selection: those the frame gave with its latest `inspa:select`, for
 * the element, its call site and each element of a multi-selection. They are taken with the
 * selection, replaced whole by the next one, and dropped when the selection is. Nothing else
 * feeds this: an element the frame describes later at the same location (a hover, the layers
 * tree) is another element, possibly of another text of the file, and its token must never be
 * sent for what the designer selected.
 */
let tokens = new Map<string, string>();

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** The tokens one element description carries: for its own location, its call site, and the one of the component it is in. */
function tokensOf(element: unknown, into: Map<string, string>): void {
  if (!isObject(element) || typeof element.src !== "string" || !isObject(element.tokens)) return;
  for (const [location, token] of Object.entries(element.tokens)) {
    if (LOCATION.test(location) && typeof token === "string" && TOKEN.exec(token)?.[1] === location) into.set(location, token);
  }
}

/**
 * Windows whose messages never speak for the designer's selection: the hidden frames that scan the app's pages
 * (`scanLinks`, editor2/hostPages.ts). Each scanned page's overlay says `inspa:ready`, and finding the canvas frame's
 * saved selection (same origin, another path) says `inspa:selection-lost` too: heard as the canvas's, they dropped
 * the tokens of what the designer had selected, and the next edit went with none and was refused (#1615). A
 * `WindowProxy` stays the same across its frame's navigations, so one registration covers every page it loads; held
 * weakly, it goes with its frame, and a message the frame posted just before it was removed is still ignored.
 */
const ignoredWindows = new WeakSet<object>();

/** Ignore every message from `win` (a page-scan frame's `contentWindow`). Returns the undo. */
export function ignoreFrameWindow(win: unknown): () => void {
  if (!isObject(win)) return () => undefined;
  ignoredWindows.add(win);
  return () => ignoredWindows.delete(win);
}

/** True for a window registered with `ignoreFrameWindow`. */
export function isIgnoredFrameWindow(win: unknown): boolean {
  return isObject(win) && ignoredWindows.has(win);
}

/**
 * The window that gave the current selection's `inspa:select`, when known. Only it may say the selection is gone
 * (`inspa:ready`, `inspa:deselect`, `inspa:selection-lost`): another frame on the canvas loading or losing a selection
 * of its own says nothing about this one (#1615). A real reload of the selection's own frame still clears it.
 */
let selectionSource: object | null = null;

/**
 * Take the selection a frame reports, with its tokens; forget it when the frame says it is gone.
 * `source` is the message's `event.source` (absent: the message is taken as from the selection's frame).
 */
export function noteFrameMessage(data: unknown, source?: unknown): void {
  if (!isObject(data) || typeof data.type !== "string") return;
  const from = isObject(source) ? source : null;
  if (from && ignoredWindows.has(from)) return;
  if (data.source === "runtime" && (data.type === "inspa:ready" || data.type === "inspa:source")) runtimePages = true;
  if (data.type === "inspa:ready" || data.type === "inspa:deselect" || data.type === "inspa:selection-lost") {
    // A window that is closed is a frame the canvas has since replaced: nothing more comes from it.
    if (from && selectionSource && from !== selectionSource && !(selectionSource as Partial<Window>).closed) return;
    tokens = new Map();
    selectionSource = null;
    tokensChanged();
    return;
  }
  if (data.type === "inspa:selection-proof") {
    // The page applied a hot update and proves the same selection's locations again, for the text
    // it now runs (#1586, #1754): those of its tokens replace the ones held for the same locations.
    // A location the selection does not have is not taken.
    const next = new Map<string, string>();
    tokensOf(data.element, next);
    if (Array.isArray(data.extras)) for (const element of data.extras.slice(0, MAX_TOKENS)) tokensOf(element, next);
    for (const [location, token] of next) if (tokens.has(location)) tokens.set(location, token);
    tokensChanged();
    return;
  }
  if (data.type !== "inspa:select") return;
  const next = new Map<string, string>();
  tokensOf(data, next);
  if (Array.isArray(data.multi)) for (const element of data.multi.slice(0, MAX_TOKENS)) tokensOf(element, next);
  tokens = next;
  selectionSource = from;
  tokensChanged();
}

/**
 * Forget a selection whose frame is gone: the first edit of a new design swaps the page for the design's own, which can
 * say it is ready while the old one is still up. Nothing proves those tokens again; the page there now does, when asked.
 */
function forgetClosed(): void {
  if (!(selectionSource as Partial<Window> | null)?.closed) return;
  tokens = new Map();
  selectionSource = null;
  tokensChanged();
}

/** The token held for a location, if any. */
export function tokenFor(location: string): string | undefined {
  return tokens.get(location);
}

/** `value` with every string that is a location with a token replaced by the token. `changed.any` says whether one was. */
function bind(value: unknown, changed: { any: boolean }, depth = 0): unknown {
  if (typeof value === "string") {
    const token = value.length <= 512 ? tokens.get(value) : undefined;
    if (token === undefined) return value;
    changed.any = true;
    return token;
  }
  if (depth > 12 || !isObject(value)) return value;
  if (Array.isArray(value)) return value.map((item) => bind(item, changed, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [name, item] of Object.entries(value)) out[name] = bind(item, changed, depth + 1);
  return out;
}

/** `value` with every token for a location of the selection whose token has changed since replaced by the one held now. */
function renew(value: unknown, changed: { any: boolean }, depth = 0): unknown {
  if (typeof value === "string") {
    const location = value.length <= 600 ? TOKEN.exec(value)?.[1] : undefined;
    const now = location === undefined ? undefined : tokens.get(location);
    if (now === undefined || now === value) return value;
    changed.any = true;
    return now;
  }
  if (depth > 12 || !isObject(value)) return value;
  if (Array.isArray(value)) return value.map((item) => renew(item, changed, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [name, item] of Object.entries(value)) out[name] = renew(item, changed, depth + 1);
  return out;
}

/**
 * A JSON body whose tokens are of the current selection's locations, each the one held now (#1754).
 * A body can carry a token of its own (a selection kept in a queued edit, with the tokens it was
 * described with): when the page has since proven the same location for a newer text of its file
 * (its hot update after an earlier edit), the newer token goes. Tokens of other locations are kept.
 */
export function renewBody(body: string): string {
  if (!tokens.size || !body.includes("#")) return body;
  try {
    const changed = { any: false };
    const renewed = renew(JSON.parse(body), changed);
    return changed.any ? JSON.stringify(renewed) : body;
  } catch {
    return body;
  }
}

/** A JSON body with its locations bound to their tokens (the same string when it names none). */
export function bindBody(body: string): string {
  if (!tokens.size) return body;
  try {
    const changed = { any: false };
    const bound = bind(JSON.parse(body), changed);
    return changed.any ? JSON.stringify(bound) : body;
  } catch {
    return body;
  }
}

/** A URL with the locations in its query bound to their tokens. */
export function bindUrl(url: string): string {
  const at = url.indexOf("?");
  if (!tokens.size || at < 0) return url;
  const hash = url.indexOf("#", at);
  const params = new URLSearchParams(url.slice(at + 1, hash < 0 ? undefined : hash));
  let any = false;
  const next = new URLSearchParams();
  for (const [name, value] of params) {
    const token = tokens.get(value);
    if (token !== undefined) any = true;
    next.append(name, token ?? value);
  }
  return any ? `${url.slice(0, at)}?${next.toString()}${hash < 0 ? "" : url.slice(hash)}` : url;
}

/** The server's answer after its own edit: the new token of each location it can tell exactly. */
export function noteSelectionUpdate(header: string | null): void {
  if (!header) return;
  try {
    const update: unknown = JSON.parse(decodeURIComponent(header));
    if (!isObject(update)) return;
    for (const [location, token] of Object.entries(update)) {
      if (tokens.has(location) && typeof token === "string" && TOKEN.exec(token)?.[1] === location) tokens.set(location, token);
    }
    tokensChanged();
  } catch {
    // not an update this can read
  }
}

/** `input` and `init` with the selection's tokens in their header (a `Request` is left as it is). */
function withTokensHeader(input: RequestInfo | URL, init: RequestInit | undefined): [RequestInfo | URL, RequestInit | undefined] {
  if (typeof Request !== "undefined" && input instanceof Request) return [input, init];
  try {
    const headers = new Headers(init?.headers);
    headers.set(SELECTION_TOKENS_HEADER, encodeURIComponent(JSON.stringify(Object.fromEntries(tokens))));
    return [input, { ...init, headers }];
  } catch {
    return [input, init];
  }
}

/** Told whenever the held tokens may have changed. */
const changeListeners = new Set<() => void>();
function tokensChanged(): void {
  for (const [location, token] of behind) if (tokens.get(location) !== token) behind.delete(location);
  for (const listener of [...changeListeners]) listener();
}

/** How long a request refused because the preview is behind waits for the page to catch up (a hot update in flight). */
export const CATCH_UP_MS = 4000;

/**
 * Resolves true once the token held for `location` is no longer `was` (the page proved the same
 * selection again for a newer text, or the selection changed), false after `ms`.
 */
function newTokenFor(location: string, was: string | undefined, ms: number): Promise<boolean> {
  if (tokens.get(location) !== was) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (value: boolean) => {
      changeListeners.delete(check);
      clearTimeout(timer);
      clearInterval(closed);
      resolve(value);
    };
    const check = () => {
      if (tokens.get(location) !== was) done(true);
    };
    const timer = setTimeout(() => done(false), ms);
    // Its frame can go while this waits: then `check` is told, as the token is forgotten with it.
    const closed = setInterval(forgetClosed, 100);
    changeListeners.add(check);
  });
}

/**
 * How long a request refused after Inspa's own edit of its element's file waits for that edit's hot
 * update (see `noteOwnEdit`). A busy machine can take several seconds to hot-reload (the contrast
 * re-read after an edit waits up to 15s for the same reason, App.tsx).
 */
export const OWN_EDIT_CATCH_UP_MS = 15_000;

/** Inspa's own edits that changed a selected element's file: location → the token held for it when the edit was done. */
const ownEdits = new Map<string, string>();

const fileOf = (location: string): string => location.replace(/:\d+:\d+$/, "");
const plainFile = (file: string): string => file.replace(/\\/g, "/").replace(/^\.\//, "");

/**
 * An edit of Inspa's own (an agent's prompt, `POST /api/edit`) changed `files` (#1754). A token the
 * selection holds for a location in one of them may be of the text before the edit, until the page's hot
 * update proves the selection again: a request sent in between (the designer's next prompt, on a machine
 * whose hot reload is slow) is refused as behind the file. It then waits for that proof, longer than for
 * a hot update it knows nothing of, and a write goes again even though the source at that place changed:
 * Inspa's own edit changed it. A request made after the proof has the new token and is never refused.
 */
export function noteOwnEdit(files: readonly string[]): void {
  const changed = new Set(files.map(plainFile));
  // Only the current selection's locations are kept: an older selection's tokens are never sent again.
  for (const location of [...ownEdits.keys()]) if (!tokens.has(location)) ownEdits.delete(location);
  for (const [location, token] of tokens) if (changed.has(fileOf(location))) ownEdits.set(location, token);
}

/** True when `token` is the one held for `location` when an own edit changed its file (see `noteOwnEdit`). */
function ownEditOf(location: string, token: string): boolean {
  return ownEdits.get(location) === token;
}

/** Tests: forget everything. */
export function resetSelection(): void {
  runtimePages = false;
  behind.clear();
  tokens = new Map();
  selectionSource = null;
  tokenPaths.clear();
  provenPaths.clear();
  ownEdits.clear();
  textAt = undefined;
  typingSince = undefined;
}

/**
 * The app's pages have no build plugin (they said so): the server refuses every plain location, so each one a request
 * names is proven before it goes, on every path, rather than after a first refusal.
 */
let runtimePages = false;

/** The paths the server has said need tokens (it refused a plain location there). */
const tokenPaths = new Set<string>();

/**
 * The paths whose request went bound after the page proved its locations, and that the server took (#1700). A first
 * prompt made while another element's tokens are held is proven before it goes and never refused, so the server never
 * says the path needs tokens: the next request there with nothing held (the screen focused through the overlay's boxes
 * after a page load) went plain and was refused once before it was proven. A path here has its body's locations proven
 * before it goes, with nothing held too, as it would with any token held; if the page proves nothing in time, it goes
 * as it was given and a refusal is proven as before.
 */
const provenPaths = new Set<string>();

const pathOf = (input: RequestInfo | URL): string => {
  try {
    return new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://x").pathname;
  } catch {
    return "";
  }
};

/**
 * `fetchImpl`, with each location a request names bound to its token where the server needs one,
 * and the server's updates taken in.
 *
 * Only the server knows which of its routes resolve a location to edit (and it knows the session):
 * a route that needs a token refuses a plain location with `409 stale-source`, `why: "no-token"`,
 * before it does anything. The request is then sent again with its tokens, and from then on
 * requests to that path carry them at once. Routes that only store or show a location (notes, the
 * selection for MCP) never get a token string in its place.
 *
 * And every request carries the selection's tokens in `X-Inspa-Selection-Tokens` (#1754): a route
 * that resolves one of those locations holds it to its token whatever the session, so with the build
 * plugin too (where a plain location is taken as it is) an edit made from a page that is behind its
 * files is refused, from the first request on. Its pages make tokens as well (the plugin's modules
 * record the text they run and each stamp's mark).
 */
export function withSelection(fetchImpl: typeof fetch, catchUpMs = CATCH_UP_MS, ownEditMs = OWN_EDIT_CATCH_UP_MS): typeof fetch {
  const once = sendOnce(fetchImpl);
  let edit: Promise<unknown> | null = null;
  return (input, init) => {
    if (DIRECT_EDITS.test(pathOf(input)) && init?.method?.toUpperCase() === "POST") {
      // A designer can make the next change (or undo) before the last one is saved: it waits its turn, where the
      // server would refuse it as `busy`.
      const answer = edit ? edit.then(() => sendEdit(input, init)) : sendEdit(input, init);
      const done = answer.then(
        () => undefined,
        () => undefined,
      );
      edit = done;
      void done.then(() => edit === done && (edit = null));
      return answer;
    }
    // What is written at a location is read once the edit under way is saved, not in the middle of it.
    return edit && namesLocation(input) ? edit.then(() => send(input, init)) : send(input, init);
  };
  /** A direct edit: the tokens it leaves behind are of the text before it, for the locations in the files it wrote. */
  async function sendEdit(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const before = new Map(tokens);
    const res = await send(input, init);
    if (!res.ok || typeof res.clone !== "function") return res;
    const answer: unknown = await res
      .clone()
      .json()
      .catch(() => null);
    const files = isObject(answer) ? [answer.file, ...(Array.isArray(answer.files) ? answer.files : [])] : [];
    const wrote = new Set(files.filter((f): f is string => typeof f === "string").map(plainFile));
    for (const [location, token] of before) if (wrote.has(fileOf(location)) && tokens.get(location) === token) behind.set(location, token);
    return res;
  }
  async function send(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    forgetClosed();
    // Known to be behind a direct edit: the request waits for the page to prove the element again, and is never refused.
    if (behind.size) {
      const text = `${typeof input === "string" ? decodeUrl(input) : ""}\n${typeof init?.body === "string" ? init.body : ""}`;
      for (const [location, token] of [...behind]) {
        if (!text.includes(location) || (await newTokenFor(location, token, ownEditMs))) continue;
        // The page never proved it (nothing is selected there now): an old token would only be refused.
        behind.delete(location);
        tokens.delete(location);
      }
    }
    const sent = new Map(tokens);
    const res = await once(input, init);
    // Refused because the preview is behind the file (a selected element's file changed since the
    // page drew it): an edit that just landed and whose hot update is still on its way, or one that
    // failed. When the page proves the same selection again for its new text (inspa:selection-proof,
    // or an inspa:select), the request goes again once, with the new tokens; otherwise the refusal stands.
    if (res.status !== 409 || !sent.size || typeof res.clone !== "function") return res;
    const answer = (await res
      .clone()
      .json()
      .catch(() => null)) as {
      reason?: unknown;
      why?: unknown;
      at?: unknown;
    } | null;
    if (answer?.reason !== "stale-source" || (answer.why !== "rev" && answer.why !== "mark") || typeof answer.at !== "string" || !sent.has(answer.at))
      return res;
    // The token went out before Inspa's own edit of that file landed on the page (#1754): its hot update
    // is on its way, and on a busy machine it can take several seconds.
    const own = ownEditOf(answer.at, sent.get(answer.at)!);
    if (!(await newTokenFor(answer.at, sent.get(answer.at), own ? Math.max(catchUpMs, ownEditMs) : catchUpMs))) return res;
    // Only the same element, proven again by the page from the node it has selected, at the same
    // location: for a write, also with the same source written there (its mark), so a change elsewhere in
    // the file. Anything else (the element moved, was changed or replaced, another selection) is not
    // proven to be what was meant: the refusal stands.
    const now = tokens.get(answer.at);
    if (!now) return res;
    // A write goes again only for the same source written there (its mark); a read for the element as
    // the page proves it now.
    const write = (init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET")).toUpperCase() !== "GET";
    // Unless the source there changed with Inspa's own edit of the element (an agent's prompt, #1754): the
    // page that proves the same node at the same place after that edit's hot update is the page the designer
    // works on next, the one a request made a moment later would have been bound to.
    if (write && markOf(now) !== markOf(sent.get(answer.at)!) && !own) return res;
    return once(input, init);
  }
}

/** Tokens held for a location in a file a direct edit has just written, until the page proves the location again. */
const behind = new Map<string, string>();

const decodeUrl = (url: string): string => {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
};
const namesLocation = (input: RequestInfo | URL): boolean => typeof input === "string" && /[?&][^#]*:\d+:\d+(&|$|#)/.test(decodeUrl(input));

/** The changes made straight on the files, with no agent: the server takes one at a time. */
const DIRECT_EDITS = /^\/api\/(text-edit|style-edit|tailwind-edit|prop-edit|motion|structure|move|undo|session\/(undo|redo))$/;

/** The mark part of a token: what is written at its location. */
const markOf = (token: string): string => token.slice(token.lastIndexOf(".") + 1);

/** A source location as an editor request names one (`src/A.tsx:42:5`): a file with an extension, a line and a column. */
const SOURCE_LOCATION = /^[^\s:][^:\n]*\.[A-Za-z]+:\d+:\d+$/;

/**
 * Where the text being edited is written (`at` of `GET /api/text`): a string's place, not an element's. No page can prove
 * it, so none is asked and nothing waits for it.
 */
let textAt: string | undefined;
export function noteTextAt(at: string): void {
  textAt = at;
}

/** The locations a JSON body names that no held token covers (a plain location next to the selection's tokens). */
function untokened(value: unknown, into: Set<string>, depth = 0): void {
  if (typeof value === "string") {
    if (value.length <= 512 && SOURCE_LOCATION.test(value) && !tokens.has(value) && value !== textAt) into.add(value);
    // A saved link of a prototype carries the mark of what is written there: the server holds it to that.
  } else if (depth <= 12 && isObject(value) && typeof value.mark !== "string") for (const item of Object.values(value)) untokened(item, into, depth + 1);
}

/** The locations a URL's query names that no held token covers (`GET /api/text?src=`, #1399). */
function untokenedQuery(input: RequestInfo | URL, into: Set<string>): void {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const at = url.indexOf("?");
  if (at < 0) return;
  const hash = url.indexOf("#", at);
  for (const value of new URLSearchParams(url.slice(at + 1, hash < 0 ? undefined : hash)).values())
    if (value.length <= 512 && SOURCE_LOCATION.test(value) && !tokens.has(value) && value !== textAt) into.add(value);
}

/** The locations a request names (its query, and its JSON body) that no held token covers. */
function untokenedIn(input: RequestInfo | URL, body: unknown, query: boolean): Set<string> {
  const missing = new Set<string>();
  if (query) untokenedQuery(input, missing);
  if (typeof body === "string") {
    try {
      untokened(JSON.parse(body), missing);
    } catch {
      // not JSON: no locations to prove
    }
  }
  return missing;
}

/** Whether `res` is the server's refusal of a plain location on a route that needs its token. */
async function refusedForToken(res: Response): Promise<boolean> {
  if (res.status !== 409 || typeof res.clone !== "function") return false;
  const answer = (await res
    .clone()
    .json()
    .catch(() => null)) as { reason?: unknown; why?: unknown } | null;
  return answer?.reason === "stale-source" && answer.why === "no-token";
}

/** When a frame last offered an element's text for typing (`inspa:text-request`), until it says the typing ended. */
let typingSince: number | undefined;
/** Most a text request holds proofs back for, should the typing never begin (the host refused it) or its end never come. */
const TYPING_MS = 60_000;
const typingInFrame = (): boolean => typingSince !== undefined && Date.now() - typingSince < TYPING_MS;

/**
 * A frame's text editing, as its messages tell it: proofs wait while the designer types (see `proveLocations`).
 * `source` is the message's `event.source`: a page-scan frame's `inspa:ready` does not end the canvas frame's typing (#1615).
 */
export function noteTyping(data: unknown, source?: unknown): void {
  if (!isObject(data) || typeof data.type !== "string") return;
  if (isIgnoredFrameWindow(source)) return;
  if (data.type === "inspa:text-request") typingSince = Date.now();
  else if (data.type === "inspa:text-commit" || data.type === "inspa:text-cancel" || data.type === "inspa:ready" || data.type === "inspa:deselect")
    typingSince = undefined;
}

/** How long a location waits for the page's proof (see `proveLocations`). */
const PROOF_WAIT_MS = 1500;

/**
 * Editor 2 selects on the canvas without the frame's `inspa:select` (its overlay reads the boxes), so the tokens
 * held can be those of an earlier selection made another way (a Checks or Comments row, the layers tree): a request
 * naming the element selected now would go with the header of the old one and be refused for want of a token. The
 * frames are asked to describe each such location again, as `inspa:select-src` does for a panel's row, and the
 * request goes with the token the page proves for it now, which is the one the selection has.
 */
async function proveLocations(locations: Set<string>): Promise<boolean> {
  // A page-scan frame is not on the canvas: it is never asked (and its answer would not be heard).
  const frames = typeof document === "undefined" ? [] : [...document.querySelectorAll("iframe")].filter((frame) => !isIgnoredFrameWindow(frame.contentWindow));
  // A proof selects the location in the frame: never while the designer types in it (#1399), which would end the typing.
  if (!frames.length || typingInFrame()) return false;
  // One at a time: each `inspa:select` replaces the held tokens whole, so the proofs are collected and put back together.
  const proven = new Map<string, string>();
  for (const src of locations) {
    // The page's proof of an element gives its call site's token too (#1399): a location an earlier proof gave is not asked again.
    const given = tokens.get(src);
    if (given !== undefined) {
      proven.set(src, given);
      continue;
    }
    // Typing may have begun while an earlier location was proven: what is left is not asked (it would end the typing).
    if (typingInFrame()) break;
    const waiting = newTokenFor(src, undefined, PROOF_WAIT_MS);
    for (const frame of frames) {
      try {
        frame.contentWindow?.postMessage({ type: "inspa:select-src", version: PROTOCOL_VERSION, src, stay: true }, "*");
      } catch {
        // a frame that cannot be reached does not prove anything
      }
    }
    await waiting;
    const token = tokens.get(src);
    if (token !== undefined) proven.set(src, token);
  }
  if (proven.size) tokens = new Map([...tokens, ...proven]);
  return proven.size > 0;
}

/** One request, bound to the selection as it is when it is made (see `withSelection`). */
function sendOnce(fetchImpl: typeof fetch): typeof fetch {
  return async (rawInput, rawInit) => {
    const path = pathOf(rawInput);
    const unproven = runtimePages ? untokenedIn(rawInput, rawInit?.body, true) : new Set<string>();
    const provedRuntime = unproven.size > 0 && (await proveLocations(unproven));
    // Nothing held on a path that took a proven token before (see `provenPaths`): the body's locations are proven first.
    const early = !tokens.size && !tokenPaths.has(path) && provenPaths.has(path) ? untokenedIn(rawInput, rawInit?.body, false) : new Set<string>();
    const provedEarly = early.size > 0 && (await proveLocations(early));
    if (!provedRuntime && !provedEarly && !tokens.size && !tokenPaths.has(path)) {
      // Nothing held (Editor 2 selects through the overlay's boxes, with no `inspa:select`) and the server has not
      // asked for tokens on this path: the request goes as it was given. If the server refuses its plain location
      // (a project without the build plugin, #1399, #1586), the page proves what the request names and it goes bound.
      const res = await fetchImpl(rawInput, rawInit);
      if (!(await refusedForToken(res))) return res;
      tokenPaths.add(path);
      // Its locations may have been proven while it went (another request's proof): then it goes bound at once.
      const missing = untokenedIn(rawInput, rawInit?.body, true);
      if (missing.size ? !(await proveLocations(missing)) : !tokens.size) return res;
    }
    const [input, headed] = withTokensHeader(rawInput, rawInit);
    const renewed = typeof headed?.body === "string" ? renewBody(headed.body) : headed?.body;
    const init = renewed === headed?.body ? headed : { ...headed, body: renewed };
    // A location of the request the selection holds no token for is proven again by the page first (see `proveLocations`):
    // those of its body always, those of its query (a read like `GET /api/text?src=`) on a path the server has asked tokens
    // on. A request that got one goes bound at once, as the paths the server has refused a plain location on do.
    const missing = untokenedIn(input, init?.body, tokenPaths.has(path));
    const proved = missing.size ? await proveLocations(missing) : false;
    // The request is bound now, from the selection as it is when the request is made: if it has
    // to go again, what goes is this, not whatever the selection has become by then.
    const url = typeof input === "string" ? bindUrl(input) : input;
    const body = typeof init?.body === "string" ? bindBody(init.body) : init?.body;
    const bound = async (): Promise<Response> => {
      const res =
        url === input && body === init?.body
          ? await fetchImpl(input, init)
          : await fetchImpl(url, {
              ...init,
              ...(body === undefined ? {} : { body }),
            });
      noteSelectionUpdate(res.headers?.get?.(SELECTION_UPDATE_HEADER) ?? null);
      return res;
    };
    if (provedRuntime || proved || provedEarly) {
      const res = await bound();
      // The server took the page's proof: from now on this path's locations are proven before they go (see `provenPaths`).
      if (res.ok) provenPaths.add(path);
      return res;
    }
    if (tokenPaths.has(path)) return bound();
    const res = await fetchImpl(input, init);
    // An edit that held a location to the header's token tells its new token here too.
    noteSelectionUpdate(res.headers?.get?.(SELECTION_UPDATE_HEADER) ?? null);
    if (!(await refusedForToken(res))) return res;
    tokenPaths.add(path);
    // The query's locations the selection holds no token for are proven now (#1399); what was bound goes otherwise.
    const query = untokenedIn(input, undefined, true);
    if (typeof input === "string" && query.size && (await proveLocations(query))) {
      const proven = bindUrl(input);
      const res2 = await fetchImpl(proven, {
        ...init,
        ...(body === undefined ? {} : { body }),
      });
      noteSelectionUpdate(res2.headers?.get?.(SELECTION_UPDATE_HEADER) ?? null);
      return res2;
    }
    return bound();
  };
}

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("message", (event) => noteFrameMessage(event.data, event.source));
  window.addEventListener("message", (event) => noteTyping(event.data, event.source));
}
