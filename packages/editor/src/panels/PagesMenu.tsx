/** Pages, in the bottom tool bar: every page and prototype in a list over the canvas (ScreensPanel, PrototypePanel). */
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { PrototypePanel } from "../drafts/PrototypePanel.js";
import { picking } from "../frames/picking.js";
import { editingByHand } from "../view.js";
import { usePrototypes } from "../drafts/prototypes.js";
import type { SnapshotSource } from "../snapshots.js";
import { useView, useViewApi } from "../stores.js";
import { Popover } from "../surfaces/Popover.js";
import { tip } from "../surfaces/tips.js";
import { createPanelCamera } from "./flights.js";
import { canvasSize } from "./PanelHeader.js";
import { ScreensPanel } from "./ScreensPanel.js";

export function PagesButton({ snapshots }: { snapshots?: SnapshotSource }) {
  const view = useViewApi();
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [camera] = useState(() => createPanelCamera(view, () => canvasSize(button.current)));
  useEffect(() => () => camera.stop(), [camera]);
  const proto = usePrototypes((s) => s.list.find((p) => p.slug === s.open));
  const anchor = useCallback(() => button.current, []);

  // Over the second bar, while there is one: what to do with the picked pages, the drawing tools, or your edits.
  const above = useView((s) => picking(s) || s.draw !== null || s.drawSelection.length > 0 || editingByHand(s));

  // It gives way to what was picked in it: a page alone, a window, the message box, the library.
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const offView = view.subscribe((s, prev) => {
      if (s.focusedFrame !== prev.focusedFrame || s.sheet !== prev.sheet || s.canvas !== prev.canvas || s.chromeHidden) close();
    });
    const onFocus = (e: FocusEvent) => (e.target as Element | null)?.closest?.(".ed-side") && close();
    document.addEventListener("focusin", onFocus);
    return () => {
      offView();
      document.removeEventListener("focusin", onFocus);
    };
  }, [open, view]);

  return (
    <>
      <button
        ref={button}
        type="button"
        className="ed-tool"
        aria-label="Pages"
        aria-haspopup="dialog"
        aria-expanded={open}
        {...tip("Every page and prototype")}
        data-testid="pages-open"
        onClick={() => setOpen(!open)}
      >
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M5 2.5h7a1.5 1.5 0 0 1 1.5 1.5v7M4 5h5.5A1.5 1.5 0 0 1 11 6.5v5.5a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 12V6.5A1.5 1.5 0 0 1 4 5z" />
        </svg>
      </button>
      {open &&
        createPortal(
          // The bar is moved by a transform, which would move the list with it.
          <Popover
            anchor={anchor}
            label="Pages"
            role="dialog"
            testId="pages-list"
            className="ed-pages"
            gap={above ? 66 : 13}
            keepOpenOn=".ed-more-menu, .pg-bar"
            onClose={() => setOpen(false)}
          >
            {proto ? <PrototypePanel key={proto.slug} proto={proto} /> : <ScreensPanel camera={camera} {...(snapshots ? { snapshots } : {})} />}
          </Popover>,
          button.current!.closest(".ed") ?? document.body,
        )}
    </>
  );
}
