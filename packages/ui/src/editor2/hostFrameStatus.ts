/**
 * The new editor's frame status, host side (FR-8; master doc › E04 Frames › "FR-8 Frame status"): feeds each frame's
 * status and the project's build into the editor's frame facts, from the daemon's `GET /api/frames/status` (#442,
 * `FramesStatusSchema`: `{ frames: [{ frameId, status }], build }`, a frame not listed is live).
 *
 * The daemon's `frames.status.changed` and `project.build.changed` events are on its event socket, which the host does
 * not read yet (#12), so this reads the status the way the host reads other daemon state today: once on connect, then
 * every few seconds while the page is visible. The layout feed (hostFrames.ts) rewrites the facts with every frame
 * live, so the statuses are put back whenever the frames change.
 */
import type { FrameFacts, FramesData, FramesStore } from "@inspa/editor";
import { useEffect } from "react";

type Status = FrameFacts["status"];
type Build = FramesData["build"];

/** How often the status is read again, while the page is visible. */
export const STATUS_POLL_MS = 3000;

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

/** The facts with each frame's status set from `statuses` (live when not listed). The same object when nothing changes. */
export function withStatuses(frames: Readonly<Record<string, FrameFacts>>, statuses: Record<string, Status>): Readonly<Record<string, FrameFacts>> {
  let changed = false;
  const out: Record<string, FrameFacts> = {};
  for (const [id, f] of Object.entries(frames)) {
    const want = statuses[id] ?? { kind: "live" };
    if (JSON.stringify(want) === JSON.stringify(f.status)) out[id] = f;
    else {
      out[id] = { ...f, status: want };
      changed = true;
    }
  }
  return changed ? out : frames;
}

async function fetchStatus(): Promise<unknown> {
  const r = await fetch("/api/frames/status");
  if (!r.ok) throw new Error(`frames status: ${r.status}`);
  return r.json();
}

/** Keeps the store's frame statuses and build in step with the daemon's. */
export function useHostFrameStatus(store: FramesStore, read: () => Promise<unknown> = fetchStatus, every: number = STATUS_POLL_MS): void {
  useEffect(() => {
    let live = true;
    let last: StatusRead = { statuses: {}, build: { ok: true } };
    const apply = () => {
      const s = store.getState();
      const frames = withStatuses(s.frames, last.statuses);
      s.mirror({ ...(frames !== s.frames ? { frames } : {}), build: last.build });
    };
    // The layout feed rewrites every frame as live: put the statuses back (mirror ignores a write that changes nothing).
    const unsub = store.subscribe((s, prev) => {
      if (s.frames !== prev.frames && withStatuses(s.frames, last.statuses) !== s.frames) apply();
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      if (!live) return;
      const visible = typeof document === "undefined" || document.visibilityState !== "hidden";
      const next = visible ? read() : Promise.reject(new Error("hidden"));
      next
        .then(
          (body) => {
            if (!live) return;
            last = readStatus(body);
            apply();
          },
          () => undefined,
        )
        .finally(() => {
          if (live) timer = setTimeout(tick, every);
        });
    };
    tick();
    return () => {
      live = false;
      unsub();
      if (timer) clearTimeout(timer);
    };
  }, [store, read, every]);
}
