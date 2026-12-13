/**
 * The transient surfaces of the new editor (master doc › E12 Surfaces), drawn with the kit's classes
 * (@inspa/kit/surfaces.css, menu.css):
 *
 * - **Banner** (SF-6): the one banner that is true right now, top centre between the islands, from the session's
 *   `banners` signals by priority (banners.ts). V3-11 SF-8 (#1432): the app stopped ("! The app stopped responding on
 *   /invoices · Restart app") and inspa gone (Disconnected) are errors: a 1.5 px danger ring, a "!" mark and words,
 *   never colour alone, and `role="alert"` (a warn or quiet banner keeps `role="status"`).
 * - **Toasts** (SF-4): bottom left, newest last, three at most; the pointer on the stack pauses every timer.
 * - **Context menu** (SF-3): opened by `openMenu` at the pointer with a registered target's items; type to filter,
 *   arrows walk, ↵ runs, Esc closes it alone (it stops there, so an open island popover stays) and focus goes back.
 *
 * Motion (master doc › V3-01 Motion): a toast and the banner arrive on their own, so they enter on liquid's soft spring
 * (`useLiquid`, data-state/data-motion), except the Viewing banner, which comes down from the top edge on glide
 * (V3-10 MO-HI-5); reduced motion makes that the 120 ms fade. Both leave on the 120 ms fade
 * (useLeaving), reduced motion included. The menu scales .97 → 1 and fades
 * from the pointer corner in 80 ms, with no animation when a second menu replaces the first.
 */
import "@inspa/kit/surfaces.css";
import "@inspa/kit/menu.css";
import "./surfaces.css";
import { liquid } from "@inspa/kit/motion";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { useCommands, useDoc, useSession, useView, useViewApi } from "../stores.js";
import { useLiquid } from "../useLiquid.js";
import { useGlidePill } from "./useGlidePill.js";
import { useLeaving } from "./useLeaving.js";
import { escEndsViewing } from "../history/viewingKeys.js";
import { openFeedbackSheet } from "../feedback/FeedbackSheet.js";
import { BUILD_SIMPLE_TEXT, buildLine, fixBuildText, pickBanner, sessionSignals } from "./banners.js";
import { useBuildFact } from "../frames/facts.js";
import { attachToComposer, useComposerListening } from "../composer/attach.js";
import { bannerMove } from "./bannerMorph.js";
import { filterItems, menuItems, stepIndex, submenuItems, withSeparators, type MenuItem, type MenuTarget } from "./menu.js";
import { createSurfaceStack } from "./stack.js";
import { toasts } from "./toasts.js";
import { toastsPlace } from "./toastPlace.js";
import { tip } from "./tips.js";
import { ConfirmDialog, DropOverlay, SystemNotifications } from "./Overlays.js";
import { Tooltips } from "./Tooltips.js";

/** The open surfaces of this page (one of each kind; Esc closes the top one). */
export const surfaces = createSurfaceStack();

interface OpenMenu {
  target: MenuTarget;
  x: number;
  y: number;
  context?: unknown;
}

/** Opens `target`'s menu at a point in the window; it replaces any open menu. Nothing opens when it has no items. */
export function openMenu(target: MenuTarget, x: number, y: number, context?: unknown): boolean {
  if (!menuItems(target, context).length) return false;
  const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
  surfaces.open<OpenMenu>("menu", { target, x, y, context }, opener);
  return true;
}

function useOpen<T>(kind: "menu"): T | null {
  const get = () => (surfaces.get(kind)?.value as T | undefined) ?? null;
  return useSyncExternalStore(surfaces.subscribe, get, get);
}

export function Surfaces() {
  return (
    <>
      <BannerSlot />
      <Toasts />
      <ContextMenu />
      <ConfirmDialog />
      <DropOverlay />
      <SystemNotifications />
      <Tooltips />
    </>
  );
}

/**
 * V3-10 MO-HI-5: the Viewing banner enters from the top edge, on glide: translateY -12 → 0, scale .96 → 1, opacity
 * 0 → 1, origin top centre. Every other banner and the toasts keep soft from y 6. Reduced motion: liquid's 120 ms fade.
 */
const VIEWING_ENTER = { spring: "glide", origin: "50% 0%", y: -12 } as const;

/** V3-11 MO-SF-14: the SF-8 banners (the app stopped, inspa gone) enter the same way: from above, on glide. */
const GLIDES_IN = new Set(["viewing", "app", "disconnected"]);

/** The screen the SF-8 banner names: the focused frame, else the selected one, else the first live screen. */
function useStoppedRoute(): string | null {
  const focused = useView((s) => s.focusedFrame);
  const selected = useView((s) => s.selected);
  return useDoc((s) => {
    const live = s.frames.filter((f) => !f.draft && f.route);
    const pick = live.find((f) => f.id === focused) ?? live.find((f) => f.id === selected) ?? live[0];
    return pick?.route ?? null;
  });
}

function BannerSlot() {
  const signals = useSession((s) => s.banners);
  const app = useSession((s) => s.app.state);
  const managed = useSession((s) => s.app.managed);
  const route = useStoppedRoute();
  const commands = useCommands();
  // SF-8: Restart app turns the island to Starting at once, but the banner stays (its button says Restarting) until the
  // app answers again; it leaves when the status says running.
  const stoppedBefore = useRef(false);
  if (app === "stopped") stoppedBefore.current = true;
  else if (app !== "starting") stoppedBefore.current = false;
  const restarting = app === "starting" && stoppedBefore.current;
  const appState = restarting ? "stopped" : app;
  const following = useSession((s) => s.people.find((p) => p.id === s.following)?.name ?? null);
  // Viewing a History step (V3-10 / SF-10): "Viewing 1 turn ago · read-only" (or "Viewing 13:30").
  const viewingObj = useView((s) => s.historyViewing);
  const viewingLabel = viewingObj
    ? viewingObj.turnsAgo !== undefined && viewingObj.turnsAgo > 0
      ? viewingObj.turnsAgo === 1
        ? "1 turn ago · read-only"
        : `${viewingObj.turnsAgo} turns ago · read-only`
      : viewingObj.at
    : null;
  const view = useViewApi();
  // FR-8 / SF-6 (#1728): a broken build from the frames' facts is the build banner's line (after SF-8's inspa gone and app stopped).
  const build = useBuildFact();
  const depth = useView((s) => s.depth);
  const line = buildLine(build, depth);
  const banner = pickBanner({
    ...sessionSignals({ banners: signals, app: { state: appState, managed } }, following, route),
    ...(line ? { build: line } : {}),
    ...(viewingLabel ? { viewing: viewingLabel } : {}),
  });
  // Esc while viewing (SF-6): Back to now, only while the Viewing banner is the one showing (a build broken or Following
  // banner outranks it and keeps its own Esc), and unless a sheet, popover or menu is above it or you are typing. It is
  // caught before the canvas, so the same Esc doesn't also clear the selection, and focus goes back to the History button
  // (the sheet you came from closed when viewing began).
  const showsViewing = banner?.kind === "viewing";
  useEffect(() => {
    if (!showsViewing) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      const s = view.getState();
      const state = {
        viewing: s.historyViewing,
        sheet: s.sheet,
        popover: s.popover,
        toolSheet: s.tool,
        surfaceOpen: surfaces.top() !== null,
      };
      if (e.defaultPrevented || !escEndsViewing(e.key, state, e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      s.viewStep(null);
      document.querySelector<HTMLElement>('[data-testid="editor-steps"]')?.focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [showsViewing, view]);
  // The banner that stops being true leaves on the fade while the next one (if any) enters in the same place.
  const slotRef = useRef<HTMLDivElement>(null);
  const lastRect = useRef<{ kind: string; text: string; rect: DOMRect } | null>(null);
  const kind = banner?.kind ?? null;
  const text = banner?.text ?? "";
  // MO-HI-5: the same banner with new words ("2 turns ago" → "3 turns ago") morphs its width on glide while the words
  // crossfade (BannerText); another kind in its place morphs as before. The rect is measured as drawn, so a morph that
  // starts mid-morph starts from where it is.
  useLayoutEffect(() => {
    const active = slotRef.current?.querySelector<HTMLElement>('[data-testid="editor-banner"]');
    if (!kind || !active) {
      lastRect.current = null;
      return;
    }
    const prev = lastRect.current;
    const next = active.getBoundingClientRect();
    lastRect.current = { kind, text, rect: next };
    const move = bannerMove(
      prev && { kind: prev.kind, text: prev.text, width: prev.rect.width },
      { kind, text, width: next.width },
      active.dataset.state === "opening" && prev?.kind === kind,
    );
    if (prev && move !== "none") {
      void liquid.morph(
        active,
        { left: prev.rect.left, top: prev.rect.top, width: prev.rect.width, height: prev.rect.height },
        { spring: "glide", radius: 999 },
      );
    }
  }, [kind, text]);
  const shown = useLeaving(banner ? [banner] : [], (b) => b.kind);
  if (!shown.length) return null;
  return (
    <div ref={slotRef} className="ed-banner-slot">
      {shown.map(({ item: b, closing }) => (
        <Soft
          key={b.kind}
          closing={closing}
          {...(GLIDES_IN.has(b.kind) ? VIEWING_ENTER : {})}
          className={`v-banner v-banner--${b.tone}`}
          role={closing ? undefined : b.tone === "err" ? "alert" : "status"}
          data-testid={closing ? "editor-banner-leaving" : "editor-banner"}
          data-surface="banner"
          data-kind={b.kind}
        >
          {b.kind === "app" || b.kind === "disconnected" ? (
            <i className="ed-banner-mark" aria-hidden="true">
              !
            </i>
          ) : null}
          {b.kind === "viewing" ? (
            <BannerText text={b.text} testId={closing ? undefined : "history-viewing"} />
          ) : b.kind === "build" && depth === "draft" ? (
            BUILD_SIMPLE_TEXT
          ) : (
            b.text
          )}
          {b.kind === "build" && !closing && <BuildActions build={build} depth={depth} />}
          {b.action === "restart-app" && (
            <button
              type="button"
              className="p"
              disabled={restarting || closing}
              onClick={() => void commands.restartApp?.()}
              data-testid={closing ? undefined : "editor-banner-restart"}
            >
              {restarting ? "Restarting" : "Restart app"}
            </button>
          )}
          {b.kind === "disconnected" && commands.loadFeedback && !closing && (
            <button
              type="button"
              onClick={() => openFeedbackSheet(view, { doing: "inspa stopped answering (the editor lost its connection)." })}
              data-testid="editor-banner-report"
            >
              Send report
            </button>
          )}
          {b.kind === "viewing" && (
            <button
              type="button"
              onClick={() => view.getState().viewStep(null)}
              aria-keyshortcuts="Escape"
              {...tip("Back to now", "Esc")}
              data-testid={closing ? undefined : "history-back-to-now"}
            >
              Back to now
            </button>
          )}
          {/* V3-10 Anatomy › Viewing banner: "Back to now (Esc), Restore to here". History restores (one new turn). */}
          {b.kind === "viewing" && !closing && viewingObj?.restorable && (
            <button type="button" className="p" onClick={() => view.getState().restoreViewing()} data-testid="history-banner-restore">
              Restore to here
            </button>
          )}
        </Soft>
      ))}
      {kind === "build" && !build.ok && depth !== "draft" && <BuildDetail build={build} />}
    </div>
  );
}

/** Whether the build banner's detail is open (Show), shared by its button and the detail itself. */
const buildDetail = { open: false, listeners: new Set<() => void>() };
const setBuildDetail = (open: boolean) => {
  buildDetail.open = open;
  buildDetail.listeners.forEach((l) => l());
};
const subscribeBuildDetail = (l: () => void) => {
  buildDetail.listeners.add(l);
  return () => void buildDetail.listeners.delete(l);
};
const useBuildDetailOpen = () =>
  useSyncExternalStore(
    subscribeBuildDetail,
    () => buildDetail.open,
    () => buildDetail.open,
  );

/**
 * The build banner's buttons (E12 SF-6: "Build broken · TypeError in useInvoices.ts:18 · Show · Fix it"). Show opens
 * the whole error under the banner (a project-level error has no frame to open a file from); Fix it puts the error and
 * its file and line into the composer for the person to send (the crashed card's seam, AU-4). Simple: Fix it only.
 */
export function BuildActions({ build, depth }: { build: ReturnType<typeof useBuildFact>; depth: "draft" | "repo" }) {
  const open = useBuildDetailOpen();
  // Fix it puts text into the composer: with none mounted (a viewer) it would do nothing, so it isn't offered.
  const canFix = useComposerListening();
  // A new error (or the build fixed and broken again) starts closed.
  const message = build.ok ? "" : build.message;
  useEffect(() => () => setBuildDetail(false), [message]);
  return (
    <>
      {depth !== "draft" && (
        <button type="button" aria-expanded={open} aria-controls="ed-build-detail" onClick={() => setBuildDetail(!open)} data-testid="editor-build-show">
          {open ? "Hide" : "Show"}
        </button>
      )}
      {canFix && (
        <button
          type="button"
          className="p"
          onClick={() => {
            setBuildDetail(false);
            attachToComposer(fixBuildText(build, depth));
          }}
          data-testid="editor-build-fix"
        >
          Fix it
        </button>
      )}
    </>
  );
}

/** The whole build error under the banner, while Show is on: the message as the dev server said it, then file:line. */
function BuildDetail({ build }: { build: ReturnType<typeof useBuildFact> }) {
  const open = useBuildDetailOpen();
  if (!open || build.ok) return null;
  return (
    <div id="ed-build-detail" className="ed-build-detail" role="region" aria-label="Build error" data-testid="editor-build-detail">
      <pre>{build.message}</pre>
      {build.source && (
        <span className="ed-build-detail-where">
          {build.source.file}:{build.source.line}
        </span>
      )}
    </div>
  );
}

/**
 * The Viewing banner's words (V3-10 MO-HI-5): when the distance changes, the new words are keyed in and the old ones
 * stay over them, out of flow, fading out on the 120 ms fade (V3-01: "crossfades of text that changes in place") until
 * their animationend, while the new ones fade in. Out of flow, so the banner takes the new width in the same frame and
 * the slot's width morph carries it. The words are a `[data-counter]`, so they never stretch during the morph. The fade
 * is opacity only, so it stays under reduced motion (M8); the width morph is instant there (liquid). Words that appear
 * with the banner do not fade on their own: the banner's enter brings them.
 */
function BannerText({ text, testId }: { text: string; testId: string | undefined }) {
  const [state, setState] = useState<{ key: number; text: string; out: { key: number; text: string } | null }>(() => ({
    key: 0,
    text,
    out: null,
  }));
  if (state.text !== text) {
    // Derived during render: the new words and the old ones' exit land in the same commit (no frame of the old width).
    setState({ key: state.key + 1, text, out: { key: state.key, text: state.text } });
  }
  useEffect(() => {
    if (!state.out) return;
    // In case animationend never comes (the banner was hidden, the animation cancelled).
    const t = setTimeout(() => setState((s) => (s.out ? { ...s, out: null } : s)), 240);
    return () => clearTimeout(t);
  }, [state.out]);
  return (
    <span className="ed-banner-text" data-counter>
      {state.out && (
        <span
          key={`out-${state.out.key}`}
          className="ed-banner-text-out"
          aria-hidden="true"
          data-testid="history-viewing-out"
          onAnimationEnd={() => setState((s) => ({ ...s, out: null }))}
        >
          {state.out.text}
        </span>
      )}
      <span key={`in-${state.key}`} className={state.key > 0 ? "ed-banner-text-in" : undefined} data-testid={testId}>
        {state.text}
      </span>
    </span>
  );
}

/**
 * A surface that arrives on its own (V3-01 › soft: a toast, the banner): a span that enters on liquid's soft spring when
 * it mounts and, once its store drops it (the toast timer and the banner signal own its life), leaves on the 120 ms
 * fade while `closing` (useLeaving keeps it that long): inert, hidden from assistive tech, under a `-leaving` test id
 * so the one that is there stays the only `editor-toast` / `editor-banner` of its kind.
 */
function Soft({
  children,
  closing = false,
  spring = "soft",
  origin,
  y,
  ...props
}: {
  children: ReactNode;
  closing?: boolean;
  /** The enter's spring, origin and from offset (liquid.enter): soft from y 6 unless a surface's board says otherwise. */
  spring?: "soft" | "glide";
  origin?: string;
  y?: number;
  className: string;
  role?: string | undefined;
  style?: CSSProperties;
  inert?: boolean | undefined;
  onPointerDown?: (e: React.PointerEvent<HTMLSpanElement>) => void;
  onPointerMove?: (e: React.PointerEvent<HTMLSpanElement>) => void;
  onPointerUp?: (e: React.PointerEvent<HTMLSpanElement>) => void;
  onKeyDown?: (e: KeyboardEvent<HTMLSpanElement>) => void;
  "data-testid": string;
  "data-kind"?: string;
  "data-surface": "toast" | "banner";
}) {
  const ref = useRef<HTMLSpanElement>(null);
  useLiquid(ref, closing, { spring, ...(origin ? { origin } : {}), ...(y !== undefined ? { y } : {}) });
  return (
    <span ref={ref} {...props} inert={closing || props.inert || undefined} aria-hidden={closing || props.inert || undefined}>
      {children}
    </span>
  );
}

function Toasts() {
  const now = useSyncExternalStore(toasts.subscribe, toasts.list, toasts.list);
  const list = useLeaving(now, (t) => t.id);
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; startY: number; dy: number; el: HTMLSpanElement } | null>(null);
  useClearOfComposer(ref, list.length > 0);
  if (!list.length) return null;
  const activeIds = now.map((t) => t.id);
  return (
    <div
      ref={ref}
      className="v-toasts ed-toasts"
      role="status"
      aria-live="polite"
      data-testid="editor-toasts"
      onPointerEnter={() => toasts.pause()}
      onPointerLeave={() => toasts.resume()}
    >
      {list.map(({ item: t, closing }) => {
        const idx = activeIds.indexOf(t.id);
        const age = idx < 0 ? 0 : activeIds.length - 1 - idx;
        const scale = age === 0 ? 1 : age === 1 ? 0.96 : 0.92;
        const opacity = age === 0 ? undefined : age === 1 ? 0.7 : 0.45;
        const style: CSSProperties | undefined = !closing && age > 0 ? { transform: `translateY(${-28 * age}px) scale(${scale})`, opacity } : undefined;
        return (
          <span key={t.id} className="ed-toast-slot" style={style} inert={!closing && age > 0 ? true : undefined}>
            <Soft
              closing={closing}
              inert={!closing && age > 0}
              className="v-toast ed-toast"
              data-surface="toast"
              data-testid={closing ? "editor-toast-leaving" : "editor-toast"}
              onPointerDown={(e) => {
                if (closing || age > 0 || (e.target as HTMLElement).closest("button")) return;
                drag.current = { id: t.id, startY: e.clientY, dy: 0, el: e.currentTarget };
              }}
              onPointerMove={(e) => {
                const d = drag.current;
                if (!d || d.id !== t.id) return;
                d.dy = Math.max(0, e.clientY - d.startY);
                d.el.style.transform = d.dy > 0 ? `translateY(${d.dy}px)` : "";
              }}
              onPointerUp={() => {
                const d = drag.current;
                if (!d || d.id !== t.id) return;
                drag.current = null;
                d.el.style.transform = "";
                if (d.dy >= 40) toasts.dismiss(t.id);
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape" && !closing && age === 0) {
                  e.preventDefault();
                  e.stopPropagation();
                  toasts.dismiss(t.id);
                }
              }}
            >
              {t.text}
              {t.undo ? (
                <button type="button" onClick={() => toasts.undo(t.id)}>
                  Undo
                </button>
              ) : null}
              {t.action ? (
                <button type="button" onClick={() => toasts.act(t.id)} data-testid={closing ? undefined : "editor-toast-action"}>
                  {t.action.label}
                </button>
              ) : null}
            </Soft>
          </span>
        );
      })}
    </div>
  );
}

function useClearOfComposer(ref: { current: HTMLDivElement | null }, shown: boolean) {
  useLayoutEffect(() => {
    const stack = ref.current;
    if (!shown || !stack) return;
    const host = (stack.offsetParent as HTMLElement | null) ?? stack.parentElement;
    if (!host) return;
    const boxOf = (selector: string) => {
      const r = host.querySelector<HTMLElement>(selector)?.getBoundingClientRect();
      return r && r.width > 0 && r.height > 0 ? { left: r.left, right: r.right, top: r.top } : null;
    };
    const place = () => {
      const hr = host.getBoundingClientRect();
      const s = stack.getBoundingClientRect();
      const p = toastsPlace({
        host: { width: hr.width, height: hr.height, bottom: hr.bottom, left: hr.left },
        stackSize: { width: s.width || 240, height: s.height || 40 },
        composer: boxOf('[data-testid="composer"]'),
        card: boxOf('[data-testid="composer-sugg"]'),
        runStack: boxOf('[data-testid="runs-stack"]:not([data-empty])'),
      });
      stack.style.setProperty("--ed-toasts-x", `${p.centerX}px`);
      stack.style.setProperty("--ed-toasts-y", `${-p.bottom}px`);
    };
    place();
    const watch = typeof ResizeObserver === "function" ? new ResizeObserver(place) : null;
    watch?.observe(stack);
    for (const id of ["composer", "composer-wrap", "runs-stack"]) {
      const el = host.querySelector(`[data-testid="${id}"]`);
      if (el) watch?.observe(el);
    }
    const mo = typeof MutationObserver === "function" ? new MutationObserver(place) : null;
    mo?.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-empty", "data-open", "data-state"] });
    window.addEventListener("resize", place);
    return () => {
      watch?.disconnect();
      mo?.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [ref, shown]);
}

const MENU_LABEL: Record<string, string> = {
  canvas: "Canvas menu",
  "rail-row": "Screen menu",
  "layers-row": "Layer menu",
  "flows-row": "Flow menu",
  "decision-row": "Decision menu",
  "library-card": "Component menu",
  note: "Note menu",
};
const MENU_W = 248;
const MENU_ROW = 28;

function ContextMenu() {
  const open = useOpen<OpenMenu>("menu");
  const last = useRef<OpenMenu | null>(null);
  const swapped = open !== null && last.current !== null && last.current !== open;
  useEffect(() => {
    last.current = open;
  }, [open]);
  if (!open) return null;
  return <MenuBody key={`${open.target}:${open.x}:${open.y}`} open={open} animate={!swapped} />;
}

function MenuBody({ open }: { open: OpenMenu; animate: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLSpanElement>(null);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(-1);
  const [sub, setSub] = useState<{ index: number; items: MenuItem[] } | null>(null);
  const all = menuItems(open.target, open.context);
  const shown = filterItems(all, query);
  const rows = withSeparators(shown, all);

  useLiquid(ref, false, {
    spring: "glide",
    origin: `${open.x + MENU_W > window.innerWidth - 8 ? "right" : "left"} ${open.y + all.length * MENU_ROW + 48 > window.innerHeight - 8 ? "bottom" : "top"}`,
  });
  useGlidePill(ref, pill, '[role="menuitem"]');

  // Inside the window: flip left or up from the pointer when it would run off.
  const h = all.length * MENU_ROW + 48;
  const left = open.x + MENU_W > window.innerWidth - 8 ? Math.max(8, open.x - MENU_W) : open.x;
  const top = open.y + h > window.innerHeight - 8 ? Math.max(8, open.y - h) : open.y;
  const origin = `${left < open.x ? "right" : "left"} ${top < open.y ? "bottom" : "top"}`;
  // A flipped menu is anchored by its far edge at the pointer, so its real size (not the estimate) decides where it sits.
  const place: React.CSSProperties = top < open.y && open.y - h >= 8 ? { bottom: window.innerHeight - open.y, left } : { top, left };

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
  }, []);

  // A press anywhere else closes it, with no refocus (the press put focus where it wanted).
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (ref.current?.contains(e.target as Node)) return;
      surfaces.close("menu");
    };
    const onScroll = () => surfaces.close("menu");
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("blur", onScroll);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("blur", onScroll);
    };
  }, []);

  const run = (item: MenuItem | undefined) => {
    if (!item) return;
    const kids = submenuItems(item);
    if (kids.length > 0 && !item.run) {
      setSub({ index: shown.indexOf(item), items: kids });
      return;
    }
    surfaces.close("menu", true);
    item.run?.();
  };

  const hoverTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(hoverTimer.current), []);

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      // Esc closes only the top surface: it stops here, so an island popover under it stays open.
      e.preventDefault();
      e.stopPropagation();
      if (sub) {
        setSub(null);
        return;
      }
      if (query) {
        setQuery("");
        setAt(-1);
      } else surfaces.closeTop();
      return;
    }
    if (e.key === "ArrowLeft" && sub) {
      e.preventDefault();
      e.stopPropagation();
      setSub(null);
      return;
    }
    if (e.key === "ArrowRight" && at >= 0) {
      const cur = shown[at];
      const kids = cur ? submenuItems(cur) : [];
      if (kids.length) {
        e.preventDefault();
        e.stopPropagation();
        setSub({ index: at, items: kids });
      }
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      setSub(null);
      setAt((i) => stepIndex(i, shown.length, e.key === "ArrowDown" ? 1 : -1));
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      run(shown[at < 0 ? 0 : at]);
      return;
    }
    if (e.key === "Backspace") {
      e.preventDefault();
      e.stopPropagation();
      setQuery((q) => q.slice(0, -1));
      setAt(-1);
      return;
    }
    if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      // Type to filter; the canvas's own keys never see these.
      e.preventDefault();
      e.stopPropagation();
      setQuery((q) => q + e.key);
      setAt(0);
    }
  };

  return (
    <div
      ref={ref}
      className="v-menu ed-ctx"
      role="menu"
      aria-label={MENU_LABEL[open.target] ?? "Menu"}
      tabIndex={-1}
      data-testid="editor-context-menu"
      data-surface="menu"
      data-target={open.target}
      style={{ ...place, transformOrigin: origin }}
      onKeyDown={onKey}
      onContextMenu={(e) => e.preventDefault()}
    >
      <span ref={pill} className="ed-list-hl" data-glide="menu-hover" aria-hidden="true" />
      {query ? (
        <span className="v-li v-li--dim ed-ctx-q" data-testid="editor-context-filter">
          {query}
        </span>
      ) : null}
      {rows.length ? (
        rows.map(({ item, sep }, n) => {
          const kids = submenuItems(item);
          return (
            <span key={item.id} style={{ display: "contents" }}>
              {sep ? <span className="v-sep" role="separator" /> : null}
              <button
                type="button"
                role="menuitem"
                aria-haspopup={kids.length ? "menu" : undefined}
                aria-expanded={kids.length ? sub?.index === n : undefined}
                className="v-li"
                tabIndex={-1}
                data-testid={`editor-ctx-${item.id}`}
                {...(n === at ? { "data-highlighted": "" } : {})}
                onPointerEnter={() => {
                  setAt(n);
                  window.clearTimeout(hoverTimer.current);
                  if (kids.length) {
                    hoverTimer.current = window.setTimeout(() => setSub({ index: n, items: kids }), 120);
                  } else if (sub) {
                    setSub(null);
                  }
                }}
                onClick={() => run(item)}
              >
                {item.label}
                {item.keys ? <span className="k2">{item.keys}</span> : kids.length ? <span className="k2">›</span> : null}
              </button>
            </span>
          );
        })
      ) : (
        <span className="v-none">Nothing matches</span>
      )}
      {sub && (
        <div className="v-menu ed-ctx-sub" role="menu" data-surface="menu" data-state="open" data-motion="snap" style={{ top: sub.index * MENU_ROW }}>
          {sub.items.map((child) => (
            <button key={child.id} type="button" role="menuitem" className="v-li" data-testid={`editor-ctx-${child.id}`} onClick={() => run(child)}>
              {child.label}
              {child.keys ? <span className="k2">{child.keys}</span> : null}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
