/**
 * Check in Chrome in React (#235; master doc › E04 Frames, FR-11; E10 Composer, CM-3b): the palette's
 * `/check-in-chrome` and the one-sentence notice when something didn't open.
 *
 * - The frame menu's row calls the host's `openInChrome` slot with the frame, or with the whole selection when the
 *   frame is in it (FrameMenu.tsx); `useCheckInChromeCommand()` puts the same action in the composer's `/` list for
 *   the current selection. Both run in the click's (or Enter's) own task: the host reads the frames and the app's URL
 *   synchronously and opens before any await (a browser tab's pop-up blocker needs the gesture).
 * - `<ChromeNotice />` goes once in the editor (Canvas.tsx), because the menu closes on the click and the notice
 *   outlives it. It is a quiet banner (SF-6, `.v-banner--quiet`), top centre: plain words and no URL, the same in
 *   Simple. When Chrome couldn't be opened it offers "Open in default browser". The kit's toast (SF-4, #525) is the
 *   better home once it lands; the banner is what the kit ships today.
 */
import { useEffect } from "react";
import { useStore } from "zustand";
import "@inspa/kit/surfaces.css";
import "./chrome-notice.css";
import { registerCommand } from "../composer/commands.js";
import { useViewApi } from "../stores.js";
import { chromeCheckFor } from "./chromeCheck.js";
import { useFrameCommands } from "./facts.js";

/** The palette's name for Check in Chrome (typed after the slash). */
export const CHROME_COMMAND = "check-in-chrome";

/**
 * Registers `/check-in-chrome` while the host offers Check in Chrome (never a row that does nothing): it opens the
 * selected frames, read at run time, one window each; with nothing selected the notice says to select one.
 */
export function useCheckInChromeCommand(): void {
  const open = useFrameCommands().openInChrome;
  const view = useViewApi();
  useEffect(() => {
    if (!open) return;
    return registerCommand({
      name: CHROME_COMMAND,
      description: "open the selected frames in Chrome",
      run: () => {
        const ids = view.getState().selection;
        if (ids.length) open(ids);
        else void chromeCheckFor(window).getState().run([], [], null);
      },
    });
  }, [open, view]);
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
        <button type="button" className="p" data-testid="editor-chrome-open-default" onClick={() => void openDefault()}>
          Open in default browser
        </button>
      ) : null}
      <button type="button" onClick={dismiss}>
        Dismiss
      </button>
    </div>
  );
}
