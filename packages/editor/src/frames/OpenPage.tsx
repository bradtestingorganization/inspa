/** Focus, one page or drawn screen open alone: the way back, its size and its state in a bar over it, and its name in the top bar. */
import { useContext, useEffect, useRef, useSyncExternalStore } from "react";
import { bare, pagesOf } from "../designs/model.js";
import type { Frame } from "../doc.js";
import { OverlayContext } from "../overlay/selection.js";
import { useDrawnScreens, type DrawnScreen } from "../scene/alone.js";
import { tip } from "../surfaces/tips.js";
import { useDoc, useView, useViewApi } from "../stores.js";
import { useFrameFacts } from "./facts.js";
import { SizePicker, StatePicker } from "./OpenPageMenus.js";
import { sizeText } from "./sizes.js";
import { useSpreadKey, useStateKeys } from "./useStateKeys.js";
import "./pages.css";

function useOpenPage(): Frame | null {
  const id = useView((s) => s.focusedFrame);
  return useDoc((s) => (id ? (s.frames.find((f) => f.id === id) ?? null) : null));
}

/** The drawn screen that is open alone. */
function useOpenDrawing(): DrawnScreen | null {
  const id = useView((s) => s.focusedFrame);
  return useDrawnScreens().find((s) => s.id === id) ?? null;
}

export function OpenPageBar() {
  const page = useOpenPage();
  const drawn = useOpenDrawing();
  useSpreadKey();
  const hidden = useView((s) => s.chromeHidden || s.historyViewing !== null || s.sheet === "compare");
  if (hidden) return null;
  if (page) return <Bar page={page} />;
  return drawn ? (
    <div className="ed-isl pg-bar pg-open" role="toolbar" aria-label={`${drawn.name}, open alone`} data-testid="open-page-bar">
      <BackToPages />
      <i aria-hidden="true" />
      <span className="ed-mono pg-w">{sizeText(Math.round(drawn.w), Math.round(drawn.h))}</span>
    </div>
  ) : null;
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
      <BackToPages />
      <i aria-hidden="true" />
      <SizePicker page={page} />
      <StatePicker page={page} />
    </div>
  );
}

/** Out of the open page, before its size: all of them again. */
function BackToPages() {
  const view = useViewApi();
  return (
    <button
      type="button"
      className="ed-tool ed-back"
      aria-label="Back to every page"
      {...tip("Back to every page", "Esc")}
      data-testid="open-page-back"
      onClick={() => view.getState().focusFrame(null)}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M7 3.5L2.5 8 7 12.5M3 8h10.5" />
      </svg>
    </button>
  );
}

/** The open page's name in the top bar; picking another one opens that instead. */
export function PageCrumb() {
  const page = useOpenPage();
  const drawn = useOpenDrawing();
  const pages = useDoc((s) => s.frames);
  const drawings = useDrawnScreens();
  const view = useViewApi();
  const open = page ?? drawn;
  if (!open) return null;
  const list = pages.map((p) => (
    <option key={p.id} value={p.id}>
      {p.name}
    </option>
  ));
  return (
    <>
      <span className="ed-quiet" aria-hidden="true">
        /
      </span>
      <select
        className="pg-crumb"
        aria-label="Open page"
        data-testid="open-page-pick"
        value={open.id}
        onChange={(e) => {
          const { focusFrame, focusDrawing } = view.getState();
          const id = e.target.value;
          if (drawings.some((d) => d.id === id)) focusDrawing(id);
          else focusFrame(id);
        }}
      >
        {drawings.length ? (
          <>
            <optgroup label="Pages">{list}</optgroup>
            <optgroup label="Drawings">
              {drawings.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </optgroup>
          </>
        ) : (
          list
        )}
      </select>
    </>
  );
}
