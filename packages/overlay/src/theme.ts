/**
 * Theme preview (#289): find how the app switches between light and dark (and
 * other themes), and force one in the canvas without touching app source.
 *
 * Two kinds of mechanism are found in the page's stylesheets:
 *  - `prefers-color-scheme` media rules. Forcing a scheme rewrites those rules'
 *    media text in place (CSSOM only, never the file): `(prefers-color-scheme:
 *    dark)` becomes always-true or always-false. In place, not copied like the
 *    states preview does, because forcing light has to switch the dark rules
 *    *off*, which a later copy can't do. The walk is the states preview's
 *    (`eachRule` in ./states.ts).
 *  - a theme attribute or class on `<html>`/`<body>`: `[data-theme="dark"]`,
 *    `[data-color-mode=…]`, `[data-bs-theme=…]`, `.dark` / `.light`, with every
 *    value the stylesheets (or the live document) use. Forcing sets it.
 *
 * Pure apart from the elements and `CSSRule`s it's given. client.ts wires it up.
 */
import { THEME_ATTRIBUTES, type ThemeMechanism, type ThemeTarget } from "./protocol.js";
import { eachRule, rulesOf, splitSelectors, type RuleLike, type SheetLike } from "./states.js";

/** `(prefers-color-scheme: dark)` (any spacing / case), capturing the scheme. */
const SCHEME_FEATURE = /\(\s*prefers-color-scheme\s*:\s*(light|dark)\s*\)/gi;
/** Media features that always / never match, standing in for the forced scheme. */
const ALWAYS = "(min-width: 0px)";
const NEVER = "(max-width: -1px)";

/** `(prefers-color-scheme: dark)` with `scheme` forced: always-true when it matches, never otherwise. */
export function forceSchemeMedia(mediaText: string, scheme: "light" | "dark"): string {
  return mediaText.replace(SCHEME_FEATURE, (_m, s: string) => (s.toLowerCase() === scheme ? ALWAYS : NEVER));
}

/** True when the media text tests `prefers-color-scheme`. */
export function usesColorScheme(mediaText: string): boolean {
  SCHEME_FEATURE.lastIndex = 0;
  const hit = SCHEME_FEATURE.test(mediaText);
  SCHEME_FEATURE.lastIndex = 0;
  return hit;
}

/** The first compound selector of a selector (`:root[data-theme="dark"] .card` → `:root[data-theme="dark"]`). */
export function firstCompound(selector: string): string {
  let depth = 0;
  let quote: string | null = null;
  let out = "";
  for (const ch of selector.trim()) {
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
    else if (depth === 0 && (/\s/.test(ch) || ch === ">" || ch === "+" || ch === "~")) break;
    out += ch;
  }
  return out;
}

const ATTR_SELECTOR = new RegExp(`\\[\\s*(${THEME_ATTRIBUTES.join("|")})\\s*(?:[~|^$*]?=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s\\]]+)))?\\s*(?:[is]\\s*)?\\]`, "gi");
const CLASS_SELECTOR = /\.(dark|light)(?![\w-])/g;
const CUSTOM_PROPERTY = /(?:^|[;{\s])(--[A-Za-z0-9_-]+)\s*:/g;

/** An element as theme detection / forcing needs it (`<html>` or `<body>`). */
export interface ThemeElement {
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  classList: { contains(c: string): boolean; add(c: string): void; remove(c: string): void };
  /** next-themes and others also write `color-scheme` here, beside the class or attribute. */
  style?: { colorScheme: string };
}

export interface ThemeRoots {
  html?: ThemeElement | null;
  body?: ThemeElement | null;
}

/** What the page's stylesheets say about theming. */
export interface ThemeDetection {
  mechanisms: ThemeMechanism[];
  /** The themes to offer: `light`, `dark` (when any mechanism has it), then any other value seen. */
  themes: string[];
  /** Every custom property the stylesheets declare (`--color-surface`), to read in the forced theme. */
  properties: string[];
}

/** Find the theme mechanisms in `sheets` (and on the live `<html>`/`<body>`). */
export function detectThemes(sheets: ArrayLike<SheetLike>, roots: ThemeRoots = {}): ThemeDetection {
  const found = new Map<string, ThemeMechanism>();
  const add = (m: ThemeMechanism, value: string | undefined) => {
    const k = m.kind === "attribute" ? `attribute|${m.name}|${m.target}` : `${m.kind}|${m.kind === "class" ? m.target : ""}`;
    const cur = found.get(k) ?? m;
    found.set(k, cur);
    const v = value?.trim();
    if (v && !cur.values.includes(v)) cur.values.push(v);
  };
  const props = new Set<string>();
  for (const sheet of Array.from(sheets)) {
    eachRule(rulesOf(sheet), (r) => {
      const media = r.media?.mediaText;
      if (r.cssRules && !r.styleSheet && typeof media === "string" && usesColorScheme(media)) {
        for (const m of media.matchAll(SCHEME_FEATURE)) add({ kind: "media", values: [] }, m[1]!.toLowerCase());
      }
      if (typeof r.selectorText !== "string") return;
      for (const m of (r.style?.cssText ?? "").matchAll(CUSTOM_PROPERTY)) props.add(m[1]!);
      for (const part of splitSelectors(r.selectorText)) {
        const first = firstCompound(part);
        const target: ThemeTarget = /^body(?![\w-])/i.test(first) ? "body" : "html";
        for (const m of first.matchAll(ATTR_SELECTOR)) {
          add({ kind: "attribute", name: m[1]!.toLowerCase(), target, values: [] }, m[2] ?? m[3] ?? m[4]);
        }
        for (const m of first.matchAll(CLASS_SELECTOR)) add({ kind: "class", target, values: [] }, m[1]);
      }
    });
  }
  // The live document: an attribute the app already sets (maybe one no selector names a value of).
  for (const target of ["html", "body"] as const) {
    const el = roots[target];
    if (!el) continue;
    for (const name of THEME_ATTRIBUTES) {
      const v = el.getAttribute(name);
      if (v) add({ kind: "attribute", name, target, values: [] }, v);
    }
  }
  const mechanisms = [...found.values()].filter((m) => m.values.length);
  const seen = mechanisms.flatMap((m) => m.values);
  const themes = mechanisms.length ? ["light", ...(seen.includes("dark") ? ["dark"] : []), ...seen.filter((v) => v !== "light" && v !== "dark")] : [];
  return { mechanisms, themes: [...new Set(themes)], properties: [...props] };
}

/**
 * The theme the page shows right now, by the app's own doing (nothing forced): a theme attribute or class it set on
 * `<html>`/`<body>` first, else the scheme its `prefers-color-scheme` rules see, else `light` (no marker set is the
 * default theme). Null when the app has no theme mechanism. An app that keeps its theme itself (a toggle saved in
 * localStorage) shows it here, which the viewer's colour scheme alone can't tell (the canvas's screenshots use it).
 */
export function currentTheme(mechanisms: readonly ThemeMechanism[], roots: ThemeRoots, prefersDark: () => boolean): string | null {
  if (!mechanisms.length) return null;
  for (const m of mechanisms) {
    if (m.kind === "media") continue;
    const el = roots[m.target];
    if (!el) continue;
    if (m.kind === "attribute") {
      const v = el.getAttribute(m.name)?.trim();
      if (v && m.values.includes(v)) return v;
    } else {
      for (const cls of m.values) if (el.classList.contains(cls)) return cls;
    }
  }
  if (mechanisms.some((m) => m.kind === "media")) {
    try {
      return prefersDark() ? "dark" : "light";
    } catch {
      return "light";
    }
  }
  return "light";
}

/**
 * Forces a theme on a page and puts everything back on `clear()`. Remembers
 * the original attributes/classes and media texts it changed.
 */
export class ThemeForcer {
  private attrs = new Map<string, { el: ThemeElement; name: string; value: string | null }>();
  private classes = new Map<string, { el: ThemeElement; cls: string; had: boolean }>();
  private schemes = new Map<ThemeElement, string>();
  private media: Array<{ media: { mediaText: string }; text: string }> = [];
  theme: string | null = null;

  /** Force `theme` (or clear with null) on `roots`, rewriting the `prefers-color-scheme` rules of `sheets`. */
  apply(theme: string | null, mechanisms: readonly ThemeMechanism[], roots: ThemeRoots, sheets: ArrayLike<SheetLike>): void {
    this.theme = theme;
    this.restoreMedia();
    if (theme === null) {
      this.restoreRoots();
      return;
    }
    if (theme === "light" || theme === "dark") {
      for (const el of [roots.html, roots.body]) {
        if (!el?.style?.colorScheme) continue;
        if (!this.schemes.has(el)) this.schemes.set(el, el.style.colorScheme);
        el.style.colorScheme = theme;
      }
    }
    for (const m of mechanisms) {
      const el = roots[m.kind === "media" ? "html" : m.target];
      if (!el) continue;
      if (m.kind === "attribute") {
        const k = `${m.target}|${m.name}`;
        if (!this.attrs.has(k)) this.attrs.set(k, { el, name: m.name, value: el.getAttribute(m.name) });
        const orig = this.attrs.get(k)!.value;
        if (m.values.includes(theme)) el.setAttribute(m.name, theme);
        else if (theme === "light") el.removeAttribute(m.name);
        else if (orig === null) el.removeAttribute(m.name);
        else el.setAttribute(m.name, orig);
      } else if (m.kind === "class") {
        for (const cls of m.values) {
          const k = `${m.target}|${cls}`;
          if (!this.classes.has(k)) this.classes.set(k, { el, cls, had: el.classList.contains(cls) });
          if (cls === theme) el.classList.add(cls);
          else el.classList.remove(cls);
        }
      }
    }
    if (theme === "light" || theme === "dark") this.rewriteMedia(theme, sheets);
  }

  /** The app's styles changed (hot reload): rewrite the new sheets' media rules too. */
  refresh(mechanisms: readonly ThemeMechanism[], roots: ThemeRoots, sheets: ArrayLike<SheetLike>): void {
    if (this.theme !== null) this.apply(this.theme, mechanisms, roots, sheets);
  }

  /** Whether the page still shows the forced theme: false once the app wrote its own over it. */
  holds(mechanisms: readonly ThemeMechanism[], roots: ThemeRoots): boolean {
    const theme = this.theme;
    if (theme === null) return true;
    return mechanisms.every((m) => {
      const el = m.kind === "media" ? null : roots[m.target];
      if (!el || m.kind === "media") return true;
      if (m.kind === "class") return m.values.every((cls) => el.classList.contains(cls) === (cls === theme));
      const v = el.getAttribute(m.name);
      return m.values.includes(theme) ? v === theme : theme !== "light" || v === null;
    });
  }

  /** The app wrote its own theme over the forced one: that is what `clear()` goes back to from now on, and nothing is forced. */
  yield(): void {
    this.theme = null;
    this.restoreMedia();
    this.attrs.clear();
    this.classes.clear();
    this.schemes.clear();
  }

  clear(): void {
    this.theme = null;
    this.restoreMedia();
    this.restoreRoots();
  }

  private rewriteMedia(scheme: "light" | "dark", sheets: ArrayLike<SheetLike>) {
    for (const sheet of Array.from(sheets)) {
      eachRule(rulesOf(sheet), (r: RuleLike) => {
        const media = r.media;
        if (!r.cssRules || r.styleSheet || !media || typeof media.mediaText !== "string" || !usesColorScheme(media.mediaText)) return;
        const text = media.mediaText;
        try {
          media.mediaText = forceSchemeMedia(text, scheme);
          this.media.push({ media, text });
        } catch {
          // a read-only rule: leave it
        }
      });
    }
  }

  /** Put the rewritten media rules back as the app wrote them (the forced attributes stay). */
  restoreMedia(): void {
    for (const { media, text } of this.media.splice(0).reverse()) {
      try {
        media.mediaText = text;
      } catch {
        // the rule's sheet is gone (hot reload replaced it)
      }
    }
  }

  private restoreRoots() {
    for (const { el, name, value } of this.attrs.values()) {
      if (value === null) el.removeAttribute(name);
      else el.setAttribute(name, value);
    }
    for (const { el, cls, had } of this.classes.values()) {
      if (had) el.classList.add(cls);
      else el.classList.remove(cls);
    }
    for (const [el, value] of this.schemes) if (el.style) el.style.colorScheme = value;
    this.attrs.clear();
    this.classes.clear();
    this.schemes.clear();
  }
}

/** The forced theme's value of each custom property, read off `<body>` (a body-level theme) else `<html>`. */
export function readProperties(els: ReadonlyArray<Element | null | undefined>, win: Window, properties: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  const styles: CSSStyleDeclaration[] = [];
  for (const el of els) {
    if (!el) continue;
    try {
      styles.push(win.getComputedStyle(el));
    } catch {
      // getComputedStyle unavailable
    }
  }
  for (const p of properties) {
    for (const cs of styles) {
      const v = cs.getPropertyValue(p).trim();
      if (v) {
        out[p] = v;
        break;
      }
    }
  }
  return out;
}
