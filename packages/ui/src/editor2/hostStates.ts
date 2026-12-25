/**
 * The state chip's host half (FR-3, #560; master doc › E04 Frames): which states each route frame can show, and
 * `FrameCommands.switchState`.
 *
 * - The states are the app's fixture states: what its overlay declares in `inspa:ready` (`dataStates`, #291: a query
 *   parameter and its values, Ledgerly's `?state=empty|error`), then the held request states Loading and Request error
 *   (#307), after the live data. Until a frame says `inspa:ready` only the held ones and the live data are listed, marked
 *   `statesPending` so the chip shows no count that would jump (#1450; at most STATES_WAIT_MS).
 *   Then the screen's pinned states (FR-10), from its pinned frames.
 * - Thumbnails (FR-3, engine #1456, #1873): the daemon's report for each route frame (`GET /api/frames/states`), then
 *   its `frames.states.changed` events on the event socket (`/api/events`) once a render finishes, so nothing polls.
 *   Only what the daemon pictured lands on a row, under the row's own id: its `live` state on Normal, every other state
 *   (declared, held, DA-7, pinned) on the row with the same id. A state the daemon hasn't pictured yet keeps the
 *   loading fill: never a made-up picture.
 * - Picking a pinned state restores its recipe in this frame only (the frame's `recipe`, which FrameBody replays when
 *   the app is ready) and is not saved; picking a fixture state again drops the recipe.
 * - `switchState` saves the screen's `dataState` in the canvas layout (`api.saveWorkspace`, as FR-1's writes do) and
 *   points that one frame at the state's route (`screenRoute`, the old shell's: the app's query parameter, or a held
 *   request). Its neighbours don't change. A failed save puts the frame back.
 * - A frame saved in a declared state loads its plain route first (the editor host doesn't know the declaration until
 *   a frame says `inspa:ready`); once it is known the frame is pointed at the state's route.
 */
import { fixtureStates, QUESTIONS_CHANGED, type DocStore, type Frame, type FrameCommands, type FrameFacts, type FramesProp } from "@inspa/editor";
import { useEffect, useMemo, useRef } from "react";
import type { InspaApi } from "../api.js";
import { isPinId, screenRoute, type Screen, type WorkspaceDoc } from "../canvasModel.js";
import { type DataStates, parseDataStates } from "../protocol.js";
import { STATES_CHANGED } from "./dataCommands.js";
import { EVENTS_CLOSED } from "./designsHost.js";
import { reloadFrame } from "./hostFrameMenu.js";
import { layoutTurn } from "./layoutTurn.js";

/** The layout with screen `id` in data state `state` ("" for the live data). Null when there is no such screen. */
export function withDataState(ws: WorkspaceDoc, id: string, state: string): WorkspaceDoc | null {
  const i = ws.screens.findIndex((s) => s.id === id);
  if (i < 0) return null;
  const { dataState: _old, ...rest } = ws.screens[i]!;
  const next = state ? { ...rest, dataState: state } : rest;
  return { ...ws, screens: ws.screens.map((s, j) => (j === i ? next : s)) };
}

/** The frame's `src` for `route`, on the origin its current `src` loads from. Null when it has none. */
export function srcFor(src: string | null | undefined, route: string): string | null {
  if (!src) return null;
  try {
    return new URL(route, src).toString();
  } catch {
    return null;
  }
}

/** A pinned state as the state menu lists it, with what picking it restores in the screen's own frame (FR-10). */
export interface PinRow {
  id: string;
  label: string;
  route: string;
  recipe: unknown;
}

/**
 * Each screen's pinned states (FR-10), read from the doc's pinned frames (`<screen>~pin-<pin id>`, the pin id itself `pin-…`, `stateOf` the
 * screen, carrying the pin's recipe), in the row's order.
 */
export function pinsOf(frames: readonly Pick<Frame, "id" | "name" | "route" | "stateOf" | "recipe">[]): Record<string, PinRow[]> {
  const out: Record<string, PinRow[]> = {};
  for (const f of frames) {
    if (!f.stateOf || f.recipe === undefined || !f.id.startsWith(`${f.stateOf}~pin-`)) continue;
    (out[f.stateOf] ??= []).push({ id: f.id.slice(`${f.stateOf}~pin-`.length), label: f.name, route: f.route, recipe: f.recipe });
  }
  return out;
}

/**
 * Each route frame's facts with its states listed: the app's fixture states, then the screen's pinned states (FR-3:
 * "How the page can look", then "Pinned"). `reports` (`pageReportOf`) is what the daemon knows of each page: its pictures go on
 * their rows (a row without one shows the loading fill), a state the page can't be in is left out, and one it has no look
 * for says so. `asking`: a page with no report yet still gets one. `pending`: the app's declaration isn't known yet, so the list may still grow (`statesPending`, #1450). Unchanged
 * frames keep their object.
 */
export function withStates(
  frames: Readonly<Record<string, FrameFacts>>,
  decl: DataStates | null,
  pins: Readonly<Record<string, readonly PinRow[]>> = {},
  extra: readonly { id: string; label: string }[] = [],
  pending = false,
  reports: PageReports = {},
  asking = false,
): Record<string, FrameFacts> {
  const all = fixtureStates(decl, extra);
  const out: Record<string, FrameFacts> = {};
  for (const [id, f] of Object.entries(frames)) {
    if (f.kind !== "route" || id.includes("~")) {
      out[id] = f;
      continue;
    }
    const pinned: FrameFacts["states"][number][] = (pins[id] ?? []).map((p) => ({ id: p.id, label: p.label, kind: "pinned", count: 0 }));
    const page = reports[id];
    // The daemon knows which of these the page really has; the one showing always stays in the list.
    const fixtures = page
      ? [...all, ...page.more].filter((s) => s.id === LIVE_STATE || s.id === f.current || decl?.values.includes(s.id) || page.has.includes(s.id))
      : all;
    // In the daemon's order: how much data there is, then what can go wrong.
    const place = (s: { id: string }) => (page && s.id !== LIVE_STATE ? page.has.indexOf(s.id) : -1);
    const states = [...[...fixtures].sort((a, b) => place(a) - place(b)), ...pinned].map((s) => {
      const thumbnail = page?.thumbs[s.id];
      const missing = page?.missing[s.id];
      return thumbnail || missing ? { ...s, ...(thumbnail ? { thumbnail } : {}), ...(missing ? { missing } : {}) } : s;
    });
    const waits = pending || (page ? page.pending : asking);
    if (JSON.stringify(f.states) === JSON.stringify(states) && !!f.statesPending === waits && f.loads === page?.loads) {
      out[id] = f;
      continue;
    }
    const { statesPending: _was, loads: _loads, ...rest } = f;
    out[id] = { ...rest, states, ...(page?.loads === undefined ? {} : { loads: page.loads }), ...(waits ? { statesPending: true } : {}) };
  }
  return out;
}

/** The editor's id for the live data's state, Normal (`LIVE_STATE` in @inspa/editor's frames/states.ts). */
const LIVE_STATE = "";

type StateFact = FrameFacts["states"][number];

/** What the daemon's report says of one page's states, by the editor's state ids. */
export interface PageReport {
  /** Its pictures (#1456). */
  thumbs: Readonly<Record<string, string>>;
  /** Every state it can be in. */
  has: readonly string[];
  /** The ones it has no look for. */
  missing: Readonly<Record<string, NonNullable<StateFact["missing"]>>>;
  /** States only this page has: one per status of the thing it shows, a 404. */
  more: readonly StateFact[];
  loads?: boolean;
  /** Pictures are still being taken, so the list may change. */
  pending: boolean;
}
export type PageReports = Readonly<Record<string, PageReport>>;

const OWN_STATE = /^(?:sample-is-|not-found$|no-access$)/;

export function pageReportOf(report: unknown): PageReport {
  const r = report as { states?: unknown; loads?: unknown; pending?: unknown } | null;
  const states = (Array.isArray(r?.states) ? r.states : []) as { id?: unknown; name?: unknown; missing?: unknown }[];
  const known = states.filter(
    (s): s is { id: string; name: string; missing?: StateFact["missing"] } => typeof s?.id === "string" && typeof s.name === "string",
  );
  return {
    thumbs: thumbsOf(report),
    has: known.map((s) => s.id),
    missing: Object.fromEntries(known.flatMap((s) => (s.missing ? [[s.id, s.missing] as const] : []))),
    more: known.filter((s) => OWN_STATE.test(s.id)).map((s) => ({ id: s.id, label: s.name, kind: "fixture", count: 0 })),
    ...(typeof r?.loads === "boolean" ? { loads: r.loads } : {}),
    pending: r?.pending === true,
  };
}

/** The states the app declares, read off the daemon's report: a page drawn as a picture never says them itself. */
export function declaredIn(report: unknown): DataStates | null {
  const states = (report as { states?: unknown } | null)?.states;
  if (!Array.isArray(states)) return null;
  const mine = (states as { source?: { from?: unknown; query?: unknown; value?: unknown } }[]).flatMap((s) =>
    s?.source?.from === "declared" && typeof s.source.query === "string" && typeof s.source.value === "string"
      ? [{ query: s.source.query, value: s.source.value }]
      : [],
  );
  return mine.length ? parseDataStates({ query: mine[0]!.query, values: mine.map((m) => m.value) }) : null;
}

/**
 * A frame's pictures from the daemon's report (`FrameStatesSchema`), keyed by the editor's state ids: the daemon's
 * `live` is the editor's Normal (`LIVE_STATE`); every other state keeps its id. The daemon pictures each state under the
 * editor's row id, on the URL that row loads (`screenRoute`, #1873): `empty` / `error` on the app's `?state=` value
 * (source `declared`), `loading` / `request-error` on a held request (`held`), DA-7 states and `signed-out` on
 * `__inspa_state=<id>` (`fixtures`), a pin on its recipe (`pinned`). Only pictures the daemon serves are taken.
 */
export function thumbsOf(report: unknown): Record<string, string> {
  const states = (report as { states?: unknown } | null)?.states;
  const out: Record<string, string> = {};
  if (!Array.isArray(states)) return out;
  for (const s of states as { id?: unknown; thumbnail?: unknown; source?: { from?: unknown } }[]) {
    if (typeof s?.id !== "string" || typeof s.thumbnail !== "string" || !s.thumbnail.startsWith("/api/frames/")) continue;
    if (s.source?.from === "live") out[LIVE_STATE] = s.thumbnail;
    else out[s.id] = s.thumbnail;
  }
  return out;
}

/** Runs what it is given one after the other; one that fails doesn't stop the next. */
export function oneByOne(): (run: () => Promise<void>) => Promise<void> {
  let last: Promise<void> = Promise.resolve();
  return (run) => (last = last.then(run).catch(() => undefined));
}

/** The `frames.states.changed` event in one event-socket frame: its frame id and report, else null. */
export function statesChangedOf(data: unknown): { frameId: string; report: unknown } | null {
  let f: { kind?: unknown; event?: { type?: unknown; frameId?: unknown; report?: unknown } } | null;
  try {
    f = typeof data === "string" ? JSON.parse(data) : null;
  } catch {
    return null;
  }
  const e = f?.kind === "event" ? f.event : null;
  if (!e || e.type !== "frames.states.changed" || typeof e.frameId !== "string") return null;
  return { frameId: e.frameId, report: e.report };
}

export function stateCommands(api: InspaApi, doc: DocStore, frames: FramesProp, decl: () => DataStates | null): FrameCommands {
  if (!api.getWorkspace || !api.saveWorkspace) return {};
  const store = frames.store;
  // `recipe`: a pinned state to restore once the app is ready (FrameBody sends inspa:restore-state); a fixture clears it.
  const point = (id: string, route: string, recipe?: unknown) => {
    const d = doc.getState();
    const f = d.frames.find((x) => x.id === id);
    const src = srcFor(f?.src, route);
    if (!f || !src || (src === f.src && recipe === f.recipe)) return;
    d.mirror({
      frames: d.frames.map((x) => {
        if (x.id !== id) return x;
        const { recipe: _old, ...rest } = x;
        return recipe === undefined ? { ...rest, src } : { ...rest, src, recipe };
      }),
    });
    // Same page, other recipe (a pin on the screen's own route, or back from one): load it afresh so the app starts
    // from its route and the new recipe (or none) is what it shows.
    if (src === f.src) reloadFrame(document, id);
  };
  return {
    switchState: (id, state) => {
      const before = store.getState().frames[id];
      if (!before || before.kind !== "route") return;
      const route = doc.getState().frames.find((x) => x.id === id)?.route;
      if (route === undefined) return;
      // A pinned state (FR-10) is restored in this frame only, from its recipe: this person's view, not saved (the
      // layout has one data state per screen; the pin itself is saved as its own frame).
      const pin = pinsOf(doc.getState().frames)[id]?.find((p) => p.id === state);
      if (pin) {
        store.getState().mirror({ frames: { ...store.getState().frames, [id]: { ...before, current: pin.id } } });
        point(id, pin.route, pin.recipe);
        return;
      }
      const was = before.current && !isPinId(before.current) ? before.current : "";
      store.getState().mirror({ frames: { ...store.getState().frames, [id]: { ...before, current: state || null } } });
      point(id, screenRoute({ route, dataState: state } as Screen, decl()));
      void layoutTurn(api, async () => {
        try {
          const { workspace } = await api.getWorkspace!();
          const next = withDataState(workspace, id, state);
          if (!next) throw new Error(`no screen ${id}`);
          await api.saveWorkspace!(next);
        } catch {
          // Not saved: the chip and the frame go back to what they were (docs/polish.md: a failed write shows).
          const now = store.getState().frames[id];
          if (now) store.getState().mirror({ frames: { ...store.getState().frames, [id]: { ...now, current: was || null } } });
          point(id, screenRoute({ route, dataState: was } as Screen, decl()));
        }
      });
    },
  };
}

/** `frames` with the states listed on every route frame and `switchState` merged in. */
/**
 * How long the chip waits for a frame's `inspa:ready` before it shows the count of the states it has (#1450): a frame
 * that never says ready (it crashed, or its overlay didn't load) still gets its "· 1 of 3". Counted from the editor's
 * mount, so it is long enough for a cold dev-server compile of the app's first page (the e2e allow 30 s for ready).
 */
export const STATES_WAIT_MS = 15_000;

const settled = (all: PageReports): PageReports => Object.fromEntries(Object.entries(all).map(([id, p]) => [id, { ...p, pending: false }]));

export function useHostStates(frames: FramesProp, api: InspaApi, doc: DocStore): FramesProp {
  const decl = useRef<DataStates | null>(null);
  // Whether the app's declaration is known: a frame said `inspa:ready`, or STATES_WAIT_MS went by without one.
  const known = useRef(false);
  // DA-7: the project's fixture states beyond the app's own (Signed out, saved states), from `GET /api/data/states`.
  const extra = useRef<readonly { id: string; label: string }[]>([]);
  // FR-3: what the daemon knows of each page's states, their pictures (#1456) included.
  const reports = useRef<PageReports>({});
  /** Long enough for the pictures: the count shows what is known. */
  const waited = useRef(false);
  useEffect(() => {
    const store = frames.store;
    const sync = () => {
      const cur = store.getState().frames;
      const next = withStates(
        cur,
        decl.current,
        pinsOf(doc.getState().frames),
        extra.current,
        !known.current,
        waited.current ? settled(reports.current) : reports.current,
        !waited.current,
      );
      if (Object.entries(next).some(([id, f]) => f !== cur[id])) store.getState().mirror({ frames: next });
    };
    /** Frames saved in a declared state load their plain route until the declaration is known: point them now. */
    const repoint = () => {
      const d = doc.getState();
      const facts = store.getState().frames;
      let changed = false;
      const list = d.frames.map((f) => {
        const cur = facts[f.id]?.current;
        // A frame showing a pinned state (FR-10) is on the pin's route, with its recipe.
        if (!cur || f.draft || f.recipe !== undefined || isPinId(cur)) return f;
        const src = srcFor(f.src, screenRoute({ route: f.route, dataState: cur } as Screen, decl.current));
        if (!src || src === f.src) return f;
        changed = true;
        return { ...f, src };
      });
      if (changed) d.mirror({ frames: list });
    };
    const onMessage = (e: MessageEvent) => {
      const m = e.data as { type?: unknown; dataStates?: unknown } | null;
      if (!m || m.type !== "inspa:ready") return;
      // Only a frame of this canvas speaks for the app.
      const fromFrame = [...document.querySelectorAll<HTMLIFrameElement>("[data-frame] iframe")].some((el) => el.contentWindow === e.source);
      if (!fromFrame) return;
      const next = parseDataStates(m.dataStates);
      if (known.current && JSON.stringify(next) === JSON.stringify(decl.current)) return;
      known.current = true;
      decl.current = next;
      sync();
      repoint();
    };
    const readExtra = () =>
      void fetch("/api/data/states")
        .then((r) => (r.ok ? r.json() : { states: [] }))
        .then((j: { states?: { id?: unknown; label?: unknown }[] }) => {
          const list = (j.states ?? []).flatMap((s) => (typeof s.id === "string" && typeof s.label === "string" ? [{ id: s.id, label: s.label }] : []));
          if (JSON.stringify(list) === JSON.stringify(extra.current)) return;
          extra.current = list;
          sync();
        })
        .catch(() => undefined);
    const takeReport = (frameId: string, report: unknown) => {
      const next = pageReportOf(report);
      if (JSON.stringify(next) === JSON.stringify(reports.current[frameId])) return;
      reports.current = { ...reports.current, [frameId]: next };
      const found = decl.current ? null : declaredIn(report);
      if (found) {
        decl.current = found;
        known.current = true;
      }
      sync();
      if (found) repoint();
    };
    // Each route frame's report is asked for once; asking starts its renders, and `frames.states.changed` brings the
    // pictures when they are done. One at a time: a browser has six connections to the daemon, and on a busy computer a
    // report takes a while, so asking for every page at once kept chat, edits and pictures waiting behind them.
    const asked = new Set<string>();
    const inTurn = oneByOne();
    const askReports = () => {
      for (const [id, f] of Object.entries(store.getState().frames)) {
        if (f.kind !== "route" || id.includes("~") || asked.has(id)) continue;
        asked.add(id);
        void inTurn(async () => {
          if (closed) return;
          const r = await fetch(`/api/frames/states?frameId=${encodeURIComponent(id)}`);
          if (r.ok && !closed) takeReport(id, await r.json());
        });
      }
    };
    let socket: WebSocket | null = null;
    let closed = false;
    let retry = 0;
    const connect = () => {
      try {
        socket = typeof WebSocket === "undefined" ? null : new WebSocket(new URL("/api/events", location.href.replace(/^http/, "ws")));
        socket?.addEventListener("message", (e) => {
          const changed = statesChangedOf(e.data);
          if (changed) takeReport(changed.frameId, changed.report);
          else if (typeof e.data === "string" && e.data.includes('"type":"question.')) window.dispatchEvent(new Event(QUESTIONS_CHANGED));
        });
        // One that opened while this was not connected closed nothing here.
        socket?.addEventListener("open", () => {
          if (retry) window.dispatchEvent(new Event(EVENTS_CLOSED));
          window.dispatchEvent(new Event(QUESTIONS_CHANGED));
        });
        // The daemon closes it when another design opens; the next one is that design's.
        socket?.addEventListener("close", () => {
          if (closed) return;
          window.dispatchEvent(new Event(EVENTS_CLOSED));
          retry = window.setTimeout(connect, 1000);
        });
      } catch {
        socket = null;
      }
    };
    connect();
    window.addEventListener("message", onMessage);
    // Sample data came or went: every page has other states now.
    const askAgain = () => {
      asked.clear();
      askReports();
    };
    window.addEventListener(STATES_CHANGED, readExtra);
    window.addEventListener(STATES_CHANGED, askAgain);
    const wait = window.setTimeout(() => {
      waited.current = true;
      known.current = true;
      sync();
    }, STATES_WAIT_MS);
    readExtra();
    sync();
    repoint();
    askReports();
    // The declaration can come before the layout feed has given the frame its saved state (or its `src`): point the
    // frames again whenever either changes. `repoint` writes only when a `src` is wrong, so this settles.
    const off = store.subscribe(() => {
      sync();
      repoint();
      askReports();
    });
    // A pin added or removed (FR-10) changes the screen's Pinned rows; a page showing one that is gone goes back to normal.
    const offDoc = doc.subscribe(() => {
      const pins = pinsOf(doc.getState().frames);
      for (const [id, f] of Object.entries(store.getState().frames))
        if (f.current && isPinId(f.current) && f.kind === "route" && !id.includes("~") && !pins[id]?.some((p) => p.id === f.current))
          stateCommands(api, doc, frames, () => decl.current).switchState?.(id, "");
      sync();
      repoint();
    });
    return () => {
      window.clearTimeout(wait);
      window.removeEventListener("message", onMessage);
      window.removeEventListener(STATES_CHANGED, readExtra);
      window.removeEventListener(STATES_CHANGED, askAgain);
      closed = true;
      window.clearTimeout(retry);
      socket?.close();
      off();
      offDoc();
    };
  }, [frames.store, doc]);

  return useMemo(() => ({ ...frames, commands: { ...frames.commands, ...stateCommands(api, doc, frames, () => decl.current) } }), [frames, api, doc]);
}
