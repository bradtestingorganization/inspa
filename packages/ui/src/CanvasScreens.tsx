/**
 * The canvas's screens layer (#145): the flow arrows and each screen's frame, its title bar (name, meta, chips,
 * Focus and its ⋯ menu), its working note, and its body (the live frame or the kept screenshot, and the shield that
 * makes it a preview). Moved as is from ./Canvas.tsx, which still owns the pointer gestures, the camera, the drop
 * logic and the frames' loading: it hands all of that in as props. Rendered inside the canvas's zoomed layer.
 */
import { type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject, useMemo, useRef } from "react";
import { type BeforeShot, beforeOf, ChangedChip } from "./CanvasChanged.js"; // #1369
import { StatesMenuItems } from "./CanvasStates.js"; // #1375
import { CanvasShot, type CanvasShotQuery, SHOT_BOOT } from "./CanvasShot.js";
import { shotTheme } from "./appTheme.js";
import { type FullBox, fullScreenFit } from "./focusFull.js";
import { Icon } from "./Icon.js";
import type { DataStates } from "./protocol.js";
import { Menu as ShellMenu } from "./shell/Menu.js";
import type { Setter } from "./stores/viewStore.js";
import { FAINT, layoutConnectors, STRAIGHT_BELOW_ZOOM } from "@inspa/editor/pure";
import type { CanvasLod } from "./canvasLod.js";
import { flowArrows, statesFor, type Screen, screenRoute, screenTitle, TITLE_BAR, TITLE_HEIGHT, viewportLabel, type WorkspaceDoc } from "./canvasModel.js";

function urlFor(appUrl: string, route: string): string {
  try {
    return new URL(route, appUrl).toString();
  } catch {
    return appUrl;
  }
}

/** The same page, ignoring the order of its query (so handing the frame over never reloads it for nothing). */
export function samePage(a: string, b: string): boolean {
  try {
    const x = new URL(a);
    const y = new URL(b);
    x.searchParams.sort();
    y.searchParams.sort();
    return x.href === y.href;
  } catch {
    return a === b;
  }
}

export interface CanvasScreensProps {
  doc: WorkspaceDoc;
  /** A drag in progress: these screens shown moved by (dx, dy). */
  drag: { ids: string[]; dx: number; dy: number } | null;
  /** The camera's zoom (the arrows' stroke, and hiding them past reading). */
  zoom: number;
  /** Undoes the zoom for the title bars (titleScale). */
  chrome: number;
  appUrl: string | null | undefined;
  mainUrl?: string | null | undefined;
  mainNote?: string | null | undefined;
  onNeedMain?: (() => void) | undefined;
  /** The focused screen (its frame is the editor's), and the page the editor has it on. */
  hostId: string | null;
  hosting?: { src?: string | null } | null | undefined;
  /** Set a screen's data state (E04 FR-3); null is the live data. */
  setDataState: (id: string, state: string | null) => void;
  /** Reload one screen's frame, and no other (E04 FR-11). */
  reloadFrame: (id: string) => void;
  /** Shift+C: every connector at full strength (E05 FR-12). */
  showAllConnectors?: boolean;
  /** The screen the camera is flying into. */
  focusing: string | null;
  /** The level of detail (E03 SH-3): which frames run, and whether the screens are blocks. */
  lod: CanvasLod;
  /** Screens whose live frame has started (the load budget), loaded, and faded in over their screenshot, by frame key. */
  started: ReadonlySet<string>;
  loadedFrames: ReadonlySet<string>;
  settled: ReadonlySet<string>;
  reloadKey: number;
  shotUrl?: ((q: CanvasShotQuery) => string) | undefined;
  dataStates: DataStates | null;
  appTheme: string | null;
  /** Full screen in focus: the clear area the focused frame fills. */
  fullBox: FullBox | null;
  sel: string[];
  dimmed: (s: Pick<Screen, "id" | "route">) => boolean;
  working?: Readonly<Record<string, string>> | undefined;
  renaming: string | null;
  linkFrom: string | null;
  settingsFor: string | null;
  screenChecks: { counts: Record<string, number | null> };
  changed: ReadonlySet<string>;
  beforeShots?: Record<string, BeforeShot> | undefined;
  options?: Record<string, number> | undefined;
  screenExtra?: ((s: Screen) => ReactNode) | undefined;
  /** Space is held (space+drag pans): a press on a screen does nothing else. */
  space: { readonly current: boolean };
  hostBody: RefObject<HTMLDivElement | null>;
  frameRef: (id: string) => (el: HTMLIFrameElement | null) => void;
  frameSrcFor: (key: string, id: string, want: string) => string;
  forgetFrameSrc: (key: string) => void;
  frameLoaded: (key: string, id: string) => void;
  markShot: (key: string) => void;
  finishLink: (to: string) => void;
  pickScreen: (e: ReactPointerEvent, id: string) => string[];
  setSelected: (id: string | null) => void;
  onTitleDown: (e: ReactPointerEvent, s: Screen) => void;
  onOpen: (s: Screen) => void;
  onRename: (id: string, name: string) => void;
  setRenaming: Setter<string | null>;
  setLinkFrom: Setter<string | null>;
  setStates: (id: string, states: string[] | null) => void;
  /** #234: "Pin this state": pin what is open in the screen's frame as a named frame in its state row. */
  onPinState?: ((id: string) => void) | undefined;
  /** P1-6: "Crit deck…": a review deck of this screen (of the selection, when the screen is in it). */
  onCritDeck?: ((id: string) => void) | undefined;
  toggleSettings: (id: string) => void;
  deleteScreen: (id: string) => void;
  setFocusing: (id: string) => void;
  openEditor: (s: Screen) => void;
  focusAt: (s: Screen, clientX: number, clientY: number) => void;
}

export function CanvasScreens({
  doc, drag, zoom, chrome, showAllConnectors = false, setDataState, reloadFrame, appUrl, mainUrl, mainNote, onNeedMain, hostId, hosting, focusing, lod, started, loadedFrames, settled,
  reloadKey, shotUrl, dataStates, appTheme, fullBox, sel, dimmed, working, renaming, linkFrom, settingsFor, screenChecks,
  changed, beforeShots, options, screenExtra, space, hostBody, frameRef, frameSrcFor, forgetFrameSrc, frameLoaded, markShot,
  finishLink, pickScreen, setSelected, onTitleDown, onOpen, onRename, setRenaming, setLinkFrom, setStates, onPinState, onCritDeck, toggleSettings,
  deleteScreen, setFocusing, openEditor, focusAt,
}: CanvasScreensProps) {
  /** Esc in the rename field: the blur that follows must not save. */
  const cancelRename = useRef(false);
  // Connectors (E05 FR-12): orthogonal, 8 px corners, 16 px clear of every frame, bundled 4 px apart; straight and plain below
  // 15% zoom. Full strength for the selected screens' connectors, 35% for the rest (all at full with Shift+C).
  const connectors = useMemo(() => {
    const at = (s: Screen) => (drag?.ids.includes(s.id) ? { ...s, x: s.x + drag.dx, y: s.y + drag.dy } : s);
    const boxes = doc.screens.map((s) => ({ id: s.id, x: at(s).x, y: at(s).y, w: s.w, h: s.h }));
    const flows = flowArrows(doc, drag);
    const laid = layoutConnectors(boxes, flows.map((a) => ({ from: a.from, to: a.to })), zoom < STRAIGHT_BELOW_ZOOM, TITLE_BAR);
    return flows.flatMap((a) => {
      const l = laid.find((c) => c.from === a.from && c.to === a.to);
      if (!l) return [];
      const picked = sel.includes(a.from) || sel.includes(a.to);
      return [{ flow: a.flow, from: a.from, to: a.to, d: l.d, dashed: false, opacity: showAllConnectors || picked || !sel.length ? 1 : FAINT }];
    });
  }, [doc, drag, zoom, sel, showAllConnectors]);
  return (
    <>
      {/* Hidden by CSS (canvas-home.css) while the camera moves or a screen is focused, and here when zoomed out past reading. */}
      <svg className="ip-flow-arrows" aria-hidden="true" width="1" height="1" data-testid="flow-arrows" data-far={zoom < STRAIGHT_BELOW_ZOOM ? "" : undefined}>
        <defs>
          <marker id="ip-flow-head" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" />
          </marker>
        </defs>
        {connectors.map((a) => (
          <path
            key={`${a.flow}:${a.from}:${a.to}`}
            data-testid="flow-arrow"
            data-flow={a.flow}
            data-from={a.from}
            data-to={a.to}
            d={a.d}
            fill="none"
            strokeWidth={Math.max(1.5, 1.5 / zoom)}
            strokeDasharray={a.dashed ? `${6 / Math.max(zoom, 0.2)} ${4 / Math.max(zoom, 0.2)}` : undefined}
            opacity={a.opacity}
            markerEnd="url(#ip-flow-head)"
          />
        ))}
      </svg>
      {doc.screens.map((s0) => {
        const s = drag?.ids.includes(s0.id) ? { ...s0, x: s0.x + drag.dx, y: s0.y + drag.dy } : s0;
        const base = s.branch === "main" ? mainUrl : appUrl;
        // Selecting a screen never swaps its picture for a frame (that reloaded it): live is about the camera only.
        const hosted = s.id === hostId;
        // E04 FR-2: under 260 px of frame on screen every chip but the state chip hides; under 160 the state chip goes too.
        const wide = s.w * zoom >= 260;
        // Being focused, it starts its frame as the camera starts to fly (not once the editor is open).
        const live = !!base && (hosted || focusing === s.id || (started.has(s.id) && lod.live.has(s.id)));
        const frameKey = `${s.id}:${reloadKey}`;
        // As the canvas opens (no reload yet), only a kept shot (cachedOnly): none rather than the headless browser
        // shooting while the frames load; it is shot in the background for the next start.
        const shot = shotUrl && base ? shotUrl({ route: screenRoute(s, dataStates), w: s.w, h: s.h, theme: shotTheme(s.theme, appTheme), branch: s.branch === "main" ? "main" : null, v: `${SHOT_BOOT}-${reloadKey}`, cachedOnly: reloadKey === 0 && lod.tier === "live" }) : null;
        const own = base ? urlFor(base, screenRoute(s, dataStates)) : "";
        const src = live ? frameSrcFor(frameKey, s.id, hosted && hosting?.src && !samePage(hosting.src, own) ? hosting.src : own) : own;
        if (!live) forgetFrameSrc(frameKey);
        const needsMain = s.branch === "main" && !mainUrl;
        // Full screen: the focused screen's frame is the clear area's size (a responsive viewport), at 1:1.
        const fit = hosted && fullBox ? fullScreenFit(fullBox, s) : null;
        const fw = fit?.w ?? s.w;
        const fh = fit?.h ?? s.h;
        return (
          <div
            key={s.id}
            className="ip-screen"
            data-screen={s.id}
            data-testid="canvas-screen"
            data-route={s.route}
            data-viewport={s.viewport}
            data-theme={s.theme ?? "system"}
            data-data-state={s.dataState ?? "default"}
            data-selected={sel.includes(s.id) || undefined}
            data-dim={dimmed(s) || undefined}
            data-focused={focusing === s.id || undefined}
            data-full={fit ? "" : undefined}
            data-working={working?.[s.id] !== undefined || undefined}
            data-status={!base && appUrl === null ? "snapshot" : undefined}
            // Focused on another screen, this one is only the dimmed canvas around the editor.
            aria-hidden={(hostId && hostId !== s.id) || undefined}
            inert={(hostId && hostId !== s.id) || undefined}
            style={{ left: s.x, top: s.y - TITLE_BAR, width: fw, paddingTop: TITLE_BAR }}
            onPointerDown={(e) => {
              if (space.current) return;
              if (linkFrom) {
                e.stopPropagation();
                finishLink(s.id);
                return;
              }
              if (e.shiftKey) pickScreen(e, s.id);
              else setSelected(s.id);
            }}
            onDoubleClick={() => renaming !== s.id && onOpen(s)}
          >
            <div
              className="ip-screen-title"
              data-testid="canvas-screen-title"
              style={{ width: s.w / chrome, height: TITLE_HEIGHT, top: TITLE_BAR - TITLE_HEIGHT, transform: `scale(${chrome})` }}
              onPointerDown={(e) => onTitleDown(e, s)}
            >
              {renaming === s.id ? (
                <input
                  autoFocus
                  aria-label="Screen name"
                  defaultValue={screenTitle(s)}
                  onPointerDown={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                    if (e.key === "Escape") {
                      cancelRename.current = true;
                      (e.target as HTMLInputElement).blur();
                    }
                  }}
                  onBlur={(e) => {
                    if (!cancelRename.current && e.target.value.trim() !== screenTitle(s)) onRename(s.id, e.target.value === s.route ? "" : e.target.value);
                    cancelRename.current = false;
                    setRenaming(null);
                  }}
                />
              ) : (
                <span className="ip-screen-name">{screenTitle(s)}</span>
              )}
              {/* E04 FR-2: the route when the screen has its own name, then the three things you vary as chips: the state (FR-3),
                  the size (FR-5) and the theme (FR-6). Each opens the screen's settings. */}
              <span className="ip-screen-meta">
                {s.label ? `${s.route}` : ""}
                {s.branch ? ` · ${s.branch}` : ""}
              </span>
              <span className="ip-frame-chips" onPointerDown={(e) => e.stopPropagation()}>
                {/* E04 FR-8: the app is stopped, so this is the last picture, at 60%, and says so. */}
                {wide && !base && appUrl === null && (
                  <span className="v-chip" data-testid="frame-snapshot-chip">
                    Snapshot
                  </span>
                )}
                {s.w * zoom >= 160 && (
                  <ShellMenu
                    label={`State of ${screenTitle(s)}`}
                    testId={`frame-state-menu-${s.id}`}
                    triggerClass="v-chip"
                    plain
                    closeOnSelect
                    value={
                      <span data-testid="frame-state-chip">
                        {s.dataState ? s.dataState[0]!.toUpperCase() + s.dataState.slice(1) : "Data"}
                        <span className="c">{1 + (s0.states?.length ?? 0)}</span>
                        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M4.5 6.5L8 10l3.5-3.5" />
                        </svg>
                      </span>
                    }
                  >
                    <span className="v-menu ip-state-menu" role="group" aria-label="State" onPointerDown={(e) => e.stopPropagation()}>
                      <span className="v-gh">From fixtures</span>
                      {[null, ...(dataStates?.values ?? [])].map((v) => (
                        <button key={v ?? "live"} type="button" className={(s.dataState ?? null) === v ? "v-li v-li--on" : "v-li"} onClick={() => setDataState(s.id, v)}>
                          {v ? v[0]!.toUpperCase() + v.slice(1) : "Data"}
                          <span className="r">{v ? "" : "live"}</span>
                        </button>
                      ))}
                      <span className="v-sep" />
                      {onPinState && (
                        <button type="button" className="v-li" onClick={() => onPinState(s.id)}>
                          Pin the app&apos;s current state
                        </button>
                      )}
                      <button type="button" className="v-li" data-testid="frame-spread" onClick={() => setStates(s.id, s0.states?.length ? null : statesFor(s0, dataStates))}>
                        {s0.states?.length ? "Collapse states" : "Spread states"}
                        <span className="k2">
                          <kbd className="ip-kbd">⇧S</kbd>
                        </span>
                      </button>
                    </span>
                  </ShellMenu>
                )}
                {wide && (
                <button
                  type="button"
                  className="v-chip"
                  data-testid="frame-size-chip"
                  aria-label={`Size of ${screenTitle(s)}: ${viewportLabel(s)}`}
                  aria-expanded={settingsFor === s.id}
                  onClick={() => toggleSettings(s.id)}
                >
                  {viewportLabel(s)}
                </button>
                )}
                {wide && (
                <button
                  type="button"
                  className="v-chip"
                  data-testid="frame-theme-chip"
                  aria-label={`Theme of ${screenTitle(s)}: ${s.theme ?? "system"}`}
                  aria-expanded={settingsFor === s.id}
                  onClick={() => toggleSettings(s.id)}
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
                    <circle cx="8" cy="8" r="2.8" />
                    <path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1" />
                  </svg>
                  {s.theme ? s.theme[0]!.toUpperCase() + s.theme.slice(1) : "System"}
                </button>
                )}
              </span>
              {/* Ink v8 (B11): the screen's design check, as the prototype's header badge; it opens the screen. */}
              {screenChecks.counts[s.id] != null && (
                <button
                  type="button"
                  className="ip-check-badge"
                  data-state={screenChecks.counts[s.id] ? "warn" : "ok"}
                  data-testid="canvas-check-badge"
                  title={screenChecks.counts[s.id] ? "Values on this screen that bypass your tokens: open it to see and fix them" : "Every value on this screen uses your tokens"}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => onOpen(s)}
                >
                  {screenChecks.counts[s.id] ? `${screenChecks.counts[s.id]} off-system` : "On system"}
                </button>
              )}
              {/* #1369: changed in this session; hold B over the screen to see it before. */}
              {changed.has(s.id) && <ChangedChip screen={s} canPeek={!!beforeOf(s, changed, beforeShots ?? {})} />}
              {!!options?.[s.id] && (
                <button
                  type="button"
                  className="ip-link-btn ip-screen-options"
                  data-testid="canvas-options-chip"
                  aria-label={`Open the ${options[s.id]} options for ${screenTitle(s)}`}
                  title="Options for this screen are in its editor: open it to compare and pick"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpen(s);
                  }}
                >
                  {options[s.id]} option{options[s.id] === 1 ? "" : "s"}
                </button>
              )}
              {screenExtra?.(s)}
              {/* Ink v8: the header's chips, then Focus on the selected screen; everything else is in its ⋯ menu. */}
              <span className="ip-title-actions" onPointerDown={(e) => e.stopPropagation()}>
              {/* Focus sits in the title bar, never over the screen's content; it shows on hover and on the selected
                  screen and never gets cut off (the name and meta give way first). Double-click and Enter focus too. */}
              <button type="button" className="ip-hbtn ip-screen-focus" data-testid="canvas-focus" aria-label={`Focus ${screenTitle(s)}`} title="Focus (double-click, or Enter)" onClick={() => onOpen(s)}>
                <Icon name="open" />
                Focus
              </button>
              <ShellMenu label={`More for ${screenTitle(s)}`} testId={`screen-more-${s.id}`} triggerClass="ip-hbtn ip-screen-more" value={<Icon name="more" />} plain align="end">
              <span className="ip-screen-menu">
              {/* #1375: this screen's states beside it. */}
              <StatesMenuItems screen={s0} dataStates={dataStates} onSetStates={(states) => setStates(s.id, states)} />
              {/* #234: pin the open modal, drawer or wizard step as a named frame. */}
              {onPinState && (
                <button
                  type="button"
                  className="ip-link-btn"
                  data-testid="canvas-pin-state"
                  aria-label={`Pin this state of ${screenTitle(s)}`}
                  title="Keep what is open in this screen (a modal, a drawer, a wizard step) as a named frame beside it"
                  data-menu-close=""
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => onPinState(s.id)}
                >
                  Pin this state…
                </button>
              )}
              {/* P1-6: a review deck of this screen, or of the selection it is in. */}
              {onCritDeck && (
                <button
                  type="button"
                  className="ip-link-btn"
                  data-testid="canvas-crit-deck"
                  aria-label={sel.includes(s.id) && sel.length > 1 ? "Crit deck of the selected screens" : `Crit deck of ${screenTitle(s)}`}
                  title="Make a review page of these screens and their options, with a comment box per slide"
                  data-menu-close=""
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => onCritDeck(s.id)}
                >
                  Crit deck…
                </button>
              )}
              {/* E04 FR-11: the frame menu's own items: Reload (⌘R) this frame only, and Copy URL. */}
              {live && (
                <button
                  type="button"
                  className="ip-link-btn"
                  data-testid="canvas-reload-frame"
                  aria-label={`Reload ${screenTitle(s)}`}
                  title="Reload this frame only (⌘R)"
                  data-menu-close=""
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => reloadFrame(s.id)}
                >
                  Reload
                </button>
              )}
              {base && (
                <button
                  type="button"
                  className="ip-link-btn"
                  data-testid="canvas-copy-url"
                  aria-label={`Copy the URL of ${screenTitle(s)}`}
                  data-menu-close=""
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => void navigator.clipboard?.writeText(own)}
                >
                  Copy URL
                </button>
              )}
              <button
                type="button"
                className="ip-link-btn"
                aria-label={`Link ${screenTitle(s)} to the next screen`}
                title="Draw an arrow to the screen that comes next in a flow"
                aria-pressed={linkFrom === s.id}
                // Picking Link closes the menu (#15): the next click picks a screen, and Esc cancels it.
                data-menu-close=""
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => {
                  setLinkFrom((cur) => (cur === s.id ? null : s.id));
                }}
              >
                Link
              </button>
              <button
                type="button"
                className="ip-link-btn"
                aria-label={`Settings for ${screenTitle(s)}`}
                aria-expanded={settingsFor === s.id}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => toggleSettings(s.id)}
              >
                Settings
              </button>
              <button
                type="button"
                className="ip-link-btn"
                aria-label={`Rename ${screenTitle(s)}`}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => setRenaming(s.id)}
              >
                Rename
              </button>
              <button
                type="button"
                className="ip-link-btn"
                aria-label={`Delete ${screenTitle(s)}`}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => deleteScreen(s.id)}
              >
                Delete
              </button>
              </span>
              </ShellMenu>
              </span>
            </div>
            {/* #1358: a screen being edited shows the live mark and the current step under its title. Never the spark (#1364). */}
            {working?.[s.id] !== undefined && (
              <div className="ip-screen-working" role="status" data-testid="canvas-screen-working" style={{ top: TITLE_BAR + 4 / chrome, maxWidth: s.w / chrome, transform: `scale(${chrome})` }}>
                <span className="ip-live" data-state="busy" aria-hidden="true" />
                <span>{working[s.id]}</span>
              </div>
            )}
            {/* E04 FR-4: the screen's other states stacked behind it, 6 px apart, with a count for the rest; a click brings one forward. */}
            {!s0.states?.length && (dataStates?.values.length ?? 0) > 0 && !hosted && (
              <span className="ip-state-stack" aria-hidden="true" style={{ top: TITLE_BAR, width: fw, height: fh }}>
                {dataStates!.values.slice(0, 2).map((v, n) => (
                  <i
                    key={v}
                    className="ip-state-sheet"
                    data-testid="state-sheet"
                    data-state={v}
                    style={{ transform: `translate(${(n + 1) * 6}px, ${(n + 1) * 6}px)` }}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      setDataState(s.id, v);
                    }}
                  />
                ))}
                {dataStates!.values.length > 2 && <b className="v-stackn" style={{ right: -18, bottom: -18, position: "absolute" }}>+{dataStates!.values.length - 2}</b>}
              </span>
            )}
            <div className="ip-screen-body" style={{ height: fh }} ref={hosted ? hostBody : undefined} data-testid={hosted ? "frame-box" : undefined}>
              {live ? (
                <>
                {/* The screenshot (or, until there is one, a dither ghost) stays under the frame until the app has loaded
                    in it and faded in: no white flash. */}
                {!settled.has(frameKey) && (
                  <div className="ip-screen-frame-under" aria-hidden="true">
                    <div className="ip-screen-ghost" />
                    {shot && <CanvasShot title={screenTitle(s)} src={shot} onLoaded={() => markShot(frameKey)} />}
                  </div>
                )}
                <iframe
                  key={reloadKey}
                  ref={frameRef(s.id)}
                  className="ip-screen-frame"
                  data-loading={!loadedFrames.has(frameKey) || undefined}
                  onLoad={() => frameLoaded(frameKey, s.id)}
                  src={src}
                  // Focused, it is the editor's frame ("Your app"), and takes the keyboard and the pointer.
                  title={hosted ? "Your app" : `Screen ${screenTitle(s)}`}
                  tabIndex={hosted ? 0 : -1}
                  style={{ width: fw, height: fh }}
                />
                </>
              ) : (
                <div className="ip-screen-placeholder" data-testid="canvas-screen-placeholder">
                  {base && <div className="ip-screen-ghost" aria-hidden="true" />}
                  {shot && !lod.block && <CanvasShot title={screenTitle(s)} src={shot} onLoaded={() => markShot(frameKey)} />}
                  {screenTitle(s)}
                  {needsMain && (
                    <span className="ip-screen-branch-note" data-testid="canvas-screen-main-note">
                      {" "}
                      · main: {mainNote ?? "not running"}
                      {onNeedMain && (
                        <button type="button" className="ip-link-btn" onPointerDown={(e) => e.stopPropagation()} onClick={onNeedMain}>
                          Start main app
                        </button>
                      )}
                    </span>
                  )}
                </div>
              )}
              {/* Catches clicks so the frame is a preview here. Ink v8 focus: a click on a screen flies into it and opens it
                  with the element under the pointer selected; its title bar selects it (and drags it). */}
              {!hosted && (
                <div
                  className="ip-screen-shield"
                  // A click selects the screen; a double-click focuses it (flies in, the element under the pointer selected).
                  onClick={(e) => {
                    if (e.shiftKey || e.detail > 1 || linkFrom || hostId) return;
                    setSelected(s0.id);
                  }}
                  onDoubleClick={(e) => {
                    if (e.shiftKey || linkFrom) return;
                    // Focused on another screen: double-clicking this one moves the focus to it.
                    if (hostId) {
                      setFocusing(s0.id);
                      openEditor(s0);
                      return;
                    }
                    focusAt(s0, e.clientX, e.clientY);
                  }}
                />
              )}
            </div>
          </div>
        );
      })}
    </>
  );
}
