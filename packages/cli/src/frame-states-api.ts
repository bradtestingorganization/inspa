/**
 * Frame states over the local API (FR-3 State chip and menu, FR-10 Pinned state, #440; master doc › Canvas screens ›
 * E04 Frames): `@inspa/protocol`'s `FRAME_STATE_COMMANDS` (routes in `commands/frames.ts`).
 *
 *   GET  /api/frames/states?frameId=                          →  the frame's whole report (FrameStatesSchema)
 *   POST /api/frames/states/show  { frameId, stateId }        →  the report, `current` = that state
 *   POST /api/frames/states/pin   { frameId, name, kind, recipe }  →  the report with the new pin; `frames.states.changed`
 *   POST /api/frames/states/unpin { frameId, stateId }        →  the report without it; `frames.states.changed`
 *   GET  /api/frames/<frameId>/states/<stateId>/thumb.png      →  image/png, the state's thumbnail (#1456)
 *
 * Thumbnails (#1456, with `thumbs`, `frame-state-thumbs.ts`): each state in a report carries `thumbnail`, the URL of
 * its 264 × 180 picture, once that picture is rendered; until then it has none, and asking starts the render. When a
 * frame's renders finish its report is sent again as `frames.states.changed`, now with the thumbnails.
 *
 * A report is `frameStatesFromFixtures` (core) over the project's fixtures files (`inspa/fixtures/*.json`, #263), the
 * app's declared states (#291, `?state=empty|error`, read by the screenshot browser: `thumbs.declared()`), the held
 * request states `loading` and `request-error` (#307), the saved states and Signed out (DA-7, `savedDataStates`) and
 * the screen's pins (`screens[].pinned` in the canvas workspace, core `frame-pins.ts`). Its `states.length` is the
 * chip's count ("Data 6"). A pin over a state that is gone stays in it as `reachable: false`, `missing-base`.
 *
 * Ids and pictures follow the editor's state rows (#1873): a declared state's id is its value, the held ones are
 * `loading` and `request-error`, a saved state its folder, and each is pictured on the route that row loads
 * (`stateAt`, as the editor's `screenRoute`): the app's own query, the request hold, else `__inspa_state`. So the
 * editor puts each picture on the row with the same id. The held states are listed from the start; they are pictured
 * once the declaration is known, so the declared states' pictures are not queued behind a held page's wait.
 *
 * A pin whose replay failed in the headless shot (`replayed`, from the shot API's `onReplay`) is reported as
 * `reachable: false` with the overlay's reason (`unreachable` with the step, `timeout`, `invalid`) until a replay of it
 * works again or it is re-pinned; each change sends `frames.states.changed`. Kept in this process only.
 *
 * Which state a frame shows is the viewer's, not the project's: it is kept in this process only (a restart shows each
 * frame's first state again), and `show` sends no event.
 *
 * Refusals are `{ ok: false, reason, error }`: 400 `invalid-request`, 404 `unknown-frame` / `unknown-state`, 409 `full`
 * (a screen keeps at most 8 pins), 413 a body over {@link MAX_BODY}. No reply quotes the body. Writes pass guard.ts
 * first, like every route.
 */
import { readdir, readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import {
  FIXTURES_DIR,
  frameStatesFromFixtures,
  isFixturesName,
  loadWorkspace,
  MAX_SCREEN_PINS,
  newPinId,
  parseFixturesFile,
  pinToFrameState,
  saveWorkspace,
  type WorkspacePin,
  type WorkspaceScreen,
} from "@inspa/core";
import {
  type DaemonEvent,
  type DataStates,
  FRAME_STATE_COMMANDS,
  FrameIdSchema,
  type FrameState,
  FrameStateIdSchema,
  type FrameStates,
  type RestoreFailure,
} from "@inspa/protocol";
import type { ReplayOutcome } from "./canvas-shot-api.js";
import type { StateThumbs } from "./frame-state-thumbs.js";
import { describeIssues } from "./command-check.js";
import { savedDataStates } from "./data-state-api.js";
import { rendersOnServer } from "./data-env.js";
import { sampleReports } from "./proxy/sample-data.js";
import { asksForData, judgeLooks, type Looks, type PageRequests, statusesHandled } from "./state-looks.js";
import { createSampleReader, sampleDirOf, sampleOn } from "@inspa/data/node";
import type { EventBus } from "./event-bus.js";
import { bodyErrorStatus, readJsonBody, sendJson } from "./http.js";

/** The largest request read: a pin's recipe is at most 16 KB of JSON. */
export const MAX_BODY = 64 * 1024;

const STATES_PATH = "/api/frames/states";
const SHOW_PATH = "/api/frames/states/show";
const PIN_PATH = "/api/frames/states/pin";
const UNPIN_PATH = "/api/frames/states/unpin";

export interface FrameStatesApiOptions {
  /** The project's folder: its `inspa/fixtures/` and its canvas workspace. */
  root: string;
  events: Pick<EventBus, "publish">;
  /** State thumbnails (#1456); without them reports carry no `thumbnail`. */
  thumbs?: StateThumbs;
}

export interface FrameStatesApi {
  (req: IncomingMessage, res: ServerResponse): Promise<boolean>;
  /** A pin by its id, across every screen, with its screen (the shot API replays its recipe). */
  pin(id: string): Promise<{ screen: WorkspaceScreen; pin: WorkspacePin } | undefined>;
  /** A pin's replay worked or failed (the shot API's `onReplay`): its report says "Couldn't reach this state" or not. */
  replayed(id: string, outcome: ReplayOutcome): Promise<void>;
  /** A frame's thumbnails were rendered (`StateThumbs` `onReady`): its report is sent again as `frames.states.changed`. */
  thumbsReady(frameId: string): Promise<void>;
}

const THUMB_RE = /^\/api\/frames\/([^/]+)\/states\/([^/]+)\/thumb\.png$/;

/** The project's fixtures files, by name, as `frameStatesFromFixtures` reads them. Unreadable files are skipped. */
async function readFixturesFiles(root: string) {
  const dir = path.join(root, FIXTURES_DIR);
  let names: string[];
  try {
    names = (await readdir(dir)).filter((f) => f.endsWith(".json")).sort();
  } catch {
    return [];
  }
  const out: { name: string; fixtures: NonNullable<ReturnType<typeof parseFixturesFile>> }[] = [];
  for (const file of names) {
    const name = file.slice(0, -".json".length);
    if (!isFixturesName(name)) continue;
    const fixtures = parseFixturesFile(await readFile(path.join(dir, file), "utf8").catch(() => ""));
    if (fixtures) out.push({ name, fixtures });
  }
  return out;
}

/** The overlay's request-hold parameter (#307, overlay `REQUESTS_QUERY`): `loading` or `error`. */
const REQUESTS_QUERY = "__inspa_requests";

/**
 * The route the editor's state row with this state's id loads (its `screenRoute`, #1873): a declared value on the
 * app's own query, `loading` and `request-error` with the request hold, whatever the state's source, so a fixtures
 * file named like one of those rows is pictured as that row shows. Undefined for the rest: a fixtures file or saved
 * state goes on the URL as `__inspa_state`, the live data is the route itself, a pin replays its recipe.
 */
export function stateAt(route: string, state: Pick<FrameState, "id" | "source">, declared?: DataStates | null): string | undefined {
  const src = state.source;
  let param: [string, string] | undefined;
  if (src.from === "pinned") return undefined;
  if (declared?.values.includes(state.id)) param = [declared.query, state.id];
  else if (src.from === "held" && src.mode !== "loading" && src.mode !== "error") param = [REQUESTS_QUERY, src.mode];
  else if (state.id === "loading" || state.id === "request-error") param = [REQUESTS_QUERY, state.id === "loading" ? "loading" : "error"];
  else if (src.from === "declared") param = [src.query, src.value];
  else if (src.from === "held") param = [REQUESTS_QUERY, src.mode];
  if (!param) return undefined;
  try {
    const u = new URL(route, "http://x");
    u.searchParams.set(param[0], param[1]);
    return u.pathname + u.search + u.hash;
  } catch {
    return undefined;
  }
}

export function createFrameStatesApi(opts: FrameStatesApiOptions): FrameStatesApi {
  const current = new Map<string, string>();
  /** Pins whose last replay failed, by id. */
  const failed = new Map<string, { reason: RestoreFailure; step?: number }>();
  const pinState = (pin: WorkspacePin): FrameState => {
    const state = pinToFrameState(pin);
    const f = failed.get(pin.id);
    if (!f) return state;
    return { ...state, reachable: false, reason: f.reason, ...(f.reason === "unreachable" ? { step: f.step ?? 0 } : {}) };
  };
  const sampleDir = sampleDirOf(opts.root);
  const sample = createSampleReader(sampleDir);
  /** What the page's requests did when it was last loaded; undefined when it never was. */
  const requestsOf = (route: string): PageRequests | undefined => {
    const at = route.split(/[?#]/)[0] || "/";
    const all = sampleReports(opts.root, sampleOn(sampleDir)) as Record<string, PageRequests>;
    return all[at] ?? all[encodeURI(at)];
  };
  /** Pictures only change with their address, so a page is judged once per set of them. */
  const judged = new Map<string, { of: string; looks: Looks }>();
  // Pins and unpins read, change and save the workspace one at a time.
  let writing: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = writing.then(fn, fn);
    writing = next.catch(() => undefined);
    return next;
  };

  /** The screen's states, as `report` and the thumbnail route both list them. */
  const statesOf = async (screen: WorkspaceScreen, withCurrent: boolean): Promise<FrameStates> => {
    let saved: { id: string; label: string }[] = [];
    try {
      saved = savedDataStates(opts.root);
    } catch {
      /* an unreadable fixtures folder lists no saved states */
    }
    // A page about one thing (an invoice) also looks different per status of that thing.
    if (sampleOn(sampleDir))
      for (const l of sample()?.sample.looks(requestsOf(screen.route)?.used ?? []) ?? []) saved.push({ id: `sample-is-${l.id}`, label: l.label });
    const declared = opts.thumbs?.declared();
    return frameStatesFromFixtures({
      frameId: screen.id,
      route: screen.route,
      files: await readFixturesFiles(opts.root),
      ...(declared ? { declared } : {}),
      held: true,
      statuses: opts.thumbs ? await statusesHandled(opts.root) : [],
      saved,
      pinned: (screen.pinned ?? []).map(pinState),
      ...(withCurrent && current.has(screen.id) ? { current: current.get(screen.id) } : {}),
    });
  };

  const report = async (screen: WorkspaceScreen): Promise<FrameStates> => {
    const r = await statesOf(screen, true);
    const thumbs = opts.thumbs;
    if (!thumbs) return r;
    // While the app's declaration isn't known, the held states wait: a held page takes seconds to settle.
    const declared = thumbs.declared();
    const waitHeld = declared === undefined;
    const page = requestsOf(screen.route);
    const onServer = rendersOnServer(opts.root);
    // Known without a picture: a page that asks for nothing is never loading, failed or empty.
    const none = judgeLooks(r.states, new Map(), page, onServer);
    const kept = r.states.filter((s) => !none.dropped.has(s.id));
    // A state whose picture isn't rendered yet has no thumbnail (asking starts it); an unreachable pin never gets one.
    const states = await Promise.all(
      kept.map(async (s) => {
        const at = stateAt(screen.route, s, declared);
        if (s.reachable === false || (waitHeld && at?.includes(REQUESTS_QUERY))) return s;
        const thumbnail = await thumbs.url(screen, s.id, at).catch(() => undefined);
        return thumbnail ? { ...s, thumbnail } : s;
      }),
    );
    const of = JSON.stringify([states.map((s) => [s.id, s.thumbnail]), page]);
    let looks = judged.get(screen.id)?.of === of ? judged.get(screen.id)!.looks : undefined;
    if (!looks) {
      const pics = new Map<string, Buffer>();
      for (const s of states) {
        const png =
          s.thumbnail && s.source.from !== "pinned" ? await thumbs.peek(screen, s.id, stateAt(screen.route, s, declared)).catch(() => undefined) : undefined;
        if (png) pics.set(s.id, png);
      }
      looks = judgeLooks(states, pics, page, onServer);
      judged.set(screen.id, { of, looks });
    }
    const { dropped, missing, pending } = looks;
    // A guess (Not found, one status) is only a state once its picture says so. The one showing always stays.
    const guess = (s: FrameState) => !s.thumbnail && (s.id.startsWith("sample-is-") || s.id === "not-found" || s.id === "no-access");
    return {
      ...r,
      states: states
        .filter((s) => (!dropped.has(s.id) && !guess(s)) || s.id === r.current)
        .map((s) => (missing.has(s.id) ? { ...s, missing: missing.get(s.id)! } : s)),
      ...(states.some((s) => s.id === r.current) ? {} : { current: states[0]!.id }),
      ...(page ? { loads: asksForData(page) || onServer } : {}),
      ...(pending || waitHeld ? { pending: true as const } : {}),
    };
  };

  const screenOf = async (frameId: string) => (await loadWorkspace(opts.root)).workspace.screens.find((s) => s.id === frameId);

  const publish = (frameId: string, r: FrameStates) => {
    const event: DaemonEvent = { type: "frames.states.changed", frameId, report: r };
    opts.events.publish(event);
  };

  const refuse = (res: ServerResponse, status: number, reason: string, error: string) => {
    sendJson(res, status, { ok: false, reason, error });
    return true;
  };

  /** `GET /api/frames/<frameId>/states/<stateId>/thumb.png` (#1456): the state's picture, rendered now if need be. */
  const serveThumb = async (req: IncomingMessage, res: ServerResponse, frameId: string, stateId: string): Promise<boolean> => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { "content-type": "application/json; charset=utf-8", allow: "GET, HEAD" });
      res.end(JSON.stringify({ error: "method not allowed" }));
      return true;
    }
    const thumbs = opts.thumbs;
    if (!thumbs) return refuse(res, 404, "unknown-state", "This daemon renders no state thumbnails.");
    if (!FrameIdSchema.safeParse(frameId).success || !FrameStateIdSchema.safeParse(stateId).success)
      return refuse(res, 400, "invalid-request", "frames.state.thumb: not a frame or state id");
    const screen = await screenOf(frameId);
    if (!screen) return refuse(res, 404, "unknown-frame", "No screen on the canvas has that id.");
    const state = (await statesOf(screen, false)).states.find((s) => s.id === stateId);
    if (!state) return refuse(res, 404, "unknown-state", "The frame has no state with that id.");
    let png: Buffer | null;
    try {
      png = await thumbs.png(screen, stateId, stateAt(screen.route, state, thumbs.declared()));
    } catch (e) {
      return refuse(res, 502, "render-failed", e instanceof Error ? e.message : String(e));
    }
    if (!png) return refuse(res, 503, "not-ready", "The app isn't running, so the state can't be pictured yet.");
    res.writeHead(200, { "content-type": "image/png", "content-length": png.length, "cache-control": "private, no-cache" });
    res.end(req.method === "HEAD" ? undefined : png);
    return true;
  };

  const api = (async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    let url: URL;
    let p: string;
    try {
      url = new URL(req.url ?? "/", "http://x");
      p = decodeURIComponent(url.pathname);
    } catch {
      return false;
    }
    const thumb = THUMB_RE.exec(p);
    if (thumb) return serveThumb(req, res, thumb[1] as string, thumb[2] as string);
    if (p !== STATES_PATH && p !== SHOW_PATH && p !== PIN_PATH && p !== UNPIN_PATH) return false;
    const get = p === STATES_PATH;
    if (get ? req.method !== "GET" && req.method !== "HEAD" : req.method !== "POST") {
      res.writeHead(405, { "content-type": "application/json; charset=utf-8", allow: get ? "GET, HEAD" : "POST" });
      res.end(JSON.stringify({ error: "method not allowed" }));
      return true;
    }
    let body: unknown = Object.fromEntries(url.searchParams);
    if (!get) {
      try {
        body = await readJsonBody(req, { maxBytes: MAX_BODY });
      } catch (e) {
        return refuse(res, bodyErrorStatus(e), "invalid-request", (e as Error).message);
      }
    }
    const name = get ? "frames.states" : p === SHOW_PATH ? "frames.state.show" : p === PIN_PATH ? "frames.state.pin" : "frames.state.unpin";
    const parsed = FRAME_STATE_COMMANDS[name].request.safeParse(body);
    if (!parsed.success) return refuse(res, 400, "invalid-request", `${name}: ${describeIssues(parsed.error)}`);
    const { frameId } = parsed.data;
    const noFrame = () => refuse(res, 404, "unknown-frame", "No screen on the canvas has that id.");

    if (name === "frames.states" || name === "frames.state.show") {
      const screen = await screenOf(frameId);
      if (!screen) return noFrame();
      if (name === "frames.state.show") {
        const stateId = String((parsed.data as Record<string, unknown>).stateId);
        const before = await report(screen);
        if (!before.states.some((s) => s.id === stateId)) return refuse(res, 404, "unknown-state", "The frame has no state with that id.");
        current.set(frameId, stateId);
      }
      sendJson(res, 200, await report(screen));
      return true;
    }

    // Pin and unpin change the workspace.
    const outcome = await serial(async (): Promise<{ status: number; reason?: string; error?: string; report?: FrameStates }> => {
      const { workspace } = await loadWorkspace(opts.root);
      const screen = workspace.screens.find((s) => s.id === frameId);
      if (!screen) return { status: 404, reason: "unknown-frame", error: "No screen on the canvas has that id." };
      const pins = screen.pinned ?? [];
      if (name === "frames.state.pin") {
        const req = FRAME_STATE_COMMANDS["frames.state.pin"].request.parse(body);
        if (pins.length >= MAX_SCREEN_PINS) return { status: 409, reason: "full", error: `A screen keeps at most ${MAX_SCREEN_PINS} pinned states.` };
        const pin: WorkspacePin = {
          id: newPinId(req.name),
          name: req.name,
          kind: req.kind,
          route: req.recipe.route.split(/[?#]/)[0] || "/",
          recipe: req.recipe,
        };
        screen.pinned = [...pins, pin];
      } else {
        const stateId = String((parsed.data as Record<string, unknown>).stateId);
        if (!pins.some((x) => x.id === stateId)) return { status: 404, reason: "unknown-state", error: "The frame has no pinned state with that id." };
        const left = pins.filter((x) => x.id !== stateId);
        failed.delete(stateId);
        if (left.length) screen.pinned = left;
        else delete screen.pinned;
        // A frame showing the pin goes back to the state it opened over (the first state when that is gone).
        if (current.get(frameId) === stateId) {
          const gone = pins.find((x) => x.id === stateId);
          current.set(frameId, gone?.recipe.state ?? "live");
        }
      }
      const saved = await saveWorkspace(opts.root, workspace);
      const savedScreen = saved.screens.find((s) => s.id === frameId) ?? screen;
      return { status: 200, report: await report(savedScreen) };
    });
    if (!outcome.report) return refuse(res, outcome.status, outcome.reason ?? "invalid-request", outcome.error ?? "");
    publish(frameId, outcome.report);
    sendJson(res, 200, outcome.report);
    return true;
  }) as FrameStatesApi;

  api.replayed = async (id, outcome) => {
    const before = failed.get(id);
    if (outcome.ok) failed.delete(id);
    else failed.set(id, { reason: outcome.reason, ...(outcome.step !== undefined ? { step: outcome.step } : {}) });
    if (JSON.stringify(before) === JSON.stringify(failed.get(id))) return;
    const found = await api.pin(id);
    if (found) publish(found.screen.id, await report(found.screen));
  };

  api.thumbsReady = async (frameId) => {
    // Pictures finish on their own time: the design they are of may be deleted by then.
    const screen = await screenOf(frameId).catch(() => undefined);
    if (screen) publish(frameId, await report(screen));
  };

  api.pin = async (id: string) => {
    const { workspace } = await loadWorkspace(opts.root);
    for (const screen of workspace.screens) {
      const pin = screen.pinned?.find((x) => x.id === id);
      if (pin) return { screen, pin };
    }
    return undefined;
  };
  return api;
}
