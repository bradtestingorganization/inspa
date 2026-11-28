/**
 * States beside a screen (#1375): with states shown, a screen gets a row of smaller sibling
 * frames, one per data state the app declared (#291) plus Loading and Request error (#307), each
 * titled with its state and route ("Loading · /"). The layout is canvasModel's `stateFrames`: only
 * the list of states is saved, so the frames follow their screen and go with it.
 *
 * A state frame runs the real app in that state, live like the screens' own frames (Canvas.tsx,
 * preload): it starts once its screen's frame has loaded (or the canvas has finished booting), so
 * the dev server is not asked for every state at once, and is then never unmounted, so a pan or a
 * zoom reloads nothing. Until the app has loaded in it, the cached screenshot (./CanvasShot.tsx)
 * shows underneath. A state that renders the same as Live (./stateCheck.ts) gets a warn edge and
 * is labelled "missing": the app has no design of its own for it.
 *
 * Each frame has a × (remove this state view) and a ⋯ menu: Open in focus, Remove, Hide all
 * states, and Add state view for the states not shown. The screen's own ⋯ menu has the same
 * show / hide / add items (`StatesMenuItems`). Every change goes through the canvas's `change`,
 * so it is saved in `.inspa/workspace.json` and undoable.
 */
import { useEffect, useRef, useState } from "react";
import { CanvasShot, type CanvasShotQuery } from "./CanvasShot.js";
import { type Camera, isVisible, type Screen, STATE_SCALE, type StateFrame, stateFrames, stateLabel, stateRoute, statesFor, screenTitle, TITLE_BAR, TITLE_HEIGHT } from "./canvasModel.js";
import { Icon } from "./Icon.js";
import { Tooltip } from "./kit/index.js";
import { type DataStates, PROTOCOL_VERSION } from "./protocol.js";
import { Menu as ShellMenu } from "./shell/Menu.js";
import { stateShotUrls, type StateVerdict, useStateVerdict } from "./stateCheck.js";

/** The states a screen could show that it does not show yet ("Add state view"). */
export function addableStates(screen: Screen, dataStates: DataStates | null): string[] {
  const shown = new Set(screen.states ?? []);
  return statesFor(screen, dataStates).filter((st) => !shown.has(st));
}

/**
 * The screen's ⋯ menu items for its states: Show states / Hide all states (the toggle), then
 * "Add state view: …" for each state it does not show yet.
 */
export function StatesMenuItems({ screen, dataStates, onSetStates }: { screen: Screen; dataStates: DataStates | null; onSetStates: (states: string[] | null) => void }) {
  const on = !!screen.states?.length;
  const add = on ? addableStates(screen, dataStates) : [];
  return (
    <>
      <button
        type="button"
        className="ip-link-btn"
        data-testid="canvas-states-toggle"
        aria-pressed={on}
        aria-label={`${on ? "Hide all states" : "Show the states"} of ${screenTitle(screen)}`}
        title={on ? "Remove every state view beside this screen" : "Show this screen's states beside it: each data state your app declares, Loading and Request error"}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          onSetStates(on ? null : statesFor(screen, dataStates));
        }}
      >
        {on ? "Hide all states" : "Show states"}
      </button>
      {add.map((st) => (
        <button
          key={st}
          type="button"
          className="ip-link-btn"
          data-testid={`canvas-state-add-${st}`}
          aria-label={`Add state view: ${stateLabel(st)}`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onSetStates([...(screen.states ?? []), st]);
          }}
        >
          Add state view: {stateLabel(st)}
        </button>
      ))}
    </>
  );
}

export interface CanvasStatesProps {
  /** The screens as drawn (a drag's offset applied), so the frames follow a screen while it moves. */
  screens: Screen[];
  appUrl: string | null | undefined;
  mainUrl?: string | null | undefined;
  dataStates: DataStates | null;
  cam: Camera;
  size: { w: number; h: number };
  /** Undoes the zoom for the titles (canvasModel's `titleScale`). */
  chrome: number;
  reloadKey: number;
  shotUrl?: ((q: CanvasShotQuery) => string) | undefined;
  /**
   * Whether a screen's state frames may start their live frames now: its own frame has loaded, or the
   * canvas has finished booting. Once started, a state frame is never unmounted. Absent: start at once.
   */
  ready?: ((screenId: string) => boolean) | undefined;
  /** Open the editor on the screen with the state forced ("Open in focus", double-click, Enter). */
  onOpen: (screen: Screen, state: string) => void;
  /** Change which states a screen shows (null: none). Saved and undoable (the canvas's `change`). */
  onSetStates?: ((screen: Screen, states: string[] | null) => void) | undefined;
  /** A state frame was focused: the canvas clears its own selection. */
  onSelect?: () => void;
}

const frameKey = (f: StateFrame) => `${f.screen}:${f.state}`;

export function CanvasStates({ screens, appUrl, mainUrl, dataStates, cam, size, chrome, reloadKey, shotUrl, ready, onOpen, onSetStates, onSelect }: CanvasStatesProps) {
  /** The focused (selected) state frame (`screen:state`). */
  const [focused, setFocused] = useState<string | null>(null);
  // A click anywhere else takes the focus away.
  useEffect(() => {
    if (!focused) return;
    const onDown = (e: PointerEvent) => {
      const hit = (e.target as HTMLElement | null)?.closest?.("[data-state-frame]")?.getAttribute("data-state-frame");
      if (hit !== focused) setFocused(hit ?? null);
    };
    window.addEventListener("pointerdown", onDown, true);
    return () => window.removeEventListener("pointerdown", onDown, true);
  }, [focused]);

  // Each state frame's app says `inspa:ready`: say hello and force its screen's theme, as the canvas does for the screens.
  const frames = useRef(new Map<string, { el: HTMLIFrameElement; theme: string | null }>());
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const msg = e.data as { type?: unknown; version?: unknown } | null;
      if (!msg || typeof msg !== "object" || msg.version !== PROTOCOL_VERSION || msg.type !== "inspa:ready") return;
      const hit = [...frames.current.values()].find((f) => f.el.contentWindow === e.source);
      if (!hit) return;
      const win = e.source as Window;
      win.postMessage({ type: "inspa:hello", version: PROTOCOL_VERSION }, "*");
      if (hit.theme) win.postMessage({ type: "inspa:force-theme", version: PROTOCOL_VERSION, theme: hit.theme }, "*");
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const withStates = screens.filter((s) => s.states?.length);
  if (!withStates.length) return null;
  return (
    <>
      {withStates.flatMap((s) =>
        stateFrames(s).map((f) => {
          const key = frameKey(f);
          const setStates = onSetStates ? (states: string[] | null) => onSetStates(s, states) : undefined;
          return (
            <StateFrameView
              key={key}
              screen={s}
              frame={f}
              base={s.branch === "main" ? mainUrl : appUrl}
              dataStates={dataStates}
              visible={size.w <= 0 || isVisible({ ...s, x: f.x, y: f.y, w: f.w, h: f.h }, cam, size.w, size.h)}
              start={ready ? ready(s.id) : true}
              chrome={chrome}
              reloadKey={reloadKey}
              shotUrl={shotUrl}
              focused={focused === key}
              frameRef={(el) => {
                if (el) frames.current.set(key, { el, theme: s.theme ?? null });
                else frames.current.delete(key);
              }}
              onFocus={() => {
                setFocused(key);
                onSelect?.();
              }}
              onOpen={() => onOpen(s, f.state)}
              {...(setStates
                ? {
                    onRemove: () => setStates((s.states ?? []).filter((x) => x !== f.state)),
                    onHideAll: () => setStates(null),
                    onAdd: (st: string) => setStates([...(s.states ?? []), st]),
                  }
                : {})}
            />
          );
        }),
      )}
    </>
  );
}

function urlFor(appUrl: string, route: string): string {
  try {
    return new URL(route, appUrl).toString();
  } catch {
    return appUrl;
  }
}

const VERDICT_TITLE: Record<StateVerdict, string> = {
  checking: "Comparing this state with Live…",
  shown: "This state has its own design",
  missing: "Renders the same as Live: your app has no design for this state yet",
  unknown: "",
};

function StateFrameView({
  screen: s,
  frame: f,
  base,
  dataStates,
  visible,
  start,
  chrome,
  reloadKey,
  shotUrl,
  focused,
  frameRef,
  onFocus,
  onOpen,
  onRemove,
  onHideAll,
  onAdd,
}: {
  screen: Screen;
  frame: StateFrame;
  base: string | null | undefined;
  dataStates: DataStates | null;
  visible: boolean;
  start: boolean;
  chrome: number;
  reloadKey: number;
  shotUrl?: ((q: CanvasShotQuery) => string) | undefined;
  focused: boolean;
  frameRef: (el: HTMLIFrameElement | null) => void;
  onFocus: () => void;
  onOpen: () => void;
  onRemove?: () => void;
  onHideAll?: () => void;
  onAdd?: (state: string) => void;
}) {
  // Shots (the picture under a loading frame, and the "missing" check) are asked for once the frame has been in view.
  const [seen, setSeen] = useState(visible);
  useEffect(() => {
    if (visible) setSeen(true);
  }, [visible]);
  // Live like the screens (preload): started once, then never unmounted, whatever the camera or the focus does.
  const [live, setLive] = useState(start || focused);
  useEffect(() => {
    if (start || focused) setLive(true);
  }, [start, focused]);
  const [loaded, setLoaded] = useState<number | null>(null);
  const isLoaded = loaded === reloadKey;
  const urls = shotUrl && base && seen ? stateShotUrls(shotUrl, s, f.state, dataStates, reloadKey) : null;
  const verdict = useStateVerdict(urls);
  const missing = verdict === "missing";
  const route = stateRoute(s, f.state, dataStates);
  const name = `${screenTitle(s)}, ${f.label}`;
  const add = onAdd ? addableStates(s, dataStates) : [];
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  return (
    <div
      className="ip-screen ip-sframe"
      data-testid="canvas-state"
      data-state-frame={`${f.screen}:${f.state}`}
      data-of={f.screen}
      data-state={f.state}
      data-verdict={verdict}
      data-selected={focused || undefined}
      role="button"
      tabIndex={0}
      aria-label={`${name}${missing ? ", missing" : ""}. Double-click to open it in focus.`}
      style={{ left: f.x, top: f.y - TITLE_BAR, width: f.w, paddingTop: TITLE_BAR }}
      onPointerDown={(e) => {
        // Not the canvas's to pan from: with its pointer capture the double-click would never reach this frame.
        e.stopPropagation();
        onFocus();
      }}
      onDoubleClick={onOpen}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          onOpen();
        } else if ((e.key === "Delete" || e.key === "Backspace") && onRemove) {
          e.preventDefault();
          e.stopPropagation();
          onRemove();
        }
      }}
    >
      <div className="ip-screen-title ip-sframe-title" data-testid="canvas-state-title" style={{ width: f.w / chrome, height: TITLE_HEIGHT, top: TITLE_BAR - TITLE_HEIGHT, transform: `scale(${chrome})` }} title={VERDICT_TITLE[verdict] || undefined}>
        <span className="ip-screen-name" data-testid="canvas-state-label">
          {f.label}
        </span>
        <span className="ip-screen-meta">{` · ${s.route}`}</span>
        {missing && (
          <span className="ip-sframe-missing" data-testid="canvas-state-missing">
            missing
          </span>
        )}
        {onRemove && (
          <span className="ip-title-actions" onPointerDown={stop} onDoubleClick={stop}>
            <ShellMenu label={`More for ${f.label} of ${screenTitle(s)}`} testId={`state-more-${f.screen}-${f.state}`} triggerClass="ip-hbtn ip-screen-more" value={<Icon name="more" />} plain align="end" closeOnSelect>
              <span className="ip-screen-menu">
                <button type="button" className="ip-link-btn" data-testid="canvas-state-open" onClick={onOpen}>
                  Open in focus
                </button>
                <button type="button" className="ip-link-btn" data-testid="canvas-state-remove-item" onClick={onRemove}>
                  Remove this state view
                </button>
                {onHideAll && (
                  <button type="button" className="ip-link-btn" data-testid="canvas-state-hide-all" onClick={onHideAll}>
                    Hide all states
                  </button>
                )}
                {add.map((st) => (
                  <button key={st} type="button" className="ip-link-btn" data-testid={`canvas-state-add-${st}`} onClick={() => onAdd?.(st)}>
                    Add state view: {stateLabel(st)}
                  </button>
                ))}
              </span>
            </ShellMenu>
            <Tooltip content="Remove this state view" delay={150}>
              <button type="button" className="ip-hbtn ip-screen-more ip-sframe-remove" data-testid="canvas-state-remove" aria-label={`Remove the ${f.label} view of ${screenTitle(s)}`} onClick={onRemove}>
                <Icon name="close" />
              </button>
            </Tooltip>
          </span>
        )}
      </div>
      <div className="ip-screen-body ip-sframe-body" style={{ height: f.h }}>
        {urls && !isLoaded && (
          <div className="ip-screen-frame-under" aria-hidden="true">
            <CanvasShot title={name} src={urls.state} />
          </div>
        )}
        {live && base ? (
          <iframe
            key={reloadKey}
            ref={frameRef}
            className="ip-screen-frame ip-sframe-frame"
            data-testid="canvas-state-live"
            data-loading={(!isLoaded && !!urls) || undefined}
            src={urlFor(base, route)}
            title={`Screen ${name}`}
            tabIndex={-1}
            onLoad={() => setLoaded(reloadKey)}
            style={{ width: s.w, height: s.h, transform: `scale(${STATE_SCALE})` }}
          />
        ) : (
          !urls && <div className="ip-screen-placeholder ip-sframe-placeholder">{f.label}</div>
        )}
        {/* "Not real yet" (Ink v8, I6): a warn inset edge around the live render. It never hides the app. */}
        {missing && <div className="ip-sframe-missing-edge" aria-hidden="true" />}
        <div className="ip-screen-shield" />
      </div>
    </div>
  );
}
