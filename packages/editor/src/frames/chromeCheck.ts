/**
 * The Check in Chrome action (#235; master doc › E04 Frames, FR-11 frame menu): what the frame menu's "Check in
 * Chrome" item, the multi-selection menu and the palette call, on top of the pure helpers in `checkInChrome.ts`.
 *
 * `run(frames, ids, appUrl)` builds one target per selected frame and opens them. Everything that opens a window
 * happens in the caller's own task, before the first await, so a browser tab's pop-up blocker lets it through: call
 * it straight from the click handler, never after an awaited command or RPC (read `appUrl` synchronously, from the
 * session store's state, at the click). What didn't open becomes `notice`, one plain sentence with no URL (Simple
 * shows the same words): when Chrome couldn't be opened it offers the default browser (`openDefault`), and when no
 * frame had a page to open it says why instead of doing nothing.
 *
 * The state is per person and per window, never in the doc or the view store: `chromeCheckFor(win)` makes one
 * small store per window on first use, which the action hook and the notice share.
 */
import { createStore, type StoreApi } from "zustand/vanilla";
import { checkInChrome, chromeTargets, openFailureText, openInDefaultBrowser, type ChromeFrame, type ChromeTarget, type OpenResult } from "./checkInChrome.js";

/** No app running: nothing has a page to open yet. */
export const NO_APP = "Start the app first, then open this in Chrome.";
/** The app runs, but none of the frames is a page of it (a draft, or a frame off the app's address). */
export const NO_PAGE = "This frame has no page in the app to open yet.";
export const NO_PAGES = "These frames have no page in the app to open yet.";
/** The palette's Check in Chrome with nothing selected. */
export const NO_SELECTION = "Select a frame first, then open it in Chrome.";

export interface ChromeNotice {
  text: string;
  /** Chrome couldn't be opened: offer the default browser for the same frames. */
  offerDefault: boolean;
}

/** `empty`: no frame had a page to open (the notice says why). */
export type ChromeRunResult = OpenResult | "empty";

export interface ChromeCheckState {
  notice: ChromeNotice | null;
  /** The pages the last run tried, for the default-browser fallback. */
  targets: readonly ChromeTarget[];
  /** Opens the frames `ids` (in that order) in Chrome. Call it in the click's own task. */
  run: (frames: readonly ChromeFrame[], ids: readonly string[], appUrl: string | null | undefined) => Promise<ChromeRunResult>;
  /** The fallback the notice offers: the last run's pages in the default browser. Call it in the click's own task. */
  openDefault: () => Promise<OpenResult>;
  dismiss: () => void;
}

export type ChromeCheckStore = StoreApi<ChromeCheckState>;

export function createChromeCheck(win: Window): ChromeCheckStore {
  // Each run or fallback takes a turn; a result that comes back after a newer one started (or after Dismiss) says nothing.
  let turn = 0;
  return createStore<ChromeCheckState>((set, get) => {
    const report = (mine: number, r: OpenResult, offerDefault: boolean) => {
      if (mine !== turn) return;
      const text = openFailureText(r);
      set({ notice: text ? { text, offerDefault } : null });
    };
    return {
      notice: null,
      targets: [],
      run: async (frames, ids, appUrl) => {
        const mine = ++turn;
        const targets = chromeTargets(frames, ids, appUrl);
        if (!targets.length) {
          const text = !ids.length ? NO_SELECTION : !appUrl ? NO_APP : ids.length > 1 ? NO_PAGES : NO_PAGE;
          set({ targets, notice: { text, offerDefault: false } });
          return "empty";
        }
        set({ targets, notice: null });
        // No await before this call: its windows open now, in the click's task.
        const r = await checkInChrome(targets, win);
        report(mine, r, r === "chrome-failed");
        return r;
      },
      openDefault: async () => {
        const mine = ++turn;
        const { targets } = get();
        set({ notice: null });
        const r = await openInDefaultBrowser(targets, win);
        report(mine, r, false);
        return r;
      },
      dismiss: () => {
        turn++;
        if (get().notice) set({ notice: null });
      },
    };
  });
}

const perWindow = new WeakMap<Window, ChromeCheckStore>();

/** The one Check in Chrome store of a window (made on first use). */
export function chromeCheckFor(win: Window): ChromeCheckStore {
  let store = perWindow.get(win);
  if (!store) {
    store = createChromeCheck(win);
    perWindow.set(win, store);
  }
  return store;
}
