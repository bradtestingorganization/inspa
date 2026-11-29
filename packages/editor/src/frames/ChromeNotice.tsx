/**
 * Check in Chrome in React (#235; master doc › E04 Frames, FR-11): the hook the frame menu's item, the
 * multi-selection menu and the palette call, and the one-sentence notice when something didn't open.
 *
 * - `useCheckInChrome()` gives `(ids) => void`. Call it straight from the click handler: it reads the frames and the
 *   app's URL now, synchronously, and opens before any await (a browser tab's pop-up blocker needs the click's task).
 *   Never put an awaited command or RPC in front of it.
 * - `<ChromeNotice />` goes once in the editor, beside the menus (the frame menu's ticket, #490, mounts it with the
 *   item), because the menu closes on the click and the notice outlives it. It is a quiet banner (SF-6, `.v-banner--quiet`), top centre: plain words and no URL, the same
 *   in Simple. When Chrome couldn't be opened it offers "Open in default browser". The kit's toast (SF-4, #525) is
 *   the better home once it lands; the banner is what the kit ships today.
 */
import { useCallback } from "react";
import { useStore } from "zustand";
import "@inspa/kit/surfaces.css";
import "./chrome-notice.css";
import { useDoc, useSessionApi } from "../stores.js";
import { chromeCheckFor } from "./chromeCheck.js";

/** Opens the frames `ids` (in that order) in Chrome, one window each. */
export function useCheckInChrome(): (ids: readonly string[]) => void {
  const frames = useDoc((s) => s.frames);
  const session = useSessionApi();
  return useCallback(
    (ids: readonly string[]) => {
      void chromeCheckFor(window).getState().run(frames, ids, session.getState().app.url);
    },
    [frames, session],
  );
}

export function ChromeNotice() {
  const store = chromeCheckFor(window);
  const notice = useStore(store, (s) => s.notice);
  if (!notice) return null;
  const { openDefault, dismiss } = store.getState();
  return (
    <div className="v-banner v-banner--quiet ed-chrome-notice" role="status" data-testid="editor-chrome-notice">
      {notice.text}
      {notice.offerDefault ? (
        <button type="button" className="p" data-testid="editor-chrome-default" onClick={() => void openDefault()}>
          Open in default browser
        </button>
      ) : null}
      <button type="button" onClick={dismiss}>
        Dismiss
      </button>
    </div>
  );
}
