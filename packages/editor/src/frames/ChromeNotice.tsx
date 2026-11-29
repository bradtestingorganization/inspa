/**
 * Check in Chrome in React (#235): `useCheckInChrome()` gives a menu entry its `check(ids)` and `targetsFor(ids)`
 * (see `chromeNotice.ts`), and `<ChromeNotice />`, mounted once in the editor, shows the one sentence when a page
 * couldn't open: the kit's quiet `.v-banner` top centre (SF-6 banner), with "Open in your default browser" when
 * Chrome itself failed, and Close. It binds no keys: Esc stays the menus'.
 */
import { useContext, useMemo } from "react";
import { useStore } from "zustand";
import "@inspa/kit/surfaces.css";
import { EditorContext } from "../stores.js";
import { checkInChromeFlow, chromeNoticeStoreOf, type CheckInChromeFlow } from "./chromeNotice.js";
import "./chrome-notice.css";

function useEditor() {
  const ctx = useContext(EditorContext);
  if (!ctx) throw new Error("@inspa/editor: no <Editor> above this component");
  return ctx;
}

/** The Check in Chrome flow for this editor. In a click handler, call `check(ids)` first, with nothing awaited before it. */
export function useCheckInChrome(win?: Window): CheckInChromeFlow {
  const { doc, session, view } = useEditor();
  return useMemo(() => checkInChromeFlow(doc, session, chromeNoticeStoreOf(view), win), [doc, session, view, win]);
}

export function ChromeNotice({ win }: { win?: Window }) {
  const { view } = useEditor();
  const store = chromeNoticeStoreOf(view);
  const notice = useStore(store, (s) => s.notice);
  const flow = useCheckInChrome(win);
  if (!notice) return null;
  return (
    <div className="v-banner v-banner--quiet ed-chrome-notice" role="status" data-testid="chrome-notice">
      {notice.text}
      {notice.fallback.length > 0 && (
        <button type="button" className="p" onClick={() => void flow.openDefault()}>
          Open in your default browser
        </button>
      )}
      <button type="button" onClick={() => store.getState().dismiss()}>
        Close
      </button>
    </div>
  );
}
