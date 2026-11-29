/**
 * Check in Chrome, the flow (#235; master doc › E04 Frames, FR-11 frame menu "Check in Chrome"): what the frame
 * menu, the multi-selection menu and the command palette all call, so each entry is one line.
 *
 * - `targetsFor(ids)` is what the entry checks to be enabled: a draft, a frame off the app's origin or no running
 *   app gives nothing to open, and an entry with no targets shows `aria-disabled` instead of a silent no-op.
 * - `check(ids)` reads the doc and the app URL synchronously and calls `checkInChrome` with no await before it: in a
 *   browser tab the windows must open in the click's own task or the pop-up blocker stops them all.
 * - A result that didn't open leaves one notice (`ChromeNotice`): the sentence from `openFailureText`, plus "Open in
 *   your default browser" only when Chrome itself failed (`chrome-failed`). A blocked pop-up's fallback would be the
 *   same `window.open`, and a failed default browser has nothing after it, so those two are text only.
 *
 * The notice is per editor mount (a store per view store), never in `view.ts`: it is nobody's state but this flow's.
 */
import { createStore, type StoreApi } from "zustand/vanilla";
import type { DocStore } from "../doc.js";
import type { SessionStore } from "../session.js";
import type { ViewStore } from "../view.js";
import { checkInChrome, chromeTargets, openFailureText, openInDefaultBrowser, type ChromeTarget, type OpenResult } from "./checkInChrome.js";

export interface ChromeNotice {
  /** The one sentence, plain words and no URL (Simple shows it as is). */
  text: string;
  /** The pages to offer in the default browser; empty when there is no fallback to offer. */
  fallback: readonly ChromeTarget[];
}

export interface ChromeNoticeState {
  notice: ChromeNotice | null;
  show: (r: OpenResult, targets: readonly ChromeTarget[]) => void;
  dismiss: () => void;
}

export type ChromeNoticeStore = StoreApi<ChromeNoticeState>;

export function createChromeNoticeStore(): ChromeNoticeStore {
  return createStore<ChromeNoticeState>()((set) => ({
    notice: null,
    show: (r, targets) => {
      const text = openFailureText(r);
      set({ notice: text ? { text, fallback: r === "chrome-failed" ? [...targets] : [] } : null });
    },
    dismiss: () => set({ notice: null }),
  }));
}

const stores = new WeakMap<ViewStore, ChromeNoticeStore>();

/** The notice store of one editor mount, keyed on its view store. */
export function chromeNoticeStoreOf(view: ViewStore): ChromeNoticeStore {
  let s = stores.get(view);
  if (!s) {
    s = createChromeNoticeStore();
    stores.set(view, s);
  }
  return s;
}

export interface CheckInChromeFlow {
  /** The pages Check in Chrome would open for these frames, in their order; empty = the entry is disabled. */
  targetsFor: (ids: readonly string[]) => ChromeTarget[];
  /** Opens them, one window per frame. Call it from the click handler itself, with nothing awaited before it. */
  check: (ids: readonly string[]) => Promise<OpenResult>;
  /** The notice's button: the same pages in the default browser. Call it from that button's click, as `check`. */
  openDefault: () => Promise<OpenResult>;
}

export function checkInChromeFlow(doc: DocStore, session: SessionStore, notices: ChromeNoticeStore, win?: Window): CheckInChromeFlow {
  const targetsFor = (ids: readonly string[]) => chromeTargets(doc.getState().frames, ids, session.getState().app.url);
  return {
    targetsFor,
    check: async (ids) => {
      const targets = targetsFor(ids);
      if (!targets.length) return "opened";
      notices.getState().dismiss();
      const r = await checkInChrome(targets, win ?? window);
      notices.getState().show(r, targets);
      return r;
    },
    openDefault: async () => {
      const targets = notices.getState().notice?.fallback ?? [];
      if (!targets.length) return "opened";
      const r = await openInDefaultBrowser(targets, win ?? window);
      notices.getState().show(r, targets);
      return r;
    },
  };
}
