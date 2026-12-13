/**
 * The inspector (master doc › E09 Inspector; #545, #312 slice 3 part 1): a kit panel (@inspa/kit/inspector.css,
 * `.v-insp`) on the right of the canvas that opens when something is selected and closes when nothing is.
 *
 * - IN-1 frame: 296 px (280 to 420 by dragging its left edge), 12 px from the right and 64 px from the top and the
 *   bottom. It slides in over 220 ms and leaves in 140 ms (the kit's [data-hidden] pose). It opens from the selection
 *   and binds no key of its own: Esc and a press on the empty canvas clear the selection, which closes it. A pin keeps
 *   it open; pinned with nothing selected it says "Select anything in your app" and nothing else. When it opens over
 *   the selection, the camera eases the selection clear by the overlap plus 24 px (E02 Geometry; glide.ts).
 * - IN-2 header: the kind icon (◇ a component, □ an element, a frame), the name as the code has it, the scope chip,
 *   then the source path and line in mono, which opens it in the editor app (`openSource`; disabled when the host
 *   has none). Simple: a plain name ("Status pill") and no path.
 * - IN-3 scope chip (scope.ts): "md · light", the size and theme the edit writes to; its menu records the choice in
 *   the inspector store. Hidden in Simple.
 * - IN-12 tabs: Design and Code. The Code tab is a placeholder in Pro until its slice; Simple has no tabs.
 * - IN-11 Used on, for a component instance: the screens it is on, six thumbnails and "+n"; the ones a Component
 *   edit changes are outlined; a click flies there and selects the frame. Simple: "Changes 11 pages".
 * - IN-15 contexts (context.ts): nothing, an element, a component instance, several things, a frame.
 * - SY-2: a labelled region, "Inspector". Focus never moves into it when the selection changes.
 *
 * Layout only in ./inspector.css; every part's look is the kit's.
 */
import "@inspa/kit/inspector.css";
import "@inspa/kit/menu.css";
import "./inspector.css";
import "./commands.js";
import { tip } from "../surfaces/tips.js";
import { CodeTab } from "./CodeTab.js";
import { StressSection } from "./Stress.js";
import { FrameRows } from "./FrameRows.js";
import { SlotsSection } from "./Structure.js";
import {
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { Frame } from "../doc.js";
import { useFrameCommands } from "../frames/facts.js";
import { checkInChrome, chromeTargets, openFailureText, openInDefaultBrowser, type OpenResult } from "../frames/checkInChrome.js";
import { OverlayContext, useOverlay, type ElementRef } from "../overlay/selection.js";
import { usePresence } from "../sheets/Sheet.js";
import { SegThumb, useSegThumb } from "./segThumb.js";
import { useCommands, useDoc, useSession, useView, useViewApi } from "../stores.js";
import { parseSrcLocation, usedOn, type BlastTarget } from "../usedOn.js";
import { frameOf, inspected, isOpen, multiSummary, multiTitle, sourceLabel, type Inspected } from "./context.js";
import { AppliesTo } from "./AppliesTo.js";
import { useFrameTree } from "../layers/LayersPanel.js";
import { usedOnSentence, type UsedOnFacts } from "./usedOnSentence.js";
import { appliesCounts, appliesOptions, appliesTarget, validAppliesTo, type AppliesFacts, type AppliesTo as AppliesChoice } from "./appliesToModel.js";
import { DesignSections } from "./Design.js";
import { DrawContext } from "./Draw.js";
import { PropsSection } from "./Props.js";
import { clearShift, clearShiftAll, elementRect, flyTo, frameRect, glide, panelRect, RAIL_EDGE } from "./glide.js";
import { scopeText, sizeOptions, themeOptions, type Scope, type SizeAt, type Theme } from "./scope.js";
import { useShortFold } from "../surfaces/shortFold.js";
import { INSPECTOR_MAX, INSPECTOR_MIN, useInspector, useInspectorApi } from "./store.js";
import { BreakpointsContext, useWriteScope } from "./writeScope.js";
import { NO_SNAPSHOTS, type SnapshotSource } from "../snapshots.js";
import { ThumbsContext, useThumb } from "./thumbs.js";
import { viewingNote } from "../history/readOnly.js";
import { activeTenant, slotWidthFor, type SlotTenant } from "../history/slot.js";
import { HistoryPanel } from "../history/HistoryPanel.js";
import { RunInspectorBody } from "../runs/RunInspector.js";
import type { RunsHost } from "../runs/Runs.js";
import { useLiquid } from "../useLiquid.js";
import { useFoldOrder } from "../windowSize.js";
import { liquid } from "@inspa/kit/motion";
import { useStore } from "zustand";

export interface InspectorProps {
  /** The widths the project's CSS declares (the host reads `/api/breakpoints`); none: Tailwind's default screens. */
  breakpoints?: readonly number[];
  /** Where Used on's thumbnails come from: the canvas's snapshot tiles (SH-3); none, empty tiles. */
  snapshots?: SnapshotSource;
  /** Runs host so the shared right slot can switch to the Run tenant in place (`T-INS-12`). */
  runs?: RunsHost;
}

/** IN-11: six thumbnails, then "+n". */
const THUMBS = 6;
/** A keyboard step of the width handle, in px. */
const WIDTH_STEP = 8;

/** The canvas under the chrome, to size camera moves. */
function canvasOf(el: Element | null): HTMLElement | null {
  return el?.closest(".ed")?.querySelector<HTMLElement>(".ed-canvas") ?? null;
}

/** Where the selection is on screen, for the camera's ease (the first element of several). */
function selectionRect(what: Inspected, cam: { x: number; y: number; zoom: number }) {
  if (what.kind === "frame") return frameRect(what.frame, cam);
  if (what.kind === "none" || !what.frame) return null;
  const el = what.kind === "multi" ? what.els[0] : what.el;
  return el ? elementRect(what.frame, el.box, cam) : null;
}

const EMPTY_RUNS_STORE = {
  getState: () => ({ inspecting: null as string | null }),
  subscribe: () => () => {},
} as unknown as RunsHost["store"];

export function Inspector({ breakpoints, snapshots = NO_SNAPSHOTS, runs }: InspectorProps) {
  const view = useViewApi();
  const store = useInspectorApi();
  const selection = useOverlay((s) => s.selection);
  const selected = useView((s) => s.selected);
  const sheet = useView((s) => s.sheet);
  const chromeHidden = useView((s) => s.chromeHidden);
  const frames = useDoc((s) => s.frames);
  const drawn = useView((s) => s.drawSelection);
  const runInspecting = useStore(runs?.store ?? EMPTY_RUNS_STORE, (s) => s.inspecting);
  const what = useMemo(() => inspected(selection, selected, frames, drawn), [selection, selected, frames, drawn]);
  // V3-07 / V3-10: one right-slot island hosts inspect, run, or history cleanly, keeping underlying selection intact.
  const hasSelection = isOpen(what, false);
  const tenant = activeTenant({ historyOpen: sheet === "history", runInspecting, hasSelection });
  const open = tenant !== null && !chromeHidden;
  // V3-12 fold order: from 1024 to 1279 the right slot opening folds the rail panel, and closing brings it back.
  useFoldOrder(view, tenant !== null);
  // V3-05 MO-ISL-2/3: ⌘\ hides it with the other islands (data-hidden, inert, its exit fade) but keeps it mounted.
  const { shown: present, closing } = usePresence(tenant ? true : null);

  // Remember last selection and tenant so an exit fade never slides out blank.
  const shown = useRef<Inspected>({ kind: "none" });
  if (hasSelection) shown.current = what;
  const shownTenant = useRef<SlotTenant>("inspect");
  if (tenant) shownTenant.current = tenant;
  const content = shown.current;
  const active = tenant ?? shownTenant.current;

  // E02 Geometry, MO-INS-1: opening the inspector over the selection eases the camera so the selection clears the sheet.
  const wasInspectOpen = useRef(false);
  useEffect(() => {
    const inspectOpen = active === "inspect" && open;
    const opening = inspectOpen && !wasInspectOpen.current;
    wasInspectOpen.current = inspectOpen;
    if (!opening) return;
    const canvas = document.querySelector<HTMLElement>(".ed .ed-canvas");
    const vw = canvas?.clientWidth ?? 0;
    const vh = canvas?.clientHeight ?? 0;
    if (!vw || !vh) return;
    const v = view.getState();
    const cam = v.camera;
    const panel = panelRect(vw, vh, store.getState().width);
    let dx: number;
    if (what.kind === "frame") {
      // Every selected frame, not only the first (#1157): the canvas yields when any of them is covered.
      const ids = new Set(v.selection);
      ids.add(what.frame.id);
      const rects = frames.filter((f) => ids.has(f.id)).map((f) => frameRect(f, cam));
      dx = clearShiftAll(rects.length ? rects : [frameRect(what.frame, cam)], panel, RAIL_EDGE);
    } else {
      const r = selectionRect(what, cam);
      dx = r ? clearShift(r, panel, RAIL_EDGE) : 0;
    }
    if (dx) glide(view, { ...cam, x: cam.x + dx });
  }, [active, open, what, view, store, frames]);

  if (!present || (active === "inspect" && content.kind === "none")) return null;
  return (
    <RightSlotSheet
      tenant={active}
      content={content}
      closing={closing}
      hidden={chromeHidden}
      breakpoints={breakpoints}
      snapshots={snapshots}
      runs={runs}
      onCloseHistory={() => view.getState().openSheet(null)}
    />
  );
}

/** The shared right-slot island, mounted while inspect, run, or history is active and for its exit fade (MO-INS-1/2, T-INS-12). */
function RightSlotSheet({
  tenant,
  content,
  closing,
  hidden,
  breakpoints,
  snapshots,
  runs,
  onCloseHistory,
}: {
  tenant: SlotTenant;
  content: Inspected;
  closing: boolean;
  /** ⌘\ hid the chrome: it fades out with the islands and takes no input, still mounted. */
  hidden: boolean;
  breakpoints: readonly number[] | undefined;
  snapshots: SnapshotSource;
  runs?: RunsHost;
  onCloseHistory: () => void;
}) {
  // SF-10: viewing a History step, the fields are read-only and a line says why.
  const viewingAt = useView((s) => s.historyViewing?.at ?? null);
  const width = useInspector((s) => s.width);
  const root = useRef<HTMLElement>(null);
  // V3-01 › enter, exit: in on the glide spring from its right edge, out on the 120 ms fade; liquid sets data-state.
  useLiquid(root, closing || hidden, { spring: "glide", origin: "100% 50%" });
  useShortFold(root);
  const w = slotWidthFor(tenant, width);
  useEffect(() => {
    const ed = root.current?.closest<HTMLElement>('[data-testid="editor"]');
    if (!ed) return;
    ed.style.setProperty("--ed-insp-cur", `${w}px`);
    return () => {
      ed.style.removeProperty("--ed-insp-cur");
    };
  }, [w]);
  return (
    <section
      ref={root}
      className="v-insp ed-insp"
      role="complementary"
      aria-label={tenant === "history" ? "History" : tenant === "run" ? "Run" : "Inspector"}
      data-region="inspector"
      data-testid="editor-inspector"
      data-tenant={tenant}
      data-slot={tenant === "inspect" ? "inspector" : tenant}
      data-context={tenant === "inspect" ? content.kind : tenant}
      aria-hidden={closing || hidden ? true : undefined}
      data-hidden={hidden ? "" : undefined}
      inert={closing || hidden}
      style={{ width: w }}
    >
      {tenant === "inspect" && <WidthGrip />}
      {tenant === "history" ? (
        <HistoryPanel onClose={onCloseHistory} runs={runs} />
      ) : tenant === "run" && runs ? (
        <ThumbsContext.Provider value={snapshots}>
          <RunInspectorBody host={runs} />
        </ThumbsContext.Provider>
      ) : content.kind !== "none" ? (
        <>
          {viewingAt && (
            <p className="ed-insp-viewing" role="status" data-testid="inspector-viewing">
              {viewingNote(viewingAt)}
            </p>
          )}
          <BreakpointsContext.Provider value={breakpoints}>
            <ThumbsContext.Provider value={snapshots}>
              <Body what={content} canvas={() => canvasOf(root.current)} />
            </ThumbsContext.Provider>
          </BreakpointsContext.Provider>
        </>
      ) : null}
    </section>
  );
}

/** IN-1: drag the left edge to 280 to 420 px; ← and → step it. The width follows the pointer directly. */
function WidthGrip() {
  const store = useInspectorApi();
  const width = useInspector((s) => s.width);
  const drag = useRef<{ id: number; x: number; w: number } | null>(null);
  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    // jsdom sends pointer events without a button; a browser always says which.
    if ((e.button ?? 0) !== 0) return;
    e.preventDefault();
    drag.current = { id: e.pointerId, x: e.clientX, w: store.getState().width };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // A synthetic pointer: moves over the handle still resize.
    }
  };
  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    store.getState().setWidth(d.w + (d.x - e.clientX));
  };
  const onUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== e.pointerId) return;
    drag.current = null;
  };
  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    store.getState().setWidth(store.getState().width + (e.key === "ArrowLeft" ? WIDTH_STEP : -WIDTH_STEP));
  };
  return (
    <div
      className="ed-insp-grip"
      role="separator"
      aria-orientation="vertical"
      aria-label="Inspector width"
      aria-valuemin={INSPECTOR_MIN}
      aria-valuemax={INSPECTOR_MAX}
      aria-valuenow={width}
      tabIndex={0}
      data-testid="editor-inspector-grip"
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onKeyDown={onKey}
    />
  );
}

/** V3-07 Header: close. It clears the selection, so the sheet leaves (as Esc on the canvas does). */
function CloseButton() {
  const view = useViewApi();
  const overlay = useContext(OverlayContext);
  return (
    <button
      type="button"
      className="ed-insp-pin"
      aria-label="Close inspector"
      {...tip("Close inspector", "Esc")}
      data-testid="editor-inspector-close"
      onClick={() => {
        overlay?.getState().select(null);
        view.getState().select(null);
      }}
    >
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" aria-hidden="true">
        <path d="M4 4l8 8M12 4l-8 8" />
      </svg>
    </button>
  );
}

/** IN-2: the kind icon. */
function KindIcon({ kind }: { kind: "component" | "element" | "frame" }) {
  const common = { viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.5, "aria-hidden": true } as const;
  return (
    <span className="ed-insp-kind" data-kind={kind} data-testid="editor-inspector-kind">
      {kind === "component" ? (
        <svg {...common} strokeLinejoin="round">
          <path d="M8 2.5L13.5 8 8 13.5 2.5 8z" />
        </svg>
      ) : kind === "element" ? (
        <svg {...common}>
          <rect x="3" y="3" width="10" height="10" rx="1" />
        </svg>
      ) : (
        <svg {...common}>
          <rect x="2" y="3" width="12" height="10" rx="1.5" />
        </svg>
      )}
    </span>
  );
}

function Body({ what, canvas }: { what: Exclude<Inspected, { kind: "none" }>; canvas: () => HTMLElement | null }) {
  if (what.kind === "frame") return <FrameContext frame={what.frame} />;
  if (what.kind === "drawn") return <DrawContext ids={what.ids} close={<CloseButton />} />;
  return <SelectionContext what={what} canvas={canvas} />;
}

function SelectionContext({ what, canvas }: { what: Exclude<Inspected, { kind: "none" | "frame" | "drawn" }>; canvas: () => HTMLElement | null }) {
  const commands = useCommands();
  const tab = useInspector((s) => s.tab);
  const store = useInspectorApi();
  const ids = useId();
  const frame = frameOf(what);
  const multi = what.kind === "multi";
  const el = multi ? what.els[0]! : what.el;
  // C07 (#1413): a shared section of an HTML/CSS project reads `<site-header>`, "all pages" and its partial's path.
  const sections = useDoc((s) => s.sections);
  const section = !multi && el.section ? (sections?.find((x) => x.name === el.section) ?? null) : null;
  const name = multi ? multiTitle(what.els.length) : section ? `<${section.name}>` : el.name;
  const kind = multi ? null : what.kind === "component" ? "component" : "element";
  const current = tab;
  const tabs: Array<{ id: "design" | "code"; label: string }> = [
    { id: "design", label: "Design" },
    { id: "code", label: "Code" },
  ];
  const onTabKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const next = current === "design" ? "code" : "design";
    store.getState().setTab(next);
    e.currentTarget.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
  };
  const track = useRef<HTMLDivElement>(null);
  // The tab this sheet opened on arrives with the sheet; a body only enters on its own once the tab has switched.
  const lastTab = useRef(current);
  const switched = useRef(false);
  if (lastTab.current !== current) {
    lastTab.current = current;
    switched.current = true;
  }
  // MO-INS-4: one thumb glides between Design and Code.
  useSegThumb(track, current);
  // MO-INS-3: another selection keeps the sheet's shape; its name and source crossfade in place.
  const who = multi ? `multi:${what.els.length}` : `${el.frameId}|${el.src}|${el.nth}`;
  return (
    <>
      <div className="v-ih" data-testid="editor-inspector-header">
        <div className="t">
          {kind && <KindIcon kind={kind} />}
          <span key={who} className="n ed-xfade" data-testid="editor-inspector-name">
            {name}
          </span>
          {section ? (
            <span className="v-scope" data-testid="editor-inspector-scope" title={`Changes every page that has <${section.name}>`}>
              {SECTION_SCOPE}
            </span>
          ) : (
            frame && <ScopeChip frame={frame} />
          )}
          <CloseButton />
        </div>
        {section ? (
          <span key={who} className="src ed-xfade" data-testid="editor-inspector-src" title={section.file}>
            {section.file}
          </span>
        ) : multi ? (
          <span key={who} className="src ed-xfade" data-testid="editor-inspector-src">
            {multiSummary(what.els)}
          </span>
        ) : (
          <SourceLine key={who} src={el.src} frame={frame} open={commands.openSource} />
        )}
      </div>
      {
        <div ref={track} className="v-iseg ed-seg ed-tabs" role="tablist" aria-label="Inspector tabs" onKeyDown={onTabKey}>
          <SegThumb />
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={`${ids}-${t.id}`}
              aria-selected={current === t.id}
              aria-controls={`${ids}-panel`}
              tabIndex={current === t.id ? 0 : -1}
              data-tab={t.id}
              data-testid={`editor-inspector-tab-${t.id}`}
              onClick={() => store.getState().setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
      }
      <TabBody key={current} id={`${ids}-panel`} labelledBy={`${ids}-${current}`} animate={switched.current}>
        {current === "code" ? (
          <CodeTab els={multi ? what.els : [what.el]} />
        ) : // IN-4 Applies to, then the Design sections (#547), then IN-11 Used on; IN-5 Props comes with the rest of #547.
        what.kind === "component" ? (
          <ComponentDesign el={what.el} frame={frame} canvas={canvas} />
        ) : (
          <>
            <DesignSections frame={frame} els={multi ? what.els : [what.el]} kind="element" />
            {multi && <UsedOnSection el={what.els[0]!} els={what.els} edit={null} canvas={canvas} />}
          </>
        )}
      </TabBody>
    </>
  );
}

/** MO-INS-4: a tab's body comes in on glide (y 6 → 0, from its top edge) as the thumb glides; the old one is gone at once. */
function TabBody({ id, labelledBy, animate, children }: { id: string; labelledBy: string; animate: boolean; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (animate && ref.current) void liquid.enter(ref.current, { spring: "glide", origin: "50% 0%" });
    // Only on mount: a body that stays is not entered again.
  }, []);
  return (
    <div ref={ref} className="ed-insp-body" role="tabpanel" id={id} aria-labelledby={labelledBy}>
      {children}
    </div>
  );
}

/** IN-2: the source path and line in mono; a click opens it in the editor app. */
function SourceLine({ src, frame, open }: { src: string; frame: Frame | null; open: ((src: string) => void) | undefined }) {
  const label = sourceLabel(src);
  return (
    <button
      type="button"
      className="src"
      data-testid="editor-inspector-src"
      // Like every command the host doesn't have yet: in place, aria-disabled, with a tooltip that says so.
      aria-disabled={open ? undefined : true}
      title={open ? `Open ${label} in your editor` : label}
      onClick={open ? () => open(src) : undefined}
    >
      {label.replace(/^.*\//, "")}
      {frame ? ` · on ${frame.name}` : ""}
    </button>
  );
}

/** C07 (#1413): the scope a shared section's edits have. */
const SECTION_SCOPE = "all pages";

/** IN-3: the scope chip and its menu. */
function ScopeChip({ frame }: { frame: Frame }) {
  const store = useInspectorApi();
  const [menu, setMenu] = useState(false);
  const chip = useRef<HTMLButtonElement>(null);
  const { size, theme, scope, tailwind } = useWriteScope(frame);
  return (
    <>
      <button
        ref={chip}
        type="button"
        className="v-scope"
        aria-haspopup="menu"
        aria-expanded={menu}
        aria-label={`Writes to ${scopeText(size, theme, scope)}. Change where this edit writes`}
        title="Which sizes and themes this edit writes to"
        data-testid="editor-inspector-scope"
        onClick={() => setMenu((m) => !m)}
      >
        {scopeText(size, theme, scope)}
      </button>
      {menu && (
        <ScopeMenu
          anchor={chip}
          size={size}
          theme={theme}
          scope={scope}
          tailwind={tailwind}
          onPick={(next) => {
            store.getState().setScope(frame.id, next);
            setMenu(false);
            chip.current?.focus();
          }}
          onClose={(refocus) => {
            setMenu(false);
            if (refocus) chip.current?.focus();
          }}
        />
      )}
    </>
  );
}

function ScopeMenu({
  anchor,
  size,
  theme,
  scope,
  tailwind,
  onPick,
  onClose,
}: {
  anchor: React.RefObject<HTMLButtonElement | null>;
  size: SizeAt;
  theme: Theme;
  scope: Scope;
  tailwind: boolean;
  onPick: (s: Scope) => void;
  onClose: (refocus: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  // Under the chip, inside the window (the inspector clips what overflows it, so the menu sits outside it).
  useLayoutEffect(() => {
    const a = anchor.current?.getBoundingClientRect();
    if (!a) return;
    const w = ref.current?.offsetWidth || 248;
    setAt({ left: Math.max(12, Math.min(a.left, window.innerWidth - 12 - w)), top: a.bottom + 4 });
  }, [anchor]);
  // docs/polish.md, Menus: scale .97 to 1 and fade, from the kit's start pose.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.setAttribute("data-starting-style", "");
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => el.removeAttribute("data-starting-style"));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, []);
  // Focus goes to the current size; Esc and a press outside close it at once (before the canvas sees that Esc).
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("[aria-checked=true]")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      close.current(true);
    };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (t && (ref.current?.contains(t) || anchor.current?.contains(t))) return;
      close.current(false);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onDown, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onDown, true);
    };
  }, [anchor]);
  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const items = [...(ref.current?.querySelectorAll<HTMLElement>("[role=menuitemradio]") ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
  };
  const row = (on: boolean, label: string, prefix: string, pick: () => void, testId: string) => (
    <button key={testId} type="button" role="menuitemradio" aria-checked={on} className={`v-li${on ? " v-li--on" : ""}`} data-testid={testId} onClick={pick}>
      {label}
      {prefix && <span className="k2">{prefix}</span>}
    </button>
  );
  return (
    <div
      ref={ref}
      className="v-menu ed-insp-menu"
      role="menu"
      aria-label="Write this edit to"
      data-testid="editor-inspector-scope-menu"
      style={at ? { left: at.left, top: at.top } : { visibility: "hidden" }}
      onKeyDown={onKey}
    >
      <div role="group" aria-label="Sizes">
        <span className="v-gh">Write this edit to</span>
        {sizeOptions(size, tailwind).map((o) =>
          row(scope.size === o.id, o.label, o.prefix, () => onPick({ ...scope, size: o.id }), `editor-scope-size-${o.id}`),
        )}
      </div>
      <div className="v-sep" role="separator" />
      <div role="group" aria-label="Themes">
        {themeOptions(theme, tailwind).map((o) =>
          row(scope.theme === o.id, o.label, o.prefix, () => onPick({ ...scope, theme: o.id }), `editor-scope-theme-${o.id}`),
        )}
      </div>
    </div>
  );
}

/**
 * A component instance's Design tab: IN-4 Applies to, the Design sections, IN-11 Used on. The Applies to choice is per
 * selection (a new selection starts from the default) and Used on's outlines follow it.
 *
 * `canCarry` is false until the host can write at an instance's call site: every write today goes to the element's own
 * line, inside the component's file, so it is a Component edit (appliesToModel.ts). The counts come from the frame's
 * layers tree (asked the way the Layers panel asks it) and the component's uses (`getUses`), each left out until known.
 */
function ComponentDesign({ el, frame, canvas }: { el: ElementRef; frame: Frame | null; canvas: () => HTMLElement | null }) {
  const [chosen, setChosen] = useState<{ src: string; choice: AppliesChoice } | null>(null);
  const counts = useAppliesCounts(el, frame);
  const commands = useCommands();
  // The host sends an instance's edit to the agent at its call site, so This one and Like this can be picked; Component stays the default (a direct write).
  const facts: AppliesFacts = { canCarry: !!commands.writeStyle, ...counts };
  // V3-07 state 1 (AU-6): a new selection opens on Like this when it can be picked, never Everywhere (validAppliesTo's default).
  const choice = validAppliesTo(chosen?.src === el.src ? chosen.choice : null, facts);
  const edit = useMemo(() => appliesTarget(choice, el.src), [choice, el.src]);
  const options = appliesOptions(facts);
  // MO-INS-5: Like this rings every element in the scope on the canvas (overlay/LikeRings.tsx draws them).
  const inspector = useInspectorApi();
  // Only a pick rings them (MO-INS-5 "Applies to changes"): the Like this a sheet opens on (AU-6) leaves the canvas to
  // V3-03, where a selection shows one ring until ⌘⇧A or the bar's Like this blooms the rest.
  const picked = chosen?.src === el.src && chosen.choice === "like";
  useEffect(() => {
    if (choice !== "like" || !picked) return;
    inspector.getState().setLike({ frameId: el.frameId, src: el.src, ...(el.usage ? { usage: el.usage } : {}) });
    return () => inspector.getState().setLike(null);
  }, [choice, picked, el.frameId, el.src, el.usage, inspector]);
  // V3-07 Announcements: "Applies to Like this, 3 elements" on a scope change (not on select: the overlay says that).
  const [said, setSaid] = useState("");
  const pick = (next: AppliesChoice) => {
    setChosen({ src: el.src, choice: next });
    const o = options.find((x) => x.id === next);
    if (o) setSaid(`Applies to ${o.label}${o.count !== undefined ? `, ${o.count} ${o.count === 1 ? "element" : "elements"}` : ""}`);
  };
  return (
    <>
      <AppliesTo options={options} value={choice} onChange={pick} />
      <p className="ed-f-vh" role="status" aria-live="polite" data-testid="editor-inspector-live">
        {said}
      </p>
      <PropsSection el={el} {...(frame?.route ? { route: frame.route } : {})} />
      {el.usage && <SlotsSection site={el.usage} {...(frame?.route ? { route: frame.route } : {})} version={0} onDone={() => undefined} />}
      <DesignSections frame={frame} els={[el]} appliesTo={choice} kind="component" />
      <UsedOnSection el={el} edit={edit} canvas={canvas} say={{ choice, name: el.name, screen: frame?.name ?? null, ...counts }} />
    </>
  );
}

/** IN-4's counts for `el`: Like this from its frame's layers tree, Component from the component's uses. */
function useAppliesCounts(el: ElementRef, frame: Frame | null): Pick<AppliesFacts, "likeThis" | "uses"> {
  const { getUses } = useCommands();
  const live = frame && !frame.draft && frame.src ? frame : null;
  const { tree } = useFrameTree(live ? live.id : null, live ? live.src! : null, 0);
  const [uses, setUses] = useState<{ name: string; n: number } | null>(null);
  useEffect(() => {
    if (!getUses || !el.isComponent) return;
    let gone = false;
    // A slow answer for the last selection never lands on this one: it is kept by the name it counts.
    getUses(el.name).then(
      (n) => !gone && setUses({ name: el.name, n }),
      () => !gone && setUses(null),
    );
    return () => {
      gone = true;
    };
  }, [getUses, el.name, el.isComponent]);
  const ready = tree.status === "ready" ? tree : null;
  return useMemo(() => appliesCounts(ready, el, uses && uses.name === el.name ? uses.n : undefined), [ready, el, uses]);
}

/** IN-11 Used on: the blast radius of an edit at the Applies to choice, before it lands (P0-8). */
function UsedOnSection({
  el,
  els,
  edit,
  canvas,
  say,
}: {
  el: ElementRef;
  els?: readonly ElementRef[];
  edit: BlastTarget | null;
  canvas: () => HTMLElement | null;
  /** One component selected: what the sentence says the current Applies to changes (V3-07 Used on, AU-6). */
  say?: Omit<UsedOnFacts, "screens">;
}) {
  const view = useViewApi();
  const store = useInspectorApi();
  const frames = useDoc((s) => s.frames);
  const srcs = useOverlay((s) => s.srcs);
  // Several things selected: the screens any of them is on, and those an edit to any of them changes.
  const all = useMemo(() => els ?? [el], [els, el]);
  const u = useMemo(() => {
    const screens: Frame[] = [];
    const changes: string[] = [];
    for (const e of all) {
      const loc = parseSrcLocation(e.src);
      // A Component edit writes the component's file, so what it changes is every screen that renders it; an instance
      // edit (This one, Like this) changes the screens that render its line. With none chosen (several things): the line.
      const one = usedOn(frames, srcs, loc ? { file: loc.file } : null, edit ?? (loc ? { file: loc.file, line: loc.line } : null), e.frameId);
      for (const f of one.screens) if (!screens.includes(f)) screens.push(f);
      for (const id of one.changes) if (!changes.includes(id)) changes.push(id);
    }
    // V3-07 Used on is always there for one component (AU-6): on one screen it is that screen, and the sentence says
    // the edit stays on it. Several things selected keep IN-11's rule: nothing to warn about on one screen.
    if (!screens.length && say) {
      const here = frames.find((f) => f.id === el.frameId);
      if (here) return { screens: [here], changes: [here.id] };
    }
    return { screens: [...screens.filter((f) => changes.includes(f.id)), ...screens.filter((f) => !changes.includes(f.id))], changes };
  }, [frames, srcs, edit, all, say, el.frameId]);
  if (!u.screens.length) return null;
  const go = (f: Frame) => {
    const c = canvas();
    if (c?.clientWidth && c.clientHeight) flyTo(view, f, c.clientWidth, c.clientHeight, store.getState().width);
    view.getState().select(f.id);
  };
  const shown = u.screens.slice(0, THUMBS);
  const more = u.screens.length - shown.length;
  return (
    <div className="v-sec" data-testid="editor-inspector-usedon">
      <span className="v-sh">
        Used on
        {/* C07: a shared section of an HTML/CSS site is on pages. */}
        <span className="n">{u.screens.length === 1 ? `1 ${el.section ? "page" : "screen"}` : `${u.screens.length} ${el.section ? "pages" : "screens"}`}</span>
      </span>
      {
        <div className="v-blast">
          {shown.map((f) => (
            <UsedOnThumb key={f.id} frame={f} hit={u.changes.includes(f.id)} onGo={go} />
          ))}
          {more > 0 && (
            <span className="more" aria-label={`and ${more} more`}>
              +{more}
            </span>
          )}
        </div>
      }
      {/* V3-07 Used on: one sentence saying what the current scope will change; it crossfades when Applies to changes (MO-INS-6). */}
      {say && (
        <p key={say.choice} className="ed-insp-note ed-insp-blast ed-xfade" aria-live="polite" data-testid="editor-usedon-sentence">
          {usedOnSentence({ ...say, screens: u.changes.length })}
        </p>
      )}
      {/* P0-8: before the edit lands, how many screens it changes (the outlined ones), the current one included. */}
      {u.changes.length > 1 && (
        <p className="ed-insp-note ed-insp-blast" data-testid="editor-usedon-changes">
          Changes {u.changes.length} {el.section ? "pages" : "screens"}
        </p>
      )}
    </div>
  );
}

/** One Used on screen: its snapshot tile (re-shot after a hot reload), outlined when this edit changes it. */
function UsedOnThumb({ frame: f, hit, onGo }: { frame: Frame; hit: boolean; onGo: (f: Frame) => void }) {
  const tile = useThumb(f.id);
  return (
    <button
      type="button"
      className={hit ? "hit" : undefined}
      aria-label={hit ? `${f.name}, changes with this edit` : f.name}
      {...tip(f.name)}
      data-testid="editor-usedon-screen"
      data-frame-id={f.id}
      onClick={() => onGo(f)}
    >
      {tile && (
        <img
          src={tile}
          alt=""
          draggable={false}
          decoding="async"
          data-testid="editor-usedon-thumb"
          onError={(e) => (e.currentTarget.style.display = "none")}
          onLoad={(e) => (e.currentTarget.style.display = "")}
        />
      )}
    </button>
  );
}

/** IN-15 Frame: its name, route and source; Check in Chrome; Compare with main (not yet). */
function FrameContext({ frame }: { frame: Frame }) {
  const appUrl = useSession((s) => s.app.url);
  const simple = useView((s) => s.depth === "draft");
  const shipCode = useView((s) => s.shipCode);
  const frameCommands = useFrameCommands();
  const compare = frame.src ? frameCommands.compareWithMain : undefined;
  const [failed, setFailed] = useState<OpenResult | null>(null);
  useEffect(() => setFailed(null), [frame.id]);
  const targets = chromeTargets([frame], [frame.id], appUrl);
  // In the click's own task: an await before it loses the gesture and the pop-up blocker stops the window.
  const check = () => void checkInChrome(targets).then((r) => setFailed(r === "opened" ? null : r));
  const fallback = () => void openInDefaultBrowser(targets).then((r) => setFailed(r === "opened" ? null : r));
  const note = failed ? openFailureText(failed) : null;
  return (
    <>
      <div className="v-ih" data-testid="editor-inspector-header">
        <div className="t">
          <KindIcon kind="frame" />
          <span className="n" data-testid="editor-inspector-name">
            {frame.name}
          </span>
          <CloseButton />
        </div>
        {/* The frame's source file joins the route when the doc store carries it (#486); Simple shows no paths. */}
        {(frame.route || frame.draft) && (
          <span className="src" data-testid="editor-inspector-src">
            {frame.draft ? "Draft" : frame.route}
          </span>
        )}
      </div>
      <div className="ed-insp-body">
        <FrameRows frame={frame} />
        <StressSection frame={frame} />
        <div className="v-sec ed-insp-actions">
          <button
            type="button"
            className="ip-kit-btn ip-kit-btn--sm"
            aria-disabled={targets.length ? undefined : true}
            title={targets.length ? "Open this screen in Chrome at its size" : "Nothing to open: no app is running for this screen"}
            data-testid="editor-inspector-chrome"
            onClick={targets.length ? check : undefined}
          >
            Check in Chrome
          </button>
          {!simple && (
            <button
              type="button"
              className="ip-kit-btn ip-kit-btn--sm"
              aria-disabled={compare ? undefined : true}
              title={compare ? undefined : "Nothing to compare: no app is running for this screen"}
              data-testid="editor-inspector-compare"
              onClick={compare ? () => compare(frame.id) : undefined}
            >
              {shipCode ? "Compare with main" : "Compare with the original"}
            </button>
          )}
          {note && (
            <p className="ed-insp-note" role="status" data-testid="editor-inspector-chrome-note">
              {note}
              {failed === "chrome-failed" && (
                <>
                  {" "}
                  <button type="button" className="ed-insp-link" onClick={fallback}>
                    Open in default browser
                  </button>
                </>
              )}
            </p>
          )}
        </div>
      </div>
    </>
  );
}
