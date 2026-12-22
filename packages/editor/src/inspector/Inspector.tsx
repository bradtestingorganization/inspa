/**
 * The right panel: Design, Comments and Code for what is picked. It opens with something picked (or the Edit or Comment
 * tool), and closes with neither. A drag on its left edge sets its width; Code is wider, so a line of code fits. When it
 * opens over what is picked, the camera eases the page clear of it (glide.ts). Layout only in ./inspector.css.
 */
import "@inspa/kit/inspector.css";
import "@inspa/kit/menu.css";
import "./inspector.css";
import "./commands.js";
import { tip } from "../surfaces/tips.js";
import { CodeTab } from "./CodeTab.js";
import { FrameRows } from "./FrameRows.js";
import { SlotsSection } from "./Structure.js";
import {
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
import { useOverlay, type ElementRef } from "../overlay/selection.js";
import { usePresence } from "../sheets/Sheet.js";
import { useCommands, useDoc, useView, useViewApi } from "../stores.js";
import { frameOf, inspected, multiSummary, multiTitle, plainName, sourceLabel, type Inspected } from "./context.js";
import { Seg } from "./Seg.js";
import { DesignSections } from "./Design.js";
import { DrawContext } from "./Draw.js";
import { PropsSection } from "./Props.js";
import { fitFrames } from "../camera.js";
import { canvasSafeArea } from "../canvasCamera.js";
import { CLEAR, clearShift, clearShiftAll, elementRect, frameRect, glide, panelRect, RAIL_EDGE } from "./glide.js";
import { scopeText, sizeOptions, themeOptions, type Scope, type SizeAt, type Theme } from "./scope.js";
import { INSPECTOR_MAX, INSPECTOR_MIN, useInspector, useInspectorApi, type InspectorTab } from "./store.js";
import { BreakpointsContext, useWriteScope } from "./writeScope.js";
import { NO_SNAPSHOTS, type SnapshotSource } from "../snapshots.js";
import { ThumbsContext } from "./thumbs.js";
import { viewingNote } from "../history/readOnly.js";
import { CommentsTab } from "../people/CommentsTab.js";
import { panelLink } from "../panels/panelLink.js";
import { useThreads } from "../people/threads.js";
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

/** What the right panel shows: the tabs, or a run's details. */
type SlotTenant = "inspect" | "run";

/** Code needs room for a line. */
const CODE_WIDTH = 500;
/** A keyboard step of the width handle, in px. */
const WIDTH_STEP = 8;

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
  const tool = useView((s) => (s.draw === null ? s.tool : "move"));
  const hiddenByPerson = useInspector((s) => s.hidden);
  const chromeHidden = useView((s) => s.chromeHidden);
  const frames = useDoc((s) => s.frames);
  const drawn = useView((s) => s.drawSelection);
  const runInspecting = useStore(runs?.store ?? EMPTY_RUNS_STORE, (s) => s.inspecting);
  const what = useMemo(() => inspected(selection, selected, frames, drawn), [selection, selected, frames, drawn]);
  // Edit and Comment open it before anything is picked; with Move or Draw a picked page alone doesn't.
  const hasSelection = what.kind !== "none" && what.kind !== "frame";
  const tenant: SlotTenant | null = runInspecting ? "run" : (hasSelection || tool !== "move") && !hiddenByPerson ? "inspect" : null;
  // Comment shows the comments; leaving it for another tool goes back to Design. Another tool or pick undoes Hide panel.
  const whoKey = selection.map((e) => `${e.frameId} ${e.src} ${e.nth}`).join() || selected;
  useEffect(() => store.getState().setHidden(false), [store, tool, whoKey]);
  // A narrow window has room for one side panel: this one opening closes the left one (surfaces.css is the other way).
  const showing = tenant !== null;
  useEffect(() => {
    if (showing && document.querySelector<HTMLElement>(".ed")?.dataset.size === "md") panelLink(view)?.getState().close();
  }, [showing, view]);
  const wasComment = useRef(false);
  useEffect(() => {
    if (tool === "comment") store.getState().setTab("comments");
    else if (wasComment.current && store.getState().tab === "comments") store.getState().setTab("design");
    wasComment.current = tool === "comment";
  }, [store, tool]);
  const open = tenant !== null && !chromeHidden;
  // V3-12 fold order: from 1024 to 1279 the right slot opening folds the rail panel, and closing brings it back.
  useFoldOrder(view, tenant !== null);
  // V3-05 MO-ISL-2/3: ⌘\ hides it with the other islands (data-hidden, inert, its exit fade) but keeps it mounted.
  const { shown: present, closing } = usePresence(tenant ? true : null);

  // Remember last selection and tenant so an exit fade never slides out blank.
  const shown = useRef<Inspected>({ kind: "none" });
  if (tenant === "inspect") shown.current = what;
  const shownTenant = useRef<SlotTenant>("inspect");
  if (tenant) shownTenant.current = tenant;
  const content = shown.current;
  const active = tenant ?? shownTenant.current;

  // E02 Geometry, MO-INS-1: the inspector opening, or widening for Code, over the selection eases the camera so the selection clears the sheet.
  const code = useInspector((s) => s.tab === "code");
  const wasOpen = useRef(0);
  useEffect(() => {
    const now = active === "inspect" && open ? (code ? 2 : 1) : 0;
    const grew = now > wasOpen.current;
    wasOpen.current = now;
    if (!grew) return;
    const canvas = document.querySelector<HTMLElement>(".ed .ed-canvas");
    const vw = canvas?.clientWidth ?? 0;
    const vh = canvas?.clientHeight ?? 0;
    if (!vw || !vh) return;
    const v = view.getState();
    const cam = v.camera;
    const panel = panelRect(vw, vh, code ? CODE_WIDTH : store.getState().width);
    // The open page, whole on screen but wider than the room both panels leave: fit it between them.
    const page = frames.find((f) => f.id === v.focusedFrame);
    if (page) {
      const safe = canvasSafeArea(canvas!);
      const right = Math.max(safe.right, vw - panel.left + CLEAR);
      const r = frameRect(page, cam);
      if (r.x >= safe.left - CLEAR - 1 && r.x + r.width <= vw && r.width > vw - safe.left - right) {
        glide(view, fitFrames([page], vw, vh, { ...safe, right }));
        return;
      }
    }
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
  }, [active, open, code, what, view, store, frames]);

  if (!present) return null;
  return (
    <RightSlotSheet tenant={active} content={content} closing={closing} hidden={chromeHidden} breakpoints={breakpoints} snapshots={snapshots} runs={runs} />
  );
}

/** The right panel, mounted while it has something to show and for its exit fade. */
function RightSlotSheet({
  tenant,
  content,
  closing,
  hidden,
  breakpoints,
  snapshots,
  runs,
}: {
  tenant: SlotTenant;
  content: Inspected;
  closing: boolean;
  /** ⌘\ hid the chrome: it fades out with the islands and takes no input, still mounted. */
  hidden: boolean;
  breakpoints: readonly number[] | undefined;
  snapshots: SnapshotSource;
  runs?: RunsHost;
}) {
  // SF-10: viewing a History step, the fields are read-only and a line says why.
  const viewingAt = useView((s) => s.historyViewing?.at ?? null);
  const tab = useInspector((s) => s.tab);
  const own = useInspector((s) => s.width);
  const wide = tenant === "inspect" && tab === "code";
  const width = wide ? CODE_WIDTH : own;
  const root = useRef<HTMLElement>(null);
  // V3-01 › enter, exit: in on the glide spring from its right edge, out on the 120 ms fade; liquid sets data-state.
  useLiquid(root, closing || hidden, { spring: "glide", origin: "100% 50%" });
  useEffect(() => {
    const ed = root.current?.closest<HTMLElement>('[data-testid="editor"]');
    if (!ed) return;
    ed.style.setProperty("--ed-insp-cur", `${width}px`);
    return () => {
      ed.style.removeProperty("--ed-insp-cur");
    };
  }, [width]);
  return (
    <section
      ref={root}
      className="v-insp ed-insp"
      role="complementary"
      aria-label={tenant === "run" ? "Run" : "Inspector"}
      data-region="inspector"
      data-testid="editor-inspector"
      data-tenant={tenant}
      data-slot={tenant === "inspect" ? "inspector" : tenant}
      data-context={tenant === "inspect" ? content.kind : tenant}
      aria-hidden={closing || hidden ? true : undefined}
      data-hidden={hidden ? "" : undefined}
      inert={closing || hidden}
      data-wide={wide ? "" : undefined}
      style={{ width }}
    >
      {tenant === "inspect" && !wide && <WidthGrip />}
      {tenant === "inspect" && <PanelTabs />}
      {tenant === "run" && runs ? (
        <ThumbsContext.Provider value={snapshots}>
          <RunInspectorBody host={runs} />
        </ThumbsContext.Provider>
      ) : tab === "comments" ? (
        <CommentsTab />
      ) : content.kind === "none" ? (
        <p className="ed-insp-note ed-insp-none" data-testid="editor-inspector-none">
          Click anything on a page to change it.
        </p>
      ) : (
        <>
          {viewingAt && (
            <p className="ed-insp-viewing" role="status" data-testid="inspector-viewing">
              {viewingNote(viewingAt)}
            </p>
          )}
          <BreakpointsContext.Provider value={breakpoints}>
            <ThumbsContext.Provider value={snapshots}>
              <Body what={content} />
            </ThumbsContext.Provider>
          </BreakpointsContext.Provider>
        </>
      )}
    </section>
  );
}

const TABS: ReadonlyArray<{ id: InspectorTab; label: string }> = [
  { id: "design", label: "Design" },
  { id: "comments", label: "Comments" },
  { id: "code", label: "Code" },
];

/** The right panel's one header: Design, Comments (with how many are open), Code, and Hide panel. */
function PanelTabs() {
  const store = useInspectorApi();
  const tab = useInspector((s) => s.tab);
  const openNotes = useThreads((s) => s.notes.filter((n) => !n.resolved).length);
  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const i = TABS.findIndex((t) => t.id === tab);
    const next = TABS[(i + (e.key === "ArrowRight" ? 1 : -1) + TABS.length) % TABS.length]!.id;
    store.getState().setTab(next);
    e.currentTarget.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
  };
  return (
    <div className="ed-rh">
      <div className="ed-rh-tabs" role="tablist" aria-label="Right panel" onKeyDown={onKey}>
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            className="ed-rh-t"
            aria-selected={tab === t.id}
            tabIndex={tab === t.id ? 0 : -1}
            data-tab={t.id}
            data-testid={`editor-inspector-tab-${t.id}`}
            onClick={() => store.getState().setTab(t.id)}
          >
            {t.label}
            {t.id === "comments" && openNotes > 0 && <span className="n">{openNotes}</span>}
          </button>
        ))}
      </div>
      <button
        type="button"
        className="v-ib"
        aria-label="Hide panel"
        {...tip("Hide panel")}
        data-testid="editor-inspector-close"
        onClick={() => store.getState().setHidden(true)}
      >
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
          <rect x="2" y="3" width="12" height="10" rx="1.5" />
          <path d="M10 3v10" />
        </svg>
      </button>
    </div>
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

function Body({ what }: { what: Exclude<Inspected, { kind: "none" }> }) {
  const tab = useInspector((s) => s.tab);
  if (tab === "code") return what.kind === "drawn" ? <NoCode /> : <CodeTab what={what} />;
  if (what.kind === "frame") return <FrameContext frame={what.frame} />;
  if (what.kind === "drawn") return <DrawContext ids={what.ids} />;
  return <SelectionContext what={what} />;
}

const NoCode = () => <p className="ed-insp-note ed-insp-none">A drawing has no code yet.</p>;

function SelectionContext({ what }: { what: Exclude<Inspected, { kind: "none" | "frame" | "drawn" }> }) {
  const commands = useCommands();
  const ids = useId();
  const frame = frameOf(what);
  const els = what.kind === "multi" ? what.els : [what.el];
  const one = what.kind === "multi" ? null : what.el;
  // An HTML site's shared section: every page that has it changes.
  const sections = useDoc((s) => s.sections);
  const section = one?.section ? (sections?.find((x) => x.name === one.section) ?? null) : null;
  const name = !one ? multiTitle(els.length) : section ? `<${section.name}>` : one.isComponent ? one.name : plainName(one.name, false);
  // Another selection keeps the panel's shape; its name and source crossfade in place.
  const who = one ? `${one.frameId}|${one.src}|${one.nth}` : `multi:${els.length}`;
  const [everyUse, setEveryUse] = useState<string | null>(null);
  const usage = one?.isComponent && !section && commands.writeStyle ? one.usage : undefined;
  const reach = everyUse === one?.src ? "all" : "here";
  const uses = useUses(one?.isComponent && !section && commands.writeStyle ? one.name : null);
  const route = frame?.route ? { route: frame.route } : {};
  return (
    <>
      <div className="ed-id" data-testid="editor-inspector-header">
        <div className="t">
          {one?.isComponent && <span className="d" data-testid="editor-inspector-kind" aria-hidden="true" />}
          <span key={who} className="n ed-xfade" data-testid="editor-inspector-name">
            {name}
          </span>
        </div>
        {!one ? (
          <span key={who} className="src ed-xfade" data-testid="editor-inspector-src">
            {multiSummary(els, true)}
          </span>
        ) : section ? (
          <span key={who} className="src ed-xfade" data-testid="editor-inspector-src" title={section.file}>
            {section.file} · all pages
          </span>
        ) : (
          <SourceLine key={who} src={usage && reach === "here" ? usage : one.src} open={commands.openSource} />
        )}
        {usage && (
          <Seg
            label="Applies to"
            testId="editor-applies"
            options={[
              { id: "here", label: "Only here" },
              { id: "all", label: uses && uses > 1 ? `All ${uses} uses` : "All uses" },
            ]}
            value={reach}
            onChange={(next) => setEveryUse(next === "all" ? one!.src : null)}
          />
        )}
        {!usage && uses !== null && uses > 1 && (
          <span className="w" data-testid="editor-applies-every">
            Changes all {uses} uses
          </span>
        )}
      </div>
      <div className="ed-insp-body" role="tabpanel" id={`${ids}-panel`} aria-label="Design">
        <DesignSections frame={frame} els={els} onlyHere={reach === "here"} scopeChip={frame && !section && <ScopeChip frame={frame} />}>
          {one?.isComponent && (
            <>
              <PropsSection el={one} {...route} />
              {one.usage && <SlotsSection site={one.usage} {...route} onDone={() => undefined} />}
            </>
          )}
        </DesignSections>
      </div>
    </>
  );
}

/** How many places in the code use `component`; null until known. */
function useUses(component: string | null): number | null {
  const { getUses } = useCommands();
  const [uses, setUses] = useState<{ name: string; n: number } | null>(null);
  useEffect(() => {
    if (!getUses || !component) return;
    let gone = false;
    getUses(component).then(
      (n) => !gone && setUses({ name: component, n }),
      () => undefined,
    );
    return () => {
      gone = true;
    };
  }, [getUses, component]);
  return uses && uses.name === component ? uses.n : null;
}

/** The file and line; a click opens it in your code editor. */
function SourceLine({ src, open }: { src: string; open: ((src: string) => void) | undefined }) {
  const label = sourceLabel(src);
  const short = label.replace(/^.*\//, "");
  return open ? (
    <button type="button" className="src" data-testid="editor-inspector-src" title={`Open ${label} in your code editor`} onClick={() => open(src)}>
      {short}
    </button>
  ) : (
    <span className="src" data-testid="editor-inspector-src" title={label}>
      {short}
    </span>
  );
}

/** IN-3: the scope chip and its menu. */
function ScopeChip({ frame }: { frame: Frame }) {
  const store = useInspectorApi();
  const [menu, setMenu] = useState(false);
  const chip = useRef<HTMLButtonElement>(null);
  const { size, theme, scope, tailwind } = useWriteScope(frame);
  return (
    <div className="v-sec ed-scope">
      <span className="v-sh">Changes apply at</span>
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
    </div>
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

/** IN-15 Frame: its name, route and source; Check in Chrome; Compare with main (not yet). */
function FrameContext({ frame }: { frame: Frame }) {
  const simple = useView((s) => s.depth === "draft");
  const shipCode = useView((s) => s.shipCode);
  const frameCommands = useFrameCommands();
  const compare = frame.src ? frameCommands.compareWithMain : undefined;
  return (
    <>
      <div className="ed-id" data-testid="editor-inspector-header">
        <div className="t">
          <span className="n" data-testid="editor-inspector-name">
            {frame.name}
          </span>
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
        <div className="v-sec ed-insp-actions">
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
        </div>
      </div>
    </>
  );
}
