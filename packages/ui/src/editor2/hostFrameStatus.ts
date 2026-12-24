/**
 * The new editor's frame status, host side (FR-8; master doc › E04 Frames › "FR-8 Frame status"): feeds each frame's
 * status and the project's build into the editor's frame facts, from the daemon's `GET /api/frames/status` (#442,
 * `FramesStatusSchema`: `{ frames: [{ frameId, status }], build }`, a frame not listed is live).
 *
 * The daemon's `frames.status.changed` and `project.build.changed` events are on its event socket, which the host does
 * not read yet (#12), so this reads the status the way the host reads other daemon state today: once on connect, then
 * every few seconds while the page is visible. The layout feed (hostFrames.ts) rewrites the facts with every frame
 * live, so the statuses are put back whenever the frames change.
 *
 * A page or a build that breaks in the middle of a change is told only if it is still broken after it (breakHold.ts).
 */
import type { FrameCover, FrameFacts, FramesData, FramesStore, SessionData, SessionStore, SnapshotSource } from "@inspa/editor";
import { useEffect } from "react";
import { HOT_UPDATE_MESSAGE } from "../protocol.js";
import { type BreakHoldOptions, createBreakHold } from "./breakHold.js";

type Status = FrameFacts["status"];
type Build = FramesData["build"];

/** How often the status is read again, while the page is visible. */
export const STATUS_POLL_MS = 3000;
/** The same while something is broken, so the page is back as soon as it is fixed. */
export const BROKEN_POLL_MS = 1000;
/** How often a held break is looked at again. */
const LOOK_MS = 250;
const ASK_SOON_MS = 50;

export interface StatusRead {
  statuses: Record<string, Status>;
  build: Build;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object";

/** One protocol status as the editor's fact: the snapshot's `takenAt` is the fact's `at`. Null for a shape it can't read. */
export function statusFact(s: unknown): Status | null {
  if (!isObj(s)) return null;
  switch (s.kind) {
    case "live":
    case "loading":
      return { kind: s.kind };
    case "crashed": {
      if (typeof s.message !== "string" || !s.message) return null;
      const out: Status = { kind: "crashed", message: s.message };
      if (typeof s.stack === "string" && s.stack) out.stack = s.stack;
      const src = s.source;
      if (isObj(src) && typeof src.file === "string" && typeof src.line === "number") {
        out.source = { file: src.file, line: src.line, ...(typeof src.column === "number" ? { column: src.column } : {}) };
      }
      return out;
    }
    case "sign-in":
      return {
        kind: "sign-in",
        ...(typeof s.from === "string" ? { from: s.from } : {}),
        ...(typeof s.to === "string" ? { to: s.to } : {}),
      };
    case "snapshot":
      return {
        kind: "snapshot",
        reason: s.reason === "relay-lost" ? "relay-lost" : "app-stopped",
        ...(typeof s.takenAt === "string" ? { at: s.takenAt } : {}),
      };
    default:
      return null;
  }
}

/** The daemon's answer as statuses by frame id and the build. Unreadable entries are left out (live). */
export function readStatus(body: unknown): StatusRead {
  const statuses: Record<string, Status> = {};
  let build: Build = { ok: true };
  if (isObj(body)) {
    if (Array.isArray(body.frames)) {
      for (const e of body.frames) {
        if (!isObj(e) || typeof e.frameId !== "string") continue;
        const st = statusFact(e.status);
        if (st && st.kind !== "live") statuses[e.frameId] = st;
      }
    }
    const b = body.build;
    if (isObj(b) && b.ok === false && typeof b.message === "string" && b.message) {
      const src = b.source;
      build = {
        ok: false,
        message: b.message,
        ...(isObj(src) && typeof src.file === "string" && typeof src.line === "number" ? { source: { file: src.file, line: src.line } } : {}),
      };
    }
  }
  return { statuses, build };
}

/** Frames the user chose to sign in on: their sign-in card stays away until the daemon says something else (FR-8). */
export const unshielded = new Set<string>();

/**
 * The facts with each frame's status set from `statuses` (live when not listed) and its cover from `covers`. The same object
 * when nothing changes.
 */
export function withStatuses(
  frames: Readonly<Record<string, FrameFacts>>,
  statuses: Record<string, Status>,
  covers: Readonly<Record<string, FrameCover>> = {},
): Readonly<Record<string, FrameFacts>> {
  let changed = false;
  const out: Record<string, FrameFacts> = {};
  for (const [id, f] of Object.entries(frames)) {
    const raw = statuses[id];
    const want: Status = raw?.kind === "sign-in" && unshielded.has(id) ? { kind: "live" } : (raw ?? { kind: "live" });
    if (JSON.stringify(want) === JSON.stringify(f.status) && covers[id] === f.cover) out[id] = f;
    else {
      const { cover: _old, ...rest } = f;
      out[id] = { ...rest, status: want, ...(covers[id] ? { cover: covers[id] } : {}) };
      changed = true;
    }
  }
  return changed ? out : frames;
}

/** The id of the frame (`[data-frame]`) whose iframe's window is `w`, or null when no frame on the page holds it. */
export function frameIdOfWindow(root: ParentNode, w: MessageEventSource): string | null {
  for (const el of root.querySelectorAll<HTMLElement>("[data-frame]")) {
    const id = el.dataset.frame;
    if (id && el.querySelector("iframe")?.contentWindow === w) return id;
  }
  return null;
}

async function fetchStatus(): Promise<unknown> {
  const r = await fetch("/api/frames/status");
  if (!r.ok) throw new Error(`frames status: ${r.status}`);
  return r.json();
}

/**
 * Keeps the store's frame statuses and build in step with the daemon's, and holds back what broke in the middle of a
 * change (breakHold.ts): while the agent is writing (`working`), and a moment after any change.
 */
export function useHostFrameStatus(
  store: FramesStore,
  read: () => Promise<unknown> = fetchStatus,
  every: number = STATUS_POLL_MS,
  snapshots?: SnapshotSource,
  working?: () => boolean,
  graceMs?: number,
): void {
  useEffect(() => {
    let live = true;
    let last: StatusRead = { statuses: {}, build: { ok: true } };
    /** Bumped by every change a page reports: an answer the daemon gave before it is out of date. */
    let heard = 0;
    const canKeep: BreakHoldOptions["canKeep"] = (id, busy) => !!snapshots?.good?.(id) || (busy && !snapshots?.get(id) && !snapshots?.missing?.(id));
    const hold = createBreakHold({ canKeep, ...(working ? { working } : {}), ...(graceMs === undefined ? {} : { graceMs }) });
    let covers: Readonly<Record<string, FrameCover>> = {};
    /** What the frames say now: `last` without what is held back. */
    let statuses: Record<string, Status> = {};
    let looking: ReturnType<typeof setTimeout> | undefined;
    const apply = () => {
      const crashed = Object.keys(last.statuses).filter((id) => last.statuses[id]!.kind === "crashed");
      const held = hold.look(crashed, last.build.ok ? null : last.build.message);
      covers = held.covers;
      statuses = Object.fromEntries(Object.entries(last.statuses).filter(([id]) => !held.crashes.has(id)));
      clearTimeout(looking);
      if (held.pending && live) looking = setTimeout(apply, LOOK_MS);
      const s = store.getState();
      const frames = withStatuses(s.frames, statuses, covers);
      s.mirror({ ...(frames !== s.frames ? { frames } : {}), build: held.build ? { ok: true } : last.build });
    };
    // The overlay's `inspa:frame-error` (a crash) and `inspa:ready` (loaded again) are relayed to the daemon (FR-8, #442).
    // One after another, so a crash right after a load is never overtaken by it.
    let posting: Promise<void> = Promise.resolve();
    const post = (frameId: string, status: unknown) => {
      posting = posting.then(() => send(frameId, status));
    };
    const send = (frameId: string, status: unknown) =>
      fetch("/api/frames/status", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ frameId, status }) })
        // Read to the end, so the connection is free for the next request.
        .then((r) => r.text?.())
        .then(
          () => undefined,
          () => undefined,
        );
    // The frame is found from the page, not from the facts store's ids: a frame's iframe can load (and its page
    // crash) before the layout feed has filled the store. A crash for a frame the store doesn't list yet is kept in
    // `last.statuses` and posted to the daemon; the store subscription below puts it on the frame when the frame
    // arrives. The next poll replaces `last` with the daemon's answer, which then carries the posted crash.
    const frameOf = (w: MessageEventSource | null) => {
      if (!w) return null;
      return frameIdOfWindow(document, w);
    };
    const onMessage = (e: MessageEvent) => {
      const m = e.data as { type?: unknown; message?: unknown; stack?: unknown; source?: unknown; afterUpdate?: unknown } | null;
      if (m?.type === HOT_UPDATE_MESSAGE || m?.afterUpdate === true) hold.changed();
      if (!m || (m.type !== "inspa:frame-error" && m.type !== "inspa:ready" && m.type !== "inspa:frame-shown" && m.type !== "inspa:frame-gone")) return;
      const id = frameOf(e.source);
      if (!id) return;
      if (m.type === "inspa:frame-gone") {
        hold.gone(id);
        apply();
        // The build may just have broken: ask now, once for all the pages it took away.
        clearTimeout(timer);
        timer = setTimeout(tick, ASK_SOON_MS);
        return;
      }
      heard++;
      if (m.type !== "inspa:frame-error") {
        const wasGone = hold.back(id);
        // The overlay posts a page's errors only to a parent that said hello.
        if (m.type === "inspa:ready") (e.source as Window).postMessage({ type: "inspa:hello", version: 1 }, "*");
        // Told even when no crash is known here: the daemon may hold one from before this window opened.
        // A page that was only slow to draw never told of a crash.
        if (m.type === "inspa:ready" || !wasGone || last.statuses[id]?.kind === "crashed") post(id, { kind: "live" });
        if (last.statuses[id]?.kind === "crashed") delete last.statuses[id];
        else if (!covers[id]) return;
        apply();
        return;
      }
      const st = statusFact({ kind: "crashed", message: m.message, stack: m.stack, source: m.source });
      if (!st || st.kind !== "crashed") return;
      last.statuses[id] = st;
      apply();
      post(id, { kind: "crashed", message: st.message, ...(st.stack ? { stack: st.stack } : {}), ...(st.source ? { source: st.source } : {}) });
    };
    window.addEventListener("message", onMessage);
    // A page that is only a picture can't say it is back: its new picture does.
    const offPictures = snapshots?.subscribe((id) => {
      if (last.statuses[id]?.kind !== "crashed" || !snapshots.sound?.(id)) return;
      if ([...document.querySelectorAll<HTMLElement>("[data-frame]")].some((el) => el.dataset.frame === id && el.querySelector("iframe"))) return;
      heard++;
      post(id, { kind: "live" });
      delete last.statuses[id];
      apply();
    });
    // The layout feed rewrites every frame as live: put the statuses back (mirror ignores a write that changes nothing).
    const unsub = store.subscribe((s, prev) => {
      if (s.frames !== prev.frames && withStatuses(s.frames, statuses, covers) !== s.frames) apply();
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let asks = 0;
    const tick = () => {
      if (!live) return;
      const ask = ++asks;
      const visible = typeof document === "undefined" || document.visibilityState !== "hidden";
      const asked = heard;
      const next = visible ? read() : Promise.reject(new Error("hidden"));
      next
        .then(
          (body) => {
            if (!live || asked !== heard) return;
            last = readStatus(body);
            apply();
          },
          () => undefined,
        )
        .finally(() => {
          const broken = !last.build.ok || Object.values(last.statuses).some((s) => s.kind === "crashed");
          // A later ask goes on by itself.
          if (live && ask === asks) timer = setTimeout(tick, broken ? Math.min(every, BROKEN_POLL_MS) : every);
        });
    };
    tick();
    return () => {
      live = false;
      window.removeEventListener("message", onMessage);
      unsub();
      offPictures?.();
      clearTimeout(timer);
      clearTimeout(looking);
    };
  }, [store, snapshots, read, every, working, graceMs]);
}

/**
 * Why an edit isn't in the frames yet, from `GET /api/config`'s `frameUpdates` (engine, #851): `{ via, preview, message,
 * command? }` when the frames show a deployed preview that must be deployed again; absent on a normal dev server. Only
 * the message is the editor's (FR-8). Null for anything else, so an older daemon or a malformed field shows nothing.
 */
export function frameUpdatesMessage(config: unknown): string | null {
  const u = isObj(config) ? config.frameUpdates : undefined;
  const m = isObj(u) ? u.message : undefined;
  return typeof m === "string" && m.trim() ? m.trim() : null;
}

async function fetchConfig(): Promise<unknown> {
  const r = await fetch("/api/config");
  if (!r.ok) throw new Error(`config: ${r.status}`);
  return r.json();
}

/** Puts `frameUpdates.message` on the editor's frame facts, read once when the editor opens. */
export function useHostFrameUpdates(store: FramesStore, read: () => Promise<unknown> = fetchConfig): void {
  useEffect(() => {
    let live = true;
    read().then(
      (cfg) => live && store.getState().mirror({ updates: frameUpdatesMessage(cfg) }),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [store, read]);
}

type AppFact = SessionData["app"];

/**
 * The session's app state with the build put in (SH-10, #1728): a broken build turns a running (or reloading) app into
 * `broken`, so the island says Build broken and not Running; a fixed build turns `broken` back into running. Any other
 * state (starting, stopped, preview, none…) says more than the build and stays. The same object when nothing changes.
 */
export function appWithBuild(app: AppFact, build: Build): AppFact {
  if (!build.ok && (app.state === "running" || app.state === "reloading")) return { ...app, state: "broken", since: Date.now() };
  if (build.ok && app.state === "broken") return { ...app, state: "running", since: Date.now() };
  return app;
}

/** Keeps the session's app state in step with the frames' build fact, whichever of them changes (or is rewritten). */
export function useHostBuildState(frames: FramesStore, session: SessionStore): void {
  useEffect(() => {
    const sync = () => {
      const app = session.getState().app;
      const next = appWithBuild(app, frames.getState().build);
      if (next !== app) session.getState().mirror({ app: next });
    };
    sync();
    const offFrames = frames.subscribe((s, prev) => {
      if (s.build !== prev.build) sync();
    });
    const offSession = session.subscribe((s, prev) => {
      if (s.app !== prev.app) sync();
    });
    return () => {
      offFrames();
      offSession();
    };
  }, [frames, session]);
}
