/**
 * The design-tool workspace layout (#209): side panels with tabs, the canvas toolbar and
 * framed app, and the shell's keyboard shortcuts. Layout only: App owns the state.
 */
import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import type { SetupInfo } from "./api.js";
import { InSlot, Menu } from "./shell/Menu.js";
import {
  type Breakpoint,
  breakpointsLayout,
  clampBreakpoint,
  frameLayout,
  MAX_BREAKPOINT,
  MAX_ZOOM,
  MIN_BREAKPOINT,
  MIN_ZOOM,
  stepZoom,
  type ViewportId,
  viewportPreset,
  VIEWPORTS,
} from "./viewport.js";
import { resolveSize, type ScreenViewport } from "./canvasModel.js";
import { ResolutionPicker } from "./ResolutionPicker.js";

export const PANEL_MIN = 200;
export const PANEL_MAX = 520;
/** Default side-panel widths (#898): they live with the view store (#15), which stands alone. */
export { PANEL_LEFT, PANEL_RIGHT } from "./stores/viewTypes.js";

export interface TabDef<T extends string> {
  id: T;
  label: string;
}

export interface PanelProps<T extends string> {
  side: "left" | "right";
  /** Accessible name of the panel, and of its show/hide buttons. */
  label: string;
  tabs: Array<TabDef<T>>;
  active: T;
  onTab: (id: T) => void;
  width: number;
  onWidth: (w: number) => void;
  collapsed: boolean;
  onCollapsed: (c: boolean) => void;
  /** The active tab's content. */
  children: ReactNode;
  /** Always shown under the tab content (e.g. the agent's status). */
  footer?: ReactNode;
}

const clampWidth = (w: number) => Math.min(PANEL_MAX, Math.max(PANEL_MIN, Math.round(w)));

/** A resizable, collapsible side panel with tabs. Collapsed, it leaves a thin rail to reopen it. */
export function Panel<T extends string>(props: PanelProps<T>) {
  const { side, label, tabs, active, onTab, width, onWidth, collapsed, onCollapsed, children, footer } = props;
  const drag = useRef<{ x: number; w: number } | null>(null);
  const key = shortcutFor(side);

  useEffect(() => () => document.body.classList.remove("ip-resizing"), []);
  // The panels float over the canvas (E00). The editor's own frame (not the canvas it is hosted on) keeps clear of them:
  // islands.css insets the centre by what each side covers, 12 px from the window edge and 12 px of air.
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty(`--ip-inset-${side}`, `${(collapsed ? 32 : width) + 24}px`);
    return () => void root.style.removeProperty(`--ip-inset-${side}`);
  }, [side, width, collapsed]);

  if (collapsed) {
    return (
      <div className={`ip-rail ip-rail--${side}`}>
        <button
          type="button"
          className="ip-icon-btn"
          aria-label={`Show ${label.toLowerCase()}`}
          title={`Show ${label.toLowerCase()} (${key})`}
          onClick={() => onCollapsed(false)}
        >
          {side === "left" ? "»" : "«"}
        </button>
      </div>
    );
  }

  // Dragging the edge: the iframe would swallow pointer events, so the body class turns them off.
  const onPointerDown = (e: ReactPointerEvent) => {
    e.preventDefault();
    drag.current = { x: e.clientX, w: width };
    document.body.classList.add("ip-resizing");
    const move = (ev: PointerEvent) => {
      if (!drag.current) return;
      const dx = ev.clientX - drag.current.x;
      onWidth(clampWidth(drag.current.w + (side === "left" ? dx : -dx)));
    };
    const up = () => {
      drag.current = null;
      document.body.classList.remove("ip-resizing");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const onResizeKey = (e: ReactKeyboardEvent) => {
    const grow = side === "left" ? "ArrowRight" : "ArrowLeft";
    const shrink = side === "left" ? "ArrowLeft" : "ArrowRight";
    if (e.key === grow) onWidth(clampWidth(width + 16));
    else if (e.key === shrink) onWidth(clampWidth(width - 16));
    else return;
    e.preventDefault();
  };

  const id = `ip-${side}`;
  return (
    <section
      className={`ip-panel ip-panel--${side}`}
      aria-label={label}
      style={{ width }}
      data-testid={`${side}-panel`}
    >
      <div className="ip-panel-head">
        <div className="ip-tabs" role="tablist" aria-label={label}>
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={`${id}-tab-${t.id}`}
              className="ip-tab"
              aria-selected={t.id === active}
              aria-controls={`${id}-tabpanel`}
              tabIndex={t.id === active ? 0 : -1}
              onClick={() => onTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="ip-icon-btn"
          aria-label={`Hide ${label.toLowerCase()}`}
          title={`Hide ${label.toLowerCase()} (${key})`}
          onClick={() => onCollapsed(true)}
        >
          {side === "left" ? "«" : "»"}
        </button>
      </div>
      <div className="ip-panel-body" role="tabpanel" id={`${id}-tabpanel`} aria-labelledby={`${id}-tab-${active}`}>
        {children}
      </div>
      {footer}
      <div
        className="ip-resize"
        role="separator"
        aria-orientation="vertical"
        aria-label={`Resize ${label.toLowerCase()}`}
        aria-valuenow={width}
        aria-valuemin={PANEL_MIN}
        aria-valuemax={PANEL_MAX}
        tabIndex={0}
        onPointerDown={onPointerDown}
        onKeyDown={onResizeKey}
      />
    </section>
  );
}

const shortcutFor = (side: "left" | "right") => (side === "left" ? "[" : "]");

/** A placeholder tab body for features that land in later tickets. */
export function Placeholder({ title, children, icon }: { title: string; children: ReactNode; icon?: "pointer" | "history" | "options" | "note" | "screen" }) {
  return (
    <div className="ip-placeholder">
      {icon && <span className={`ip-px ip-px-${icon}`} aria-hidden="true" />}
      <strong>{title}</strong>
      <p>{children}</p>
    </div>
  );
}

export interface CanvasToolbarProps {
  /** The frame's real width when it is not the preset's (focused on the canvas: the screen's own size). */
  frameWidth?: number;
  /** With frameWidth: the frame's real height, so the resolution presets show the screen's own size. */
  frameHeight?: number;
  /** Frame header slots (ui-revamp §10.2): before the screen controls (the data-state chip) and after them (Live / Options). */
  /** The screen's name (its route), first in the frame header. */
  name?: string;
  /** The design check chip's text, e.g. `1 off-system`, and what its popover lists first. */
  check?: ReactNode;
  checkState?: "ok" | "warn";
  checkDetail?: ReactNode;
  /** The check popover opened or closed (#1376: its findings are drawn on the page while it is open). */
  onCheckOpen?: (open: boolean) => void;
  frameStart?: ReactNode;
  frameEnd?: ReactNode;
  viewport: ViewportId;
  onViewport: (v: ViewportId) => void;
  zoom: number;
  onZoom: (z: number) => void;
  disabled?: boolean;
  /** The canvas mode buttons (Select / Design / Interact). The editor draws them in its dock; omitted = no tools here. */
  modes?: ReactNode;
  /** Breakpoints mode (#263): the app at 2–3 widths side by side. Omitted = no toggle. */
  breakpoints?: boolean;
  onBreakpoints?: (on: boolean) => void;
  /** Layout grid / baseline overlay (#280). Omitted = no toggle. */
  grid?: boolean;
  onGrid?: (on: boolean) => void;
  /** Themes (#289) the app supports (from the overlay); empty or omitted = no Theme control. */
  themes?: readonly string[];
  /** The forced theme, or null for the system theme. */
  theme?: string | null;
  onTheme?: (theme: string | null) => void;
  /** Focus order (#281): number the page's focusable elements in tab order. Omitted = no toggle. */
  focusOrder?: boolean;
  onFocusOrder?: (on: boolean) => void;
  /** Page audit (#351): the panel of off-token values and contrast failures. Omitted = no toggle. */
  audit?: boolean;
  onAudit?: (on: boolean) => void;
  /** Stress test (#428): the panel of stress modes and what breaks. `stressCount` = modes on. Omitted = no toggle. */
  stress?: boolean;
  stressCount?: number;
  onStress?: (on: boolean) => void;
  /** Compare with main (#303): the app from the base branch next to / over the session. Omitted = no toggle. */
  compare?: boolean;
  onCompare?: (on: boolean) => void;
  /** Why Compare with main can't be turned on right now (e.g. Breakpoints is on), if it can't. */
  compareBlocked?: string;
  /** Mock overlay (#485): a reference image over the app. Omitted = no toggle. */
  mock?: boolean;
  onMock?: (on: boolean) => void;
  /** Why the mock overlay can't be turned on right now (Breakpoints or Compare is on), if it can't. */
  mockBlocked?: string;
}

/** "dark" → "Dark", "high-contrast" → "High contrast". */
export function themeLabel(t: string): string {
  const s = t.replace(/[-_]+/g, " ").trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** The canvas chrome: the frame header above the screen, the floating tools, and the view controls. */
export function CanvasToolbar(props: CanvasToolbarProps) {
  const {
    viewport,
    onViewport,
    zoom,
    onZoom,
    disabled,
    modes,
    breakpoints = false,
    onBreakpoints,
    grid = false,
    onGrid,
    themes = [],
    theme = null,
    onTheme,
    focusOrder = false,
    onFocusOrder,
    audit = false,
    onAudit,
    stress = false,
    stressCount = 0,
    onStress,
    compare = false,
    onCompare,
    compareBlocked,
    mock = false,
    onMock,
    mockBlocked,
  } = props;
  // Breakpoints mode sizes its frames itself: the single-viewport controls rest until it's off.
  const single = disabled || breakpoints;
  const vp = viewportPreset(viewport);
  // Resolution presets: the size the frame is (focused on the canvas: the screen's own), else the preset's; Fit is none.
  const chosen = resolveSize(viewport);
  const sizeNow: { viewport: ScreenViewport; w: number; h: number } =
    props.frameWidth && props.frameHeight
      ? { viewport: chosen?.viewport ?? "custom", w: props.frameWidth, h: props.frameHeight }
      : (chosen ?? { viewport: "custom", w: 0, h: 0 });
  return (
    <div className="ip-canvasbar" data-testid="canvas-toolbar">
      {/* The frame header (ui-revamp §10.2): one quiet row with the screen's own controls, above the screen. */}
      <div className="ip-framehead" data-testid="frame-header">
        {props.name && <b className="ip-framehead-name" data-testid="frame-name">{props.name}</b>}
        <Menu
          label="Viewport"
          testId="viewport-menu"
          closeOnSelect
          value={breakpoints ? "Breakpoints" : <>{vp?.label ?? "Fit"}{props.frameWidth ?? vp?.width ? <span className="ip-num"> {props.frameWidth ?? vp?.width}</span> : null}</>}
        >
        <span className="ip-seg" role="group" aria-label="Viewport">
          {VIEWPORTS.map((v) => (
            <button
              key={v.id}
              type="button"
              className="ip-toggle"
              aria-pressed={viewport === v.id}
              title={v.width ? `${v.label} · ${v.width}px wide` : "Fill the canvas"}
              onClick={() => onViewport(v.id)}
              disabled={single}
            >
              {v.label}
            </button>
          ))}
        </span>
        <ResolutionPicker className="ip-framehead-res" label="Device preset" data-testid="viewport-presets" value={sizeNow} emptyLabel="Fit" disabled={single} onChange={(id) => onViewport(id)} />
        {onBreakpoints && (
          <span className="ip-seg" role="group" aria-label="Canvas layout">
            <button
              type="button"
              className="ip-toggle"
              aria-pressed={breakpoints}
              title="Show the app at phone, tablet and desktop widths side by side"
              onClick={() => onBreakpoints(!breakpoints)}
              disabled={disabled}
            >
              Breakpoints
            </button>
          </span>
        )}
        </Menu>
        {onTheme && themes.length > 0 && (
          <Menu label="Theme" testId="theme-menu" closeOnSelect value={theme ? themeLabel(theme) : "System"}>
          <span className="ip-seg" role="group" aria-label="Theme">
            <button
              type="button"
              className="ip-toggle"
              aria-pressed={theme === null}
              title="Follow the system light/dark setting"
              onClick={() => onTheme(null)}
              disabled={disabled}
            >
              System
            </button>
            {themes.map((t) => (
              <button
                key={t}
                type="button"
                className="ip-toggle"
                aria-pressed={theme === t}
                title={`Preview the app in its ${t} theme (no code change)`}
                onClick={() => onTheme(theme === t ? null : t)}
                disabled={disabled}
              >
                {themeLabel(t)}
              </button>
            ))}
          </span>
          </Menu>
        )}
        {props.frameStart}
        <span className="ip-framehead-spacer" />
        {(onAudit || onStress) && (
          <Menu
            label="Design check"
            testId="check-menu"
            align="end"
            triggerClass="ip-check-chip"
            {...(props.checkState ? { state: props.checkState } : {})}
            value={props.check ?? "Check"}
            {...(props.checkState ? { title: "Off-system values on this screen. Open it to see each one on the page." } : {})}
            {...(props.onCheckOpen ? { onOpenChange: props.onCheckOpen } : {})}
          >
            {props.checkDetail}
        {onAudit && (
          <span className="ip-seg" role="group" aria-label="Audit">
            <button
              type="button"
              className="ip-toggle"
              aria-pressed={audit}
              title="List every off-token colour, spacing, font size and radius on this page, and text below AA contrast"
              onClick={() => onAudit(!audit)}
              disabled={disabled}
              data-testid="audit-toggle"
              data-menu-close=""
            >
              Audit
            </button>
          </span>
        )}
        {onStress && (
          <span className="ip-seg" role="group" aria-label="Stress test">
            <button
              type="button"
              className="ip-toggle"
              aria-pressed={stress}
              title="Stress the page with long text, RTL, 200% text, empty text and long words, and list what breaks (preview only)"
              onClick={() => onStress(!stress)}
              disabled={disabled}
              data-testid="stress-toggle"
              data-menu-close=""
            >
              Stress{stressCount ? ` (${stressCount})` : ""}
            </button>
          </span>
        )}
          </Menu>
        )}
        {props.frameEnd}
      </div>
      {modes ? (
        <div className="ip-tools" role="toolbar" aria-label="Tools" data-testid="tools">
          {modes}
        </div>
      ) : null}
      {/* The view menu (§10.1): zoom and the overlays that are not about one screen. It sits in the top bar. */}
      <InSlot slot="ip-view-slot">
      <Menu label="View" testId="view-menu" align="end" value={<span className="ip-num">{zoom}%</span>}>
      <div className="ip-viewbar" role="group" aria-label="View" data-testid="view-bar">
        {onGrid && (
          <span className="ip-seg" role="group" aria-label="Overlays">
            <button
              type="button"
              className="ip-toggle"
              aria-pressed={grid}
              title="Show a layout grid and baseline over the app (columns and baseline from your tokens). With an element selected, hold Alt/Option and hover another to measure."
              onClick={() => onGrid(!grid)}
              disabled={disabled}
              data-testid="grid-toggle"
            >
              Grid
            </button>
          </span>
        )}
        {onFocusOrder && (
          <span className="ip-seg" role="group" aria-label="Accessibility">
            <button
              type="button"
              className="ip-toggle"
              aria-pressed={focusOrder}
              title="Number the page's keyboard-focusable elements in Tab order"
              onClick={() => onFocusOrder(!focusOrder)}
              disabled={disabled}
              data-testid="focus-order-toggle"
            >
              Focus order
            </button>
          </span>
        )}
        {onCompare && (
          <span className="ip-seg" role="group" aria-label="Compare">
            <button
              type="button"
              className="ip-toggle"
              aria-pressed={compare}
              title={compareBlocked ?? "Run the app from main next to this session, same page and viewport"}
              onClick={() => onCompare(!compare)}
              disabled={disabled || (!compare && !!compareBlocked)}
              data-testid="compare-main-toggle"
            >
              Compare with main
            </button>
          </span>
        )}
        {onMock && (
          <span className="ip-seg" role="group" aria-label="Mock">
            <button
              type="button"
              className="ip-toggle"
              aria-pressed={mock}
              title={mockBlocked ?? "Lay a Figma/PNG reference over the app, with opacity, Difference and nudge"}
              onClick={() => onMock(!mock)}
              disabled={disabled || (!mock && !!mockBlocked)}
              data-testid="mock-overlay-toggle"
            >
              Mock overlay
            </button>
          </span>
        )}
        <span className="ip-seg ip-zoom" role="group" aria-label="Zoom">
          <button
            type="button"
            className="ip-toggle"
            aria-label="Zoom out"
            onClick={() => onZoom(stepZoom(zoom, -1))}
            disabled={single || zoom <= MIN_ZOOM}
          >
            −
          </button>
          <button
            type="button"
            className="ip-toggle ip-zoom-value"
            aria-label={`${zoom}%, reset zoom`}
            title="Reset zoom to 100%"
            onClick={() => onZoom(100)}
            disabled={single}
            data-testid="zoom-value"
          >
            {zoom}%
          </button>
          <button
            type="button"
            className="ip-toggle"
            aria-label="Zoom in"
            onClick={() => onZoom(stepZoom(zoom, 1))}
            disabled={single || zoom >= MAX_ZOOM}
          >
            +
          </button>
        </span>
      </div>
      </Menu>
      </InSlot>
    </div>
  );
}

export interface AppFrameProps {
  url: string;
  viewport: ViewportId;
  zoom: number;
  iframeRef: RefObject<HTMLIFrameElement | null>;
  /** Laid over the app in the same box (Compare with main's overlay view, #303). */
  children?: ReactNode;
  /** Overrides for the box (Compare with main's side by side halves the Fit width). */
  boxStyle?: CSSProperties;
}

/** The app iframe, sized to the viewport preset and zoom. */
export function AppFrame({ url, viewport, zoom, iframeRef, children, boxStyle }: AppFrameProps) {
  const layout = frameLayout(viewport, zoom);
  return (
    <div className="ip-frame-box" style={boxStyle ? { ...layout.box, ...boxStyle } : layout.box} data-viewport={viewport} data-testid="frame-box">
      <iframe ref={iframeRef} className="ip-frame" src={url} title="Your app" style={layout.frame} />
      {children}
    </div>
  );
}

export interface BreakpointsCanvasProps {
  url: string;
  breakpoints: Breakpoint[];
  onWidth: (index: number, width: number) => void;
  /** Called with each frame's iframe (null on unmount), so App can talk to every overlay. */
  frameRef: (index: number, el: HTMLIFrameElement | null) => void;
  /** The frame the current selection came from (it drives Layers and the Inspector). */
  active: number;
}

const LABEL_HEIGHT = 34;
const FRAME_GAP = 16;

/**
 * Breakpoints mode (#263): one live iframe per width, same URL and dev server, scaled by one
 * shared factor to fit across the canvas. Each iframe is laid out at its real width, so the
 * app's media queries apply; the overlay inside each one handles hover and click as usual.
 */
export function BreakpointsCanvas({ url, breakpoints, onWidth, frameRef, active }: BreakpointsCanvasProps) {
  const host = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const pad = 2 * FRAME_GAP;
  const layout = breakpointsLayout(
    breakpoints.map((b) => b.width),
    size.w - pad,
    size.h - pad - LABEL_HEIGHT,
    FRAME_GAP,
  );
  return (
    <div className="ip-bp" ref={host} data-testid="breakpoints" data-scale={layout.scale}>
      {breakpoints.map((bp, i) => {
        const f = layout.frames[i]!;
        return (
          <div className="ip-bp-col" key={bp.label} data-testid={`breakpoint-${bp.label.toLowerCase()}`}>
            <div className="ip-bp-label" style={{ width: f.box.width }}>
              <span>{bp.label}</span>
              <WidthField label={bp.label} width={bp.width} onWidth={(w) => onWidth(i, w)} />
            </div>
            <div className="ip-frame-box ip-bp-box" style={f.box} data-active={i === active || undefined}>
              <iframe
                ref={(el) => frameRef(i, el)}
                className="ip-frame"
                src={url}
                title={`Your app at ${bp.label} ${bp.width}px`}
                style={f.frame}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** A frame's width: typed freely, committed (clamped) on Enter or blur; Escape puts it back. */
function WidthField({ label, width, onWidth }: { label: string; width: number; onWidth: (w: number) => void }) {
  const [text, setText] = useState(String(width));
  useEffect(() => setText(String(width)), [width]);
  const commit = () => {
    const w = clampBreakpoint(text);
    if (w === null || w === width) setText(String(width));
    else onWidth(w);
  };
  return (
    <label className="ip-bp-width">
      <input
        type="number"
        inputMode="numeric"
        min={MIN_BREAKPOINT}
        max={MAX_BREAKPOINT}
        aria-label={`${label} width`}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          else if (e.key === "Escape") setText(String(width));
        }}
      />
      px
    </label>
  );
}

/** One dot for "can I prompt?": agent sign-in and the screenshot browser (#184). */
export function statusOf(setup: SetupInfo | null): { state: "ok" | "warn" | "busy" | "unknown"; text: string } {
  if (!setup) return { state: "unknown", text: "Checking your agent…" };
  const agent = setup.agent || "agent";
  // Sign-in is not a startup state (#1453): it is asked at the first prompt that needs the agent.
  if (setup.browser.state === "downloading" || setup.browser.state === "checking") {
    return { state: "busy", text: `${agent} ready · preparing the screenshot browser` };
  }
  if (setup.browser.state === "unavailable")
    return { state: "warn", text: `${agent} ready · handoffs will skip screenshots` };
  return { state: "ok", text: `${agent} ready` };
}

export function StatusDot({ setup }: { setup: SetupInfo | null }) {
  const { state, text } = statusOf(setup);
  return (
    <span className="ip-dot" data-state={state} role="img" aria-label={text} title={text} data-testid="agent-status" />
  );
}

/** Not a shortcut when the designer is typing or using a modifier. */
function isTyping(e: KeyboardEvent): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey) return true;
  const t = e.target as HTMLElement | null;
  if (!t) return false;
  return t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable;
}

/** `V` toggles select mode, `[` / `]` collapse the left / right panel (#209). */
export function useWorkspaceKeys(handlers: {
  toggleSelect: () => void;
  toggleLeft: () => void;
  toggleRight: () => void;
}) {
  const ref = useRef(handlers);
  ref.current = handlers;
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isTyping(e)) return;
      const h = ref.current;
      if (e.key === "v" || e.key === "V") h.toggleSelect();
      else if (e.key === "[") h.toggleLeft();
      else if (e.key === "]") h.toggleRight();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}

/** Typing in a field: ⌘/Ctrl+Z belongs to the field there, not to the session. */
function inField(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  if (!t) return false;
  return t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable;
}

/** ⌘/Ctrl+Z undoes a session step, ⌘/Ctrl+Shift+Z (or Ctrl+Y) redoes (#205). Not inside text fields. */
export function useHistoryKeys(handlers: { undo: () => void; redo: () => void }) {
  const ref = useRef(handlers);
  ref.current = handlers;
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || inField(e) || e.altKey || !(e.metaKey || e.ctrlKey)) return;
      const key = e.key.toLowerCase();
      if (key === "z" && !e.shiftKey) ref.current.undo();
      else if ((key === "z" && e.shiftKey) || (key === "y" && e.ctrlKey && !e.metaKey)) ref.current.redo();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
