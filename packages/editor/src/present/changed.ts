/**
 * Changed (E04 frame chips; classic CanvasChanged.tsx #1369): a screen whose page the session changed shows a Changed
 * chip in its header, the Screens panel can narrow to those ("Only changed"), and holding B (or \) lays the page's
 * before shot over the frame (Peek.tsx). A step's route is the page the designer was on when the change was made; a
 * route's query is the same page. The before picture of a page is the before shot of the first change made on it,
 * which the host reads from `/api/session/shots` (`tools.beforeShots`).
 *
 * The session store has the steps; the before shots live in a small store per editor, kept beside it.
 */
import { useEffect, useMemo } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { Frame } from "../doc.js";
import type { SessionStore, Step } from "../session.js";
import { useCommands, useDoc, useSession, useSessionApi } from "../stores.js";
import type { BeforeShot } from "./host.js";

/** `/invoices?state=empty` → `/invoices`; null for anything that isn't an app path. */
export function routePath(route: string | undefined | null): string | null {
  if (!route || !route.startsWith("/")) return null;
  try {
    return new URL(route, "http://x").pathname;
  } catch {
    return null;
  }
}

/** The pages the session's changes (steps 1..current) were made on. */
export function changedPaths(steps: readonly Pick<Step, "n" | "route">[], cur: number): Set<string> {
  const out = new Set<string>();
  for (const s of steps) {
    if (s.n < 1 || s.n > cur) continue;
    const p = routePath(s.route);
    if (p) out.add(p);
  }
  return out;
}

/** The frames that show a changed page (a draft has no page). */
export function changedFrames(frames: readonly Pick<Frame, "id" | "route" | "draft">[], paths: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  for (const f of frames) if (!f.draft && paths.has(routePath(f.route) ?? "")) out.add(f.id);
  return out;
}

interface BeforeState {
  before: Readonly<Record<string, BeforeShot>>;
  set: (b: Record<string, BeforeShot>) => void;
}
type BeforeStore = StoreApi<BeforeState>;

const stores = new WeakMap<SessionStore, BeforeStore>();
function beforeStore(session: SessionStore): BeforeStore {
  let s = stores.get(session);
  if (!s) {
    s = createStore<BeforeState>((set) => ({ before: {}, set: (before) => set((cur) => (JSON.stringify(cur.before) === JSON.stringify(before) ? cur : { before })) }));
    stores.set(session, s);
  }
  return s;
}

/** The ids of the frames the session changed. */
export function useChangedIds(): ReadonlySet<string> {
  const steps = useSession((s) => s.steps);
  const cur = useSession((s) => s.cur);
  const frames = useDoc((s) => s.frames);
  return useMemo(() => changedFrames(frames, changedPaths(steps, cur)), [steps, cur, frames]);
}

/** The before picture of a frame's page, when the session changed it and the daemon has shot it. */
export function useBeforeShot(frame: Pick<Frame, "route"> | null): BeforeShot | undefined {
  const session = useSessionApi();
  const before = useStore(beforeStore(session), (s) => s.before);
  const path = frame ? routePath(frame.route) : null;
  return path ? before[path] : undefined;
}

/** Reads the before shots whenever the session's steps change (and again while a shot is still being taken). Mount once. */
export function ChangedWatcher() {
  const session = useSessionApi();
  const read = useCommands().tools?.beforeShots;
  const steps = useSession((s) => s.steps);
  const cur = useSession((s) => s.cur);
  const wanted = useMemo(() => changedPaths(steps, cur), [steps, cur]);
  const key = [...wanted].join("|");
  useEffect(() => {
    if (!read || !key) {
      beforeStore(session).getState().set({});
      return;
    }
    let live = true;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const load = (left: number) => {
      read().then(
        (b) => {
          if (!live) return;
          beforeStore(session).getState().set(b);
          // The after shot of a change can still be on its way: the before of the next is not, but ask again for a few seconds.
          if (left > 0 && [...wanted].some((p) => !b[p])) timers.push(setTimeout(() => load(left - 1), 2000));
        },
        () => undefined,
      );
    };
    load(3);
    return () => {
      live = false;
      timers.forEach(clearTimeout);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` is `wanted`
  }, [read, key, session, steps.length, cur]);
  return null;
}
