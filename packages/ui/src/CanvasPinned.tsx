/**
 * Pinned states on the canvas (#234): an open modal, drawer or wizard step pinned from a screen ("Pin this
 * state", ./PinStateDialog.tsx) is a named frame in the screen's state row, after its data-state frames
 * (./CanvasStates.tsx). The layout is canvasModel's `pinnedFrames`; only the pins are saved, with their screen.
 *
 * A pinned frame runs the app live, like a state frame: it loads the pin's route, and when the app's overlay
 * says `inspa:ready` it is sent the stored recipe (`inspa:restore-state`, ./stateRecipe.ts). Until the app says
 * it is restored, the frame stays hidden over the route's cached shot; if the restore fails (or the app never
 * answers) the frame says "Couldn't open this state" with Remove, never the base route as if it were the state.
 *
 * Each frame has a × (remove) and a ⋯ menu: Open in focus, Rename, Remove. Changes go through the canvas's
 * `change`, so they are saved and undoable.
 */
import { useEffect, useRef, useState } from "react";
import { CanvasShot, type CanvasShotQuery, SHOT_BOOT } from "./CanvasShot.js";
import { type Camera, isVisible, type PinnedFrame, type PinnedState, pinnedFrames, type Screen, screenTitle, STATE_SCALE, TITLE_BAR, TITLE_HEIGHT } from "./canvasModel.js";
import { Icon } from "./Icon.js";
import { Tooltip } from "./kit/index.js";
import { PROTOCOL_VERSION } from "./protocol.js";
import { Menu as ShellMenu } from "./shell/Menu.js";
import { RESTORE_WAIT_MS, restoreState } from "./stateRecipe.js";

export interface CanvasPinnedProps {
  /** The screens as drawn (a drag's offset applied), so the frames follow a screen while it moves. */
  screens: Screen[];
  appUrl: string | null | undefined;
  mainUrl?: string | null | undefined;
  cam: Camera;
  size: { w: number; h: number };
  /** Undoes the zoom for the titles (canvasModel's `titleScale`). */
  chrome: number;
  reloadKey: number;
  shotUrl?: ((q: CanvasShotQuery) => string) | undefined;
  /** Whether a screen's pinned frames may start their live frames now (as for state frames). Absent: at once. */
  ready?: ((screenId: string) => boolean) | undefined;
  /** "Open in focus" (double-click, Enter): the editor on the screen, at the pin's route. */
  onOpen: (screen: Screen, pin: PinnedState) => void;
  onRename?: ((screen: Screen, pin: PinnedState) => void) | undefined;
  onRemove?: ((screen: Screen, pin: PinnedState) => void) | undefined;
  /** A pinned frame was focused: the canvas clears its own selection. */
  onSelect?: () => void;
}

/** Where a pinned frame's restore is: asked (or not yet), done, or failed with why. */
export type RestoreStatus = { status: "pending" } | { status: "restored" } | { status: "failed"; reason: string };

const keyOf = (f: PinnedFrame) => `${f.screen}:${f.pin.id}`;

export function CanvasPinned({ screens, appUrl, mainUrl, cam, size, chrome, reloadKey, shotUrl, ready, onOpen, onRename, onRemove, onSelect }: CanvasPinnedProps) {
  const [focused, setFocused] = useState<string | null>(null);
  useEffect(() => {
    if (!focused) return;
    const onDown = (e: PointerEvent) => {
      const hit = (e.target as HTMLElement | null)?.closest?.("[data-pinned-frame]")?.getAttribute("data-pinned-frame");
      if (hit !== focused) setFocused(hit ?? null);
    };
    window.addEventListener("pointerdown", onDown, true);
    return () => window.removeEventListener("pointerdown", onDown, true);
  }, [focused]);

  /** Each pinned frame's iframe, its screen's theme and the recipe to restore, by frame key. */
  const frames = useRef(new Map<string, { el: HTMLIFrameElement; theme: string | null; recipe: unknown }>());
  const [restore, setRestore] = useState<Record<string, RestoreStatus & { n: number }>>({});
  /** Each frame's restore attempt: a newer one (a reload, the app saying ready again) wins over an older answer. */
  const attempt = useRef(new Map<string, number>());
  // A reload (an edit landed) reloads every frame: each is restored again, a failed one too.
  useEffect(() => {
    attempt.current.clear();
    setRestore({});
  }, [reloadKey]);
  const setStatus = (key: string, n: number, st: RestoreStatus) => {
    if (attempt.current.get(key) !== n) return;
    setRestore((cur) => ({ ...cur, [key]: { ...st, n } }));
  };
  const setStatusRef = useRef(setStatus);
  setStatusRef.current = setStatus;

  // The app in a pinned frame says `inspa:ready`: hello, its screen's theme, then put it back in the pinned state.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const msg = e.data as { type?: unknown; version?: unknown } | null;
      if (!msg || typeof msg !== "object" || msg.version !== PROTOCOL_VERSION || msg.type !== "inspa:ready") return;
      const hit = [...frames.current].find(([, f]) => f.el.contentWindow === e.source);
      if (!hit) return;
      const [key, f] = hit;
      const win = e.source as Window;
      win.postMessage({ type: "inspa:hello", version: PROTOCOL_VERSION }, "*");
      if (f.theme) win.postMessage({ type: "inspa:force-theme", version: PROTOCOL_VERSION, theme: f.theme }, "*");
      const n = (attempt.current.get(key) ?? 0) + 1;
      attempt.current.set(key, n);
      setStatusRef.current(key, n, { status: "pending" });
      void restoreState(win, f.recipe).then((r) => setStatusRef.current(key, n, r.ok ? { status: "restored" } : { status: "failed", reason: r.reason }));
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const withPins = screens.filter((s) => s.pinned?.length);
  if (!withPins.length) return null;
  return (
    <>
      {withPins.flatMap((s) =>
        pinnedFrames(s).map((f) => {
          const key = keyOf(f);
          const st = restore[key];
          return (
            <PinnedFrameView
              key={key}
              screen={s}
              frame={f}
              base={s.branch === "main" ? mainUrl : appUrl}
              visible={size.w <= 0 || isVisible({ ...s, x: f.x, y: f.y, w: f.w, h: f.h }, cam, size.w, size.h)}
              start={ready ? ready(s.id) : true}
              chrome={chrome}
              reloadKey={reloadKey}
              shotUrl={shotUrl}
              focused={focused === key}
              restore={st ?? { status: "pending" }}
              frameRef={(el) => {
                if (el) frames.current.set(key, { el, theme: s.theme ?? null, recipe: f.pin.recipe });
                else frames.current.delete(key);
              }}
              onNoAnswer={() => {
                // Loaded, and the app never said ready (no overlay in it): nothing will restore it.
                if (attempt.current.has(key)) return;
                attempt.current.set(key, 0);
                setStatus(key, 0, { status: "failed", reason: "The app in this frame never answered inspa." });
              }}
              onFocus={() => {
                setFocused(key);
                onSelect?.();
              }}
              onOpen={() => onOpen(s, f.pin)}
              {...(onRename ? { onRename: () => onRename(s, f.pin) } : {})}
              {...(onRemove ? { onRemove: () => onRemove(s, f.pin) } : {})}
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

function PinnedFrameView({
  screen: s,
  frame: f,
  base,
  visible,
  start,
  chrome,
  reloadKey,
  shotUrl,
  focused,
  restore,
  frameRef,
  onNoAnswer,
  onFocus,
  onOpen,
  onRename,
  onRemove,
}: {
  screen: Screen;
  frame: PinnedFrame;
  base: string | null | undefined;
  visible: boolean;
  start: boolean;
  chrome: number;
  reloadKey: number;
  shotUrl?: ((q: CanvasShotQuery) => string) | undefined;
  focused: boolean;
  restore: RestoreStatus;
  frameRef: (el: HTMLIFrameElement | null) => void;
  onNoAnswer: () => void;
  onFocus: () => void;
  onOpen: () => void;
  onRename?: () => void;
  onRemove?: () => void;
}) {
  const [seen, setSeen] = useState(visible);
  useEffect(() => {
    if (visible) setSeen(true);
  }, [visible]);
  // Live like the state frames: started once, then never unmounted.
  const [live, setLive] = useState(start || focused);
  useEffect(() => {
    if (start || focused) setLive(true);
  }, [start, focused]);
  const [loaded, setLoaded] = useState<number | null>(null);
  // A frame that loaded and whose app never says ready gets a plain failure, not an endless wait.
  const noAnswer = useRef(onNoAnswer);
  noAnswer.current = onNoAnswer;
  useEffect(() => {
    if (loaded === null) return;
    const t = setTimeout(() => noAnswer.current(), RESTORE_WAIT_MS);
    return () => clearTimeout(t);
  }, [loaded]);
  const restored = restore.status === "restored";
  const failed = restore.status === "failed";
  const name = f.pin.name;
  const shot = shotUrl && base && seen && !restored && !failed ? shotUrl({ route: f.pin.route, w: s.w, h: s.h, theme: s.theme, branch: s.branch === "main" ? "main" : null, v: `${SHOT_BOOT}-${reloadKey}`, cachedOnly: true }) : null;
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  return (
    <div
      className="ip-screen ip-sframe"
      data-testid="canvas-pinned"
      data-pinned-frame={`${f.screen}:${f.pin.id}`}
      data-of={f.screen}
      data-pin={f.pin.id}
      data-restore={restore.status}
      data-selected={focused || undefined}
      role="button"
      tabIndex={0}
      aria-label={`${name}, pinned state of ${screenTitle(s)}${failed ? ", couldn't open it" : ""}. Double-click to open it in focus.`}
      style={{ left: f.x, top: f.y - TITLE_BAR, width: f.w, paddingTop: TITLE_BAR }}
      onPointerDown={(e) => {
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
      <div className="ip-screen-title ip-sframe-title" data-testid="canvas-pinned-title" style={{ width: f.w / chrome, height: TITLE_HEIGHT, top: TITLE_BAR - TITLE_HEIGHT, transform: `scale(${chrome})` }}>
        <span className="ip-screen-name" data-testid="canvas-pinned-label">
          {name}
        </span>
        <span className="ip-screen-meta">{` · ${f.pin.route}`}</span>
        <span className="v-chip v-chip--pin" data-testid="pinned-chip">Pinned</span>
        {(onRemove || onRename) && (
          <span className="ip-title-actions" onPointerDown={stop} onDoubleClick={stop}>
            <ShellMenu label={`More for ${name}`} testId={`pinned-more-${f.screen}-${f.pin.id}`} triggerClass="ip-hbtn ip-screen-more" value={<Icon name="more" />} plain align="end" closeOnSelect>
              <span className="ip-screen-menu">
                <button type="button" className="ip-link-btn" data-testid="canvas-pinned-open" onClick={onOpen}>
                  Open in focus
                </button>
                {onRename && (
                  <button type="button" className="ip-link-btn" data-testid="canvas-pinned-rename" onClick={onRename}>
                    Rename
                  </button>
                )}
                {onRemove && (
                  <button type="button" className="ip-link-btn" data-testid="canvas-pinned-remove-item" onClick={onRemove}>
                    Remove this pinned state
                  </button>
                )}
              </span>
            </ShellMenu>
            {onRemove && (
              <Tooltip content="Remove this pinned state" delay={150}>
                <button type="button" className="ip-hbtn ip-screen-more ip-sframe-remove" data-testid="canvas-pinned-remove" aria-label={`Remove the pinned state ${name}`} onClick={onRemove}>
                  <Icon name="close" />
                </button>
              </Tooltip>
            )}
          </span>
        )}
      </div>
      <div className="ip-screen-body ip-sframe-body" style={{ height: f.h }}>
        {shot && (
          <div className="ip-screen-frame-under" aria-hidden="true">
            <CanvasShot title={name} src={shot} />
          </div>
        )}
        {!shot && !restored && !failed && (
          <div className="ip-screen-frame-under" aria-hidden="true">
            <div className="ip-screen-placeholder ip-sframe-placeholder">{name}</div>
          </div>
        )}
        {/* A failed restore unmounts the frame: the base route never passes for the state. */}
        {live && base && !failed && (
          <iframe
            key={reloadKey}
            ref={frameRef}
            className="ip-screen-frame ip-sframe-frame"
            data-testid="canvas-pinned-live"
            // Hidden until the app says it is in the pinned state: the base route never passes for it.
            data-loading={!restored || undefined}
            src={urlFor(base, f.pin.route)}
            title={`Screen ${name}`}
            tabIndex={-1}
            onLoad={() => setLoaded(reloadKey)}
            style={{ width: s.w, height: s.h, transform: `scale(${STATE_SCALE})` }}
          />
        )}
        {failed ? (
          <>
            <div className="ip-screen-placeholder ip-sframe-placeholder" role="alert" data-testid="canvas-pinned-failed" title={restore.reason}>
              <span>
                Couldn't open this state
                {onRemove && (
                  <>
                    {" "}
                    <button type="button" className="ip-link-btn" data-testid="canvas-pinned-failed-remove" onPointerDown={stop} onClick={onRemove}>
                      Remove
                    </button>
                  </>
                )}
              </span>
            </div>
            <div className="ip-sframe-missing-edge" aria-hidden="true" />
          </>
        ) : (
          <div className="ip-screen-shield" />
        )}
      </div>
    </div>
  );
}
