/**
 * Forced states (#265) and forced themes (#289) inside the overlay (./client.ts): the copy of the
 * app's pseudo-class rules on `data-inspa-force`, and the theme forcer. Logic: ./states.ts, ./theme.ts.
 */
import { OVERLAY_ATTRIBUTE } from "./constants.js";
import type { MessageHandlers } from "./features.js";
import { FORCED_STATES, FORCE_ATTRIBUTE, type ForcedState, type OverlayToUiMessage, PROTOCOL_VERSION, THEME_ATTRIBUTES, type ThemesMessage } from "./protocol.js";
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

export type ForceTheme = ReturnType<typeof createForceTheme>;

export function createForceTheme(host: ForceThemeHost) {
  const { win, doc, layer, settleMs, post } = host;
  // ── Forced states (#265) ──
  let forced: ForcedState | null = null;
  let forceSheet: ForcedSheet | null = null;
  let forceStyle: HTMLStyleElement | null = null;
  let forcedEls: Element[] = [];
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

  /** Put the force attribute on the selected elements (only), for the current state. */
  function applyForce() {
    const want = forced && host.selected() ? [...host.extras(), host.selected()!].filter((e) => canForce(e, forced!)) : [];
    for (const el of forcedEls) if (!want.includes(el)) el.removeAttribute(FORCE_ATTRIBUTE);
    for (const el of want) el.setAttribute(FORCE_ATTRIBUTE, forced!);
    forcedEls = want;
  }

  function setForced(state: ForcedState | null) {
    forced = state;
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
      const sel = host.selected();
      if (sel) host.postComputed(sel);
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
  const rootWatch = typeof MutationObserver === "function" ? new MutationObserver(() => postThemes()) : null;
  let watched: Element[] = [];
  function watchRoots() {
    const roots = [doc.documentElement, doc.body].filter((el): el is HTMLElement => !!el);
    if (!rootWatch || (roots.length === watched.length && roots.every((el, i) => el === watched[i]))) return;
    rootWatch.disconnect();
    for (const el of roots) rootWatch.observe(el, { attributes: true, attributeFilter: ["class", ...THEME_ATTRIBUTES] });
    watched = roots;
  }

  /** Look at the app's stylesheets again (with the media rules as the app wrote them). */
  function detectTheme() {
    themer.restoreMedia();
    themeInfo = detectThemes(appSheets(), themeRoots());
  }

  /** Tell the hello origin about the theme mechanisms and the forced theme's property values, when they changed. */
  function postThemes() {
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
    themeTimer = setTimeout(() => {
      themeTimer = undefined;
      detectTheme();
      if (themer.theme !== null) {
        themer.refresh(themeInfo.mechanisms, themeRoots(), appSheets());
        afterTheme();
      } else postThemes();
    }, settleMs);
  }

  /** Computed style again for every selected element (its values change in another state or theme). */
  function postSelection() {
    const sel = host.selected();
    if (!sel) return;
    for (const el of host.extras()) host.postComputed(el);
    host.postComputed(sel);
  }

  const onMessage: MessageHandlers = {
    "inspa:force-state": (data) => {
      const st = data.state;
      if (st === null || (FORCED_STATES as readonly unknown[]).includes(st)) setForced(st);
    },
    "inspa:force-theme": (data) => {
      const t = data.theme;
      if (t === null || (typeof t === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(t))) setTheme(t);
    },
  };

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
      rootWatch?.disconnect();
      watched = [];
      themer.clear();
      forced = null;
      applyForce();
    },
  };
}
