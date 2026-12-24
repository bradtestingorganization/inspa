/** Focus, one page open alone: its size and state in a bar over it, and its name in the top bar. */
import { useContext, useEffect, useRef, useSyncExternalStore } from "react";
import { Seg } from "../designs/Seg.js";
import { bare, pagesOf } from "../designs/model.js";
import type { Frame } from "../doc.js";
import { OverlayContext } from "../overlay/selection.js";
import { tip } from "../surfaces/tips.js";
import { undoRouter } from "../undo/undoRouter.js";
import { useDoc, useView, useViewApi } from "../stores.js";
import { useAppViewports, useFrameCommands, useFrameFacts } from "./facts.js";
import { currentState, menuStates, simpleLabel } from "./states.js";
import { SizeFields } from "./SizeFields.js";
import { canvasSizes, makeRoom, noteTyped, sizeRows } from "./sizes.js";
import "./pages.css";

function useOpenPage(): Frame | null {
  const id = useView((s) => s.focusedFrame);
  return useDoc((s) => (id ? (s.frames.find((f) => f.id === id) ?? null) : null));
}

export function OpenPageBar() {
  const page = useOpenPage();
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
  const view = useViewApi();
  const facts = useFrameFacts(page.id);
  const { resize, move, switchState } = useFrameCommands();
  useFollowLinks(page);
  const frames = useDoc((s) => s.frames);
  const sizes = sizeRows(useAppViewports(), true, page.h, canvasSizes(page, frames)).sort((a, b) => b.width - a.width);
  const setSize = (w: number, h: number) => {
    noteTyped(page.id, w, h);
    undoRouter.asOne(() => {
      for (const m of move ? makeRoom(page, w, h, frames) : []) move!(m.id, m.x, m.y);
      resize?.(page.id, w, h);
    });
  };
  const states = facts && !facts.statesPending ? menuStates(facts.states, true) : [];
  const now = facts?.states.find((s) => s.id === currentState(facts));
  const shown = states.find((s) => now && simpleLabel(s) === simpleLabel(now));
  return (
    <div className="ed-isl pg-bar pg-open" role="toolbar" aria-label={`${page.name}, open alone`} data-testid="open-page-bar">
      {resize && (
        <Seg
          label="Size"
          testId="open-page-size"
          value={sizes.find((d) => d.width === page.w)?.label ?? null}
          options={sizes.map((d) => [d.label, d.label] as const)}
          onPick={(v) => {
            const d = sizes.find((x) => x.label === v)!;
            resize(page.id, d.width, d.height);
          }}
        />
      )}
      {resize ? <SizeFields key={page.id} w={page.w} h={page.h} onSize={setSize} /> : <span className="ed-mono pg-w">{page.w}</span>}
      <i aria-hidden="true" />
      {switchState && states.length > 1 && (
        <>
          <Seg
            label="State"
            testId="open-page-state"
            value={shown?.id ?? ""}
            options={states.map((s) => [s.id, simpleLabel(s) === "Problem" ? "Error" : simpleLabel(s)] as const)}
            onPick={(id) => switchState(page.id, id)}
          />
          <i aria-hidden="true" />
        </>
      )}
      <button
        type="button"
        className="ed-tool pg-all"
        {...tip("Back to every page", "Esc")}
        data-testid="open-page-all"
        onClick={() => view.getState().focusFrame(null)}
      >
        Show all pages
      </button>
    </div>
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
