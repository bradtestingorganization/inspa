/** Focus, one page open alone: its size and state in a bar over it, and the way back and its name in the top bar. */
import { useContext, useEffect, useRef, useSyncExternalStore } from "react";
import { bare, pagesOf } from "../designs/model.js";
import type { Frame } from "../doc.js";
import { OverlayContext } from "../overlay/selection.js";
import { tip } from "../surfaces/tips.js";
import { useDoc, useView, useViewApi } from "../stores.js";
import { useFrameFacts } from "./facts.js";
import { SizePicker, StatePicker } from "./OpenPageMenus.js";
import { useSpreadKey, useStateKeys } from "./useStateKeys.js";
import "./pages.css";

function useOpenPage(): Frame | null {
  const id = useView((s) => s.focusedFrame);
  return useDoc((s) => (id ? (s.frames.find((f) => f.id === id) ?? null) : null));
}

export function OpenPageBar() {
  const page = useOpenPage();
  useSpreadKey();
  const hidden = useView((s) => s.chromeHidden || s.historyViewing !== null || s.sheet === "compare");
  return page && !hidden ? <Bar page={page} /> : null;
}

const NOWHERE = { subscribe: () => () => undefined, getState: () => ({ landed: {} as Readonly<Record<string, string>> }) };

/** A link followed on the open page opens the page it goes to. A page that sends you on by itself (a sign-in) stays, and
 *  a version of a page isn't the page. */
function useFollowLinks(page: Frame) {
  const view = useViewApi();
  const overlay = useContext(OverlayContext) ?? NOWHERE;
  const landed = useSyncExternalStore(overlay.subscribe, () => overlay.getState().landed[page.id]);
  const frames = useDoc((s) => s.frames);
  const arrived = useRef<string | null>(null);
  useEffect(() => {
    if (!landed) return;
    if (bare(landed) === bare(page.route)) arrived.current = page.id;
    else if (arrived.current === page.id) {
      const to = pagesOf(frames).find((f) => !f.id.startsWith("option-") && bare(f.route) === bare(landed));
      if (to) view.getState().focusFrame(to.id);
    }
  }, [landed, page, frames, view]);
}

function Bar({ page }: { page: Frame }) {
  useFollowLinks(page);
  useStateKeys(page.id);
  const pending = useFrameFacts(page.id)?.statesPending;
  return (
    <div
      className="ed-isl pg-bar pg-open"
      role="toolbar"
      aria-label={`${page.name}, open alone`}
      data-testid="open-page-bar"
      data-pending={pending ? "" : undefined}
    >
      <SizePicker page={page} />
      <StatePicker page={page} />
    </div>
  );
}

/** Out of the open page, at the start of the top bar, in Home's place: one level up from a page is all of them. */
export function BackToPages() {
  const view = useViewApi();
  return (
    <button
      type="button"
      className="ed-tb ed-press ed-back"
      {...tip("Back to every page", "Esc")}
      data-testid="open-page-back"
      onClick={() => view.getState().focusFrame(null)}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M7 3.5L2.5 8 7 12.5M3 8h10.5" />
      </svg>
      Back
    </button>
  );
}

/** The open page's name in the top bar; picking another one opens that instead. */
export function PageCrumb() {
  const page = useOpenPage();
  const pages = useDoc((s) => s.frames);
  const view = useViewApi();
  if (!page) return null;
  return (
    <>
      <span className="ed-quiet" aria-hidden="true">
        /
      </span>
      <select
        className="pg-crumb"
        aria-label="Open page"
        data-testid="open-page-pick"
        value={page.id}
        onChange={(e) => view.getState().focusFrame(e.target.value)}
      >
        {pages.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </>
  );
}
