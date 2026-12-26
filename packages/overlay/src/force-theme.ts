/**
 * Forced states (#265) and forced themes (#289) inside the overlay (./client.ts): the copy of the
 * app's pseudo-class rules on `data-inspa-force`, and the theme forcer. Logic: ./states.ts, ./theme.ts.
 */
import { OVERLAY_ATTRIBUTE } from "./constants.js";
import type { MessageHandlers } from "./features.js";
import { documentRootState } from "./hydration.js";
import {
  FORCED_STATES,
  FORCE_ATTRIBUTE,
  type ForcedState,
  type OverlayToUiMessage,
  PROTOCOL_VERSION,
  THEME_ATTRIBUTES,
  type ThemesMessage,
} from "./protocol.js";
import { type ForceTarget, findForInspect } from "./selection-key.js";
import { type AriaIndex, type ForcedSheet, type SheetLike, ariaIndex, canForce, forcedCss } from "./states.js";
import { type ThemeDetection, ThemeForcer, currentTheme, detectThemes, readProperties } from "./theme.js";

/** What the force/theme feature needs from the overlay. */
export interface ForceThemeHost {
  win: Window;
  doc: Document;
  layer: HTMLElement;
  settleMs: number;
  post(msg: OverlayToUiMessage, targetOrigin?: string): void;
  parentOrigin(): string | null;
  /** The primary selection. */
  selected(): Element | null;
  /** The other selected elements, oldest first. */
  extras(): Element[];
  postComputed(el: Element): void;
  /** Re-place the overlay boxes. */
  schedule(): void;
}

/**
 * The editor names a frame's window after the theme it shows it in. The name outlives a reload of the page, so a page
 * that loads again comes up in that theme at once rather than in its own until the editor has told it.
 */
const WINDOW_NAME = /^inspa-theme:([A-Za-z0-9_-]{1,64})$/;
/** Longest wait for React to take over the page before a theme is put on it. */
const HYDRATION_WAIT_MS = 10_000;
/** How often in a second an app may write its own theme over the forced one before it is left alone. */
const MAX_REFORCED = 20;

export type ForceTheme = ReturnType<typeof createForceTheme>;

export function createForceTheme(host: ForceThemeHost) {
  const { win, doc, layer, settleMs, post } = host;
  // ── Forced states (#265) ──
  let forced: ForcedState | null = null;
  let forceSheet: ForcedSheet | null = null;
  let forceStyle: HTMLStyleElement | null = null;
  let forcedEls: Element[] = [];
  /** The element the UI named with the state (#1685): editor 2 keeps the selection itself, so the overlay has none. */
  let forceTarget: ForceTarget | null = null;
  let forceTimer: ReturnType<typeof setTimeout> | undefined;
  /** The app's ARIA/form state rules (#368), to offer those states; dropped when the app's styles change. */
  let ariaRules: AriaIndex | null = null;

  function appRoot(): string | undefined {
    const meta = (win as unknown as { __INSPA__?: { root?: unknown } }).__INSPA__;
    return typeof meta?.root === "string" ? meta.root : undefined;
  }

  /** The app's stylesheets, from their owning elements (not `document.styleSheets`), so each sheet's file is known; never our own <style>s. */
  function appSheets(): SheetLike[] {
    return [...doc.querySelectorAll('style, link[rel~="stylesheet"]')]
      .filter((n) => !n.closest(`[${OVERLAY_ATTRIBUTE}]`))
      .map((n) => {
        try {
          return { cssRules: (n as HTMLStyleElement).sheet?.cssRules as SheetLike["cssRules"], ownerNode: n };
        } catch {
          return { cssRules: undefined, ownerNode: n }; // a cross-origin stylesheet
        }
      })
      .filter((x) => !!x.cssRules);
  }

  /** (Re)build the forced copy of the app's pseudo-class rules for the current state. */
  function buildForceSheet() {
    if (!forced) {
      forceSheet = null;
      forceStyle?.remove();
      forceStyle = null;
      return;
    }
    forceSheet = forcedCss(appSheets(), forced, appRoot());
    if (!forceStyle) {
      forceStyle = doc.createElement("style");
      forceStyle.setAttribute(OVERLAY_ATTRIBUTE, "force");
      // Before the preview <style>, so an inspector preview still wins over the forced state.
      layer.insertBefore(forceStyle, layer.firstChild);
    }
    forceStyle.textContent = forceSheet.css;
  }

  /**
   * The elements to force: the element the UI named (found again each time, so one hot reload re-rendered is
   * followed), else the overlay's own selection, the primary last.
   */
  function targets(): Element[] {
    if (forceTarget) {
      const el = findForInspect(doc, forceTarget);
      return el ? [el] : [];
    }
    const sel = host.selected();
    return sel ? [...host.extras(), sel] : [];
  }

  /** Put the force attribute on the selected elements (only), for the current state. */
  function applyForce() {
    const want = forced ? targets().filter((e) => canForce(e, forced!)) : [];
    for (const el of forcedEls) if (!want.includes(el)) el.removeAttribute(FORCE_ATTRIBUTE);
    for (const el of want) el.setAttribute(FORCE_ATTRIBUTE, forced!);
    forcedEls = want;
  }

  function setForced(state: ForcedState | null, target: ForceTarget | null = null) {
    forced = state;
    forceTarget = state ? target : null;
    buildForceSheet();
    applyForce();
    postSelection();
    host.schedule(); // the box may change size in that state
  }

  /** The app's styles changed (CSS hot reload): rebuild the forced copy, debounced. */
  function scheduleForce() {
    if (!forced) return;
    if (forceTimer !== undefined) clearTimeout(forceTimer);
    forceTimer = setTimeout(() => {
      forceTimer = undefined;
      if (!forced) return;
      buildForceSheet();
      applyForce();
      postSelection();
    }, settleMs);
  }

  // ── Themes (#289) ──
  const themer = new ThemeForcer();
  let themeInfo: ThemeDetection = { mechanisms: [], themes: [], properties: [] };
  let themesSent = "";
  let themeTimer: ReturnType<typeof setTimeout> | undefined;
  const themeRoots = () => ({ html: doc.documentElement, body: doc.body });
  const prefersDark = () => !!win.matchMedia?.("(prefers-color-scheme: dark)").matches;
  // The app switching its own theme (a toggle that sets a class on <html>): tell the UI which one shows now.
  const rootWatch = typeof MutationObserver === "function" ? new MutationObserver(rootsChanged) : null;
  const osScheme = win.matchMedia?.("(prefers-color-scheme: dark)");
  const osChanged = () => themer.theme === null && postThemes();
  osScheme?.addEventListener?.("change", osChanged);
  let watched: Element[] = [];
  function watchRoots() {
    const roots = [doc.documentElement, doc.body].filter((el): el is HTMLElement => !!el);
    if (!rootWatch || (roots.length === watched.length && roots.every((el, i) => el === watched[i]))) return;
    rootWatch.disconnect();
    for (const el of roots) rootWatch.observe(el, { attributes: true, attributeFilter: ["class", ...THEME_ATTRIBUTES] });
    watched = roots;
  }

  /** On the canvas: where it is not, the page is having its picture taken, and what drives it counts as a person's press. */
  const framed = () => win.parent !== win;
  let reforced: number[] = [];
  /**
   * The app wrote its theme while another one is forced. On its own (a theme library as it starts, or after a hot
   * reload) the forced one goes back; after a press in the page the person used the app's own switch, and it stays.
   */
  function rootsChanged() {
    if (themer.theme === null) return postThemes();
    if (themer.holds(themeInfo.mechanisms, themeRoots())) return;
    if (framed() && win.navigator.userActivation?.isActive) {
      themer.yield();
      return postThemes(true);
    }
    const now = Date.now();
    reforced = [...reforced.filter((t) => now - t < 1000), now];
    if (reforced.length > MAX_REFORCED) return;
    const theme = themer.theme;
    themer.yield();
    themer.apply(theme, themeInfo.mechanisms, themeRoots(), appSheets());
  }

  /** Look at the app's stylesheets again (with the media rules as the app wrote them). */
  function detectTheme() {
    themer.restoreMedia();
    themeInfo = detectThemes(appSheets(), themeRoots());
  }

  /** Tell the hello origin about the theme mechanisms and the forced theme's property values, when they changed. */
  function postThemes(picked = false) {
    const parentOrigin = host.parentOrigin();
    if (!parentOrigin) return;
    const msg: ThemesMessage = {
      type: "inspa:themes",
      version: PROTOCOL_VERSION,
      mechanisms: themeInfo.mechanisms,
      themes: themeInfo.themes,
      forced: themer.theme,
      current: themer.theme ?? currentTheme(themeInfo.mechanisms, themeRoots(), prefersDark),
      // Only a forced theme's values are read (the UI only uses them then): System mode touches nothing.
      ...(picked ? { picked: true } : {}),
      properties: themer.theme === null ? {} : readProperties([doc.body, doc.documentElement], win, themeInfo.properties),
    };
    const json = JSON.stringify(msg);
    if (json === themesSent) return;
    themesSent = json;
    post(msg, parentOrigin);
  }

  /** Force `theme` (kept even before the app's styles have loaded: it applies once they do), or null for the system theme. */
  function setTheme(theme: string | null) {
    detectTheme();
    themer.apply(theme, themeInfo.mechanisms, themeRoots(), appSheets());
    afterTheme();
  }

  function afterTheme() {
    if (forced) {
      buildForceSheet();
      applyForce();
    }
    postSelection();
    postThemes();
    host.schedule(); // boxes may change size in another theme
  }

  /**
   * The app's styles changed (hot reload, a stylesheet loaded): detect again and keep the forced theme.
   * In System mode this only runs until the theme mechanisms have been found (the app's first styles
   * loading): after that a hot reload leaves theme preview alone until a theme is chosen, so it never
   * walks or touches the app's stylesheets while Vite swaps modules (#289 QA).
   */
  function scheduleTheme() {
    if (themer.theme === null && themeInfo.mechanisms.length > 0) return;
    if (themeTimer !== undefined) clearTimeout(themeTimer);
    // A page still loading in a forced theme takes it as its styles come in: waiting would show it in its own first.
    const wait = themer.theme !== null && doc.readyState !== "complete" ? 0 : settleMs;
    themeTimer = setTimeout(() => {
      themeTimer = undefined;
      detectTheme();
      if (themer.theme !== null) {
        themer.refresh(themeInfo.mechanisms, themeRoots(), appSheets());
        afterTheme();
      } else postThemes();
    }, wait);
  }

  /** Computed style again for every selected element (its values change in another state or theme). */
  function postSelection() {
    const sel = host.selected();
    if (!sel) {
      // A target the UI named (#1685): its values in the forced state.
      for (const el of forcedEls) host.postComputed(el);
      return;
    }
    for (const el of host.extras()) host.postComputed(el);
    host.postComputed(sel);
  }

  const onMessage: MessageHandlers = {
    "inspa:force-state": (data) => {
      const st = data.state;
      if (st !== null && !(FORCED_STATES as readonly unknown[]).includes(st)) return;
      const src = typeof data.src === "string" && data.src ? data.src : null;
      const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
      const target: ForceTarget | null = src
        ? {
            src,
            ...(str(data.usage) ? { usage: str(data.usage) } : {}),
            ...(str(data.component) ? { component: str(data.component) } : {}),
            ...(str(data.tag) ? { tag: str(data.tag) } : {}),
          }
        : null;
      setForced(st, target);
    },
    "inspa:force-theme": (data) => {
      const t = data.theme;
      if (t === null || (typeof t === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(t))) askTheme(t);
    },
  };

  /**
   * A page React is still hydrating is left alone: a class or attribute on <html> it did not render is an error to it.
   * `asked` is the theme that waits; undefined: none does.
   */
  let asked: string | null | undefined;
  let hydrationTimer: ReturnType<typeof setTimeout> | undefined;
  const loading = () => {
    const root = documentRootState(doc);
    return root === "hydrating" || (root === "none" && doc.readyState !== "complete");
  };
  function askTheme(theme: string | null) {
    asked = theme;
    if (framed() && (!win.name || WINDOW_NAME.test(win.name))) win.name = theme === null ? "" : `inspa-theme:${theme}`;
    if (hydrationTimer !== undefined) return;
    const from = Date.now();
    const tick = () => {
      hydrationTimer = undefined;
      if (loading() && Date.now() - from < HYDRATION_WAIT_MS) {
        hydrationTimer = setTimeout(tick, 16);
        return;
      }
      const next = asked;
      asked = undefined;
      watchRoots();
      if (next !== undefined) setTheme(next);
    };
    tick();
  }

  const named = WINDOW_NAME.exec(win.name)?.[1];
  if (named) askTheme(named);
  // For a picture of the page (cli canvas-shot-api.ts): the theme it shows.
  const meta = ((win as unknown as { __INSPA__?: object }).__INSPA__ ??= {});
  Object.defineProperty(meta, "theme", {
    configurable: true,
    get: () => {
      if (themer.theme !== null) return themer.theme;
      detectTheme();
      return currentTheme(themeInfo.mechanisms, themeRoots(), prefersDark);
    },
  });

  return {
    onMessage,
    get forced() {
      return forced;
    },
    get forceSheet() {
      return forceSheet;
    },
    get forcedEls() {
      return forcedEls;
    },
    get theme() {
      return themer.theme;
    },
    /** The app's ARIA/form state rules (#368), indexed on first use. */
    ariaRules(): AriaIndex {
      return (ariaRules ??= ariaIndex(appSheets()));
    },
    appRoot,
    appSheets,
    applyForce,
    setForced,
    scheduleForce,
    setTheme,
    scheduleTheme,
    /** The app's styles changed: re-index its ARIA/form rules and re-detect the theme. */
    stylesChanged() {
      ariaRules = null;
      scheduleTheme();
    },
    /** A new `inspa:hello`: send the themes again. */
    hello() {
      themesSent = "";
      watchRoots();
      detectTheme();
      if (themer.theme !== null) themer.refresh(themeInfo.mechanisms, themeRoots(), appSheets());
      postThemes();
    },
    destroy() {
      if (forceTimer !== undefined) clearTimeout(forceTimer);
      if (themeTimer !== undefined) clearTimeout(themeTimer);
      if (hydrationTimer !== undefined) clearTimeout(hydrationTimer);
      rootWatch?.disconnect();
      osScheme?.removeEventListener?.("change", osChanged);
      watched = [];
      themer.clear();
      forced = null;
      applyForce();
    },
  };
}
