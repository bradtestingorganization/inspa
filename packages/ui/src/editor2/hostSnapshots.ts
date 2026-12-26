/**
 * The frames' pictures from the daemon's `GET /api/canvas/shot`. Every frame's picture is fetched as soon as the frame
 * is on the canvas, a few at a time (the daemon holds a request until its picture is taken, and a browser has six
 * connections to it), and `get` hands it out once it is here, so a frame never points at a picture still being taken.
 * A hot reload in any frame, or `refresh` (the history moved: with every page a picture, no frame is there to report
 * one), asks for every picture again; the old one stays until the new one is in. A page that comes out crashed or not found keeps the
 * picture it had: a change half made (while `working` says so, and MAX_TRIES times after) is not worth showing. A frame's first
 * `inspa:ready` is its first load, not a reload (#1925). The hidden page-scan frame's messages (`ignoreFrameWindow`)
 * are not a tile's frame at all.
 */
import { themeAsked, type DocStore, type FramesStore, type ShownTheme, type SnapshotSource } from "@inspa/editor";
import { isIgnoredFrameWindow } from "../api/source-rev.js";
import { canvasShotPath, SHOT_BOOT } from "../CanvasShot.js";
import { HOT_UPDATE_MESSAGE } from "../protocol.js";
import { isReloadMessage } from "../reload-seen.js";

export const RELOAD_TILE_DELAY_MS = 800;
/** Pictures asked for at once: a held request takes one of the six connections, and the editor asks a lot else as it opens. */
export const MAX_ASKED = 3;
/** A picture that failed is asked for again after this long, MAX_TRIES times in all (the app may still be starting). */
export const RETRY_MS = 2000;
export const MAX_TRIES = 5;
/** The daemon's word on a picture that isn't the page as it should be (cli canvas-shot-api.ts `ShotNote`). */
const NOTE = "x-inspa-picture";
/** The theme the page of a picture was in, when it was not put into one. */
const THEME = "x-inspa-theme";

export function createDaemonSnapshots(
  doc: DocStore,
  frames?: FramesStore,
  base = "",
  working: () => boolean = () => false,
): SnapshotSource & { refresh(): void; dispose(): void } {
  const listeners = new Set<(id: string) => void>();
  const tell = (id: string) => [...listeners].forEach((l) => l(id));
  /** By frame id: the picture it has, and the address it came from. */
  const shown = new Map<string, { path: string; url: string }>();
  const tries = new Map<string, { path: string; n: number; waits?: boolean }>();
  const asking = new Map<string, AbortController>();
  /** Pages the app answered with "not found". */
  const missing = new Set<string>();
  /** Pages whose picture is of an error. */
  const crashed = new Set<string>();
  const sound = new Set<string>();
  /** By frame id: its last picture that was sound (often the one it shows). */
  const good = new Map<string, string>();
  /** By frame id: the theme its page comes up in by itself where the pictures are taken; null for a page with one look. */
  const plain = new Map<string, string | null>();
  let gone = false;
  let reloads = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  /**
   * The theme to ask for a picture in. With none picked, a page is shown as the app shows it here, and the app may keep
   * its theme in this browser (a switch pressed once), which the browser the pictures are taken in knows nothing of:
   * where the two differ on a page that is live, the pictures are asked for in the theme seen here.
   */
  const themeOf = (id: string): ShownTheme | null => {
    const s = frames?.getState();
    if (!s) return null;
    const asked = themeAsked(s, id);
    if (asked) return asked;
    const here = (x: string) => (plain.get(x) && s.shown[x] && plain.get(x) !== s.shown[x] ? s.shown[x] : null);
    if (s.shown[id] && plain.has(id)) return here(id);
    for (const x of Object.keys(s.shown)) {
      const t = here(x);
      if (t && t !== plain.get(id)) return t;
    }
    return null;
  };

  /** Where frame `id`'s picture is now, or null for a frame with no page (a draft, a route that needs an example). */
  const pathOf = (id: string): string | null => {
    const f = doc.getState().frames.find((x) => x.id === id);
    if (!f || f.draft || !f.src) return null;
    const u = new URL(f.src, globalThis.location?.href);
    const option = id === "option-now" ? undefined : /^option-([^~]+)/.exec(id)?.[1];
    return canvasShotPath(base, {
      route: u.pathname + u.search,
      ...(option ? { option } : {}),
      w: f.w,
      h: f.h,
      theme: themeOf(id),
      v: `${SHOT_BOOT}-${reloads}`,
    });
  };
  /** Lets go of a picture nothing shows any more. */
  const drop = (id: string, url: string) => {
    if (shown.get(id)?.url === url || good.get(id) === url) return;
    setTimeout(() => URL.revokeObjectURL(url), 5000); // an <img> may still be fading out on it
  };
  const forget = (id: string) => {
    for (const url of new Set([shown.get(id)?.url, good.get(id)])) {
      shown.delete(id);
      good.delete(id);
      if (url) drop(id, url);
    }
  };
  const ask = async (id: string, path: string) => {
    const stop = new AbortController();
    asking.set(id, stop);
    sound.delete(id);
    try {
      const r = await fetch(path, { signal: stop.signal });
      if (r.status !== 200) throw new Error(`${r.status}`);
      const note = r.headers.get(NOTE);
      if (!new URLSearchParams(path.split("?")[1]).has("theme")) plain.set(id, r.headers.get(THEME));
      if (note === "blank") {
        // Empty to the end: an older picture would no longer be true.
        const old = shown.get(id);
        const t = tries.get(id);
        if (old && t?.path === path && t.n >= MAX_TRIES - 1) {
          shown.delete(id);
          drop(id, old.url);
        }
        throw new Error("the page was still empty");
      }
      if ((note === "crashed" || note === "missing") && good.has(id)) {
        const t = tries.get(id);
        if (working() || t?.path !== path || t.n < MAX_TRIES - 1) throw new Error("the page is broken");
      }
      const url = URL.createObjectURL(await r.blob());
      const was = shown.get(id);
      shown.set(id, { path, url });
      if (note === "missing") missing.add(id);
      else missing.delete(id);
      if (note === "crashed") crashed.add(id);
      else crashed.delete(id);
      const wasGood = good.get(id);
      if (!note) good.set(id, url);
      if (was) drop(id, was.url);
      if (wasGood && wasGood !== was?.url) drop(id, wasGood);
      // Still loading when it was taken: shown meanwhile, and taken once more.
      if (note === "busy") {
        tell(id);
        throw new Error("the page was still loading");
      }
      // A server that is only just starting may fail once.
      if (note === "crashed" && tries.get(id)?.path !== path) {
        tell(id);
        throw new Error("the page has an error");
      }
      tries.delete(id);
      if (!note) sound.add(id);
    } catch {
      if (!stop.signal.aborted) {
        const t = tries.get(id);
        // The others go first meanwhile.
        const failed = { path, n: (t?.path === path ? t.n : 0) + (working() ? 0 : 1), waits: true };
        tries.set(id, failed);
        setTimeout(
          () => {
            failed.waits = false;
            if (!gone) next();
          },
          working() ? RETRY_MS * 3 : RETRY_MS,
        );
      }
    }
    asking.delete(id);
    if (gone) return;
    tell(id);
    next();
  };
  const next = () => {
    const ids = doc.getState().frames.map((f) => f.id);
    for (const id of [...shown.keys()])
      if (!ids.includes(id)) {
        missing.delete(id);
        crashed.delete(id);
        forget(id);
      }
    // A version that was kept or thrown away: its picture is wanted no more.
    for (const [id, a] of asking) if (!ids.includes(id)) a.abort();
    // One that failed goes behind the pages not asked for yet: each try may take the daemon many seconds.
    const wanted = ids.map((id) => ({ id, path: pathOf(id) }));
    const failed = ({ id, path }: (typeof wanted)[number]) => (tries.get(id)?.path === path ? tries.get(id)!.n : 0);
    wanted.sort((a, b) => failed(a) - failed(b));
    for (const { id, path } of wanted) {
      if (asking.size >= MAX_ASKED) return;
      const t = tries.get(id);
      const again = t?.path === path;
      if (!path || asking.has(id) || (shown.get(id)?.path === path && !again) || (again && (t.waits || t.n >= MAX_TRIES))) continue;
      void ask(id, path);
    }
  };

  const refresh = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      reloads++;
      next();
    }, RELOAD_TILE_DELAY_MS);
  };
  const loaded = new WeakSet<object>();
  const NO_SOURCE = {};
  const onMessage = (e: MessageEvent) => {
    if (!isReloadMessage(e.data) || isIgnoredFrameWindow(e.source)) return;
    if ((e.data as { type?: unknown }).type !== HOT_UPDATE_MESSAGE) {
      const from = (e.source as object | null) ?? NO_SOURCE;
      if (!loaded.has(from)) {
        loaded.add(from);
        // The app runs: a page that had no picture may have one now.
        for (const [id, t] of tries) if (t.n >= MAX_TRIES) tries.delete(id);
        return next();
      }
    }
    refresh();
  };
  /** Set once somebody listens: a source nobody draws from asks for nothing. */
  let stops: Array<(() => void) | undefined> | undefined;
  return {
    get: (id) => shown.get(id)?.url ?? null,
    failed: (id) => !shown.has(id) && (tries.get(id)?.n ?? 0) >= MAX_TRIES,
    missing: (id) => missing.has(id),
    crashed: (id) => crashed.has(id),
    sound: (id) => sound.has(id),
    good: (id) => good.get(id) ?? null,
    subscribe(l) {
      listeners.add(l);
      if (!stops) {
        globalThis.addEventListener?.("message", onMessage);
        const os = globalThis.matchMedia?.("(prefers-color-scheme: dark)");
        os?.addEventListener?.("change", next);
        stops = [doc.subscribe(next), frames?.subscribe(next), () => os?.removeEventListener?.("change", next)];
        next();
      }
      return () => void listeners.delete(l);
    },
    refresh,
    dispose() {
      gone = true;
      for (const a of asking.values()) a.abort();
      clearTimeout(timer);
      stops?.forEach((stop) => stop?.());
      globalThis.removeEventListener?.("message", onMessage);
      for (const url of new Set([...[...shown.values()].map((s) => s.url), ...good.values()])) URL.revokeObjectURL(url);
      shown.clear();
      good.clear();
    },
  };
}
