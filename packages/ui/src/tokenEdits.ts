/**
 * Token edits: every UI call that changes a token goes through here (the Design system canvas,
 * the Design system canvas docs page, and the Tokens tab).
 *
 * - **Preview**: `inspa:token-preview` (the Edit a token path, the Edit a token tool docs page) to every app frame on the
 *   page: the screens and the component sheets. The overlay sets the custom property on the app's `:root`; nothing
 *   is written. `null` puts the file's value back.
 * - **Keep**: `POST /api/tokens/value { name, value, mode? }`, which changes the one declaration in the tokens file as
 *   one *Design system* session step (Undo in the session's history).
 * - **Modes** (competitor audit #5): a token with per-theme values shows them all; the value edited is the one of the
 *   theme the app shows (`activeMode`). A mode (`dark`, …) writes only that mode's declaration (`[data-theme="dark"]`,
 *   `.dark`, `@media (prefers-color-scheme: dark)`, Tailwind `@variant dark`); `default` sends no mode: the base value,
 *   as before. The Tokens tab's editor shows one column per mode (`tokenModeColumns`) and forces the mode's theme on
 *   the canvas while previewing (`forceModeTheme` / `restoreModeTheme`), through the wiring `useTokens` sets up.
 */
import { useSyncExternalStore } from "react";
import { createApi, type TokensApi, type TokenValueResult } from "./api.js";
import { PROTOCOL_VERSION } from "./protocol.js";
import type { Token } from "./tokens.js";

/** The theme whose value an edit changes: the app's theme when the token has a value for it, else the base. */
export function activeMode(t: Pick<Token, "themes">, appTheme: string | null | undefined): string {
  return appTheme && t.themes && appTheme in t.themes ? appTheme : "default";
}

/** The token's value in a mode. */
export const modeValue = (t: Pick<Token, "value" | "themes">, mode: string): string => (mode === "default" ? t.value : (t.themes?.[mode] ?? t.value));

/** Does the token edit API take a mode? It does: `POST /api/tokens/value { mode }` (competitor audit #5). */
export const MODES_EDITABLE = true;

/** Why this value can't be kept, or null when it can. */
export function keepProblem(t: Pick<Token, "value" | "themes">, mode: string, value: string): string | null {
  if (!value.trim()) return "Type a value";
  if (value.trim() === modeValue(t, mode).trim()) return "That's its value now";
  if (mode !== "default" && !MODES_EDITABLE) return `Changing the ${mode} value isn't supported yet: switch the app to its default theme to change the base value`;
  return null;
}

export interface TokenWriter {
  setTokenValue?: (name: string, value: string, mode?: string) => Promise<unknown>;
}

/** Keep a token's new value in one mode: one Design system step. The one place the canvas writes a token. */
export async function keepToken(api: TokenWriter, t: Pick<Token, "name" | "value" | "themes">, mode: string, value: string): Promise<void> {
  const problem = keepProblem(t, mode, value);
  if (problem) throw new Error(problem);
  if (!api.setTokenValue) throw new Error("This server can't change token values");
  // `default` is the base value: no mode, the pre-mode request. Any other mode writes only that mode's declaration.
  if (mode === "default") await api.setTokenValue(t.name, value.trim());
  else await api.setTokenValue(t.name, value.trim(), mode);
}

/** The overlay's live preview message: the value on the app's `:root`, or null to put the file's value back. */
export const previewMessage = (name: string, value: string | null) => ({ type: "inspa:token-preview" as const, version: PROTOCOL_VERSION, name, value });

/** Preview a token's value in every app frame on the page (the screens and the sheets' cells), or end the preview. */
export function previewEverywhere(name: string, value: string | null, root: ParentNode = document): number {
  let n = 0;
  for (const f of Array.from(root.querySelectorAll("iframe"))) {
    try {
      f.contentWindow?.postMessage(previewMessage(name, value), "*");
      n++;
    } catch {
      // A frame that went away.
    }
  }
  return n;
}

// ---- Lengths (spacing, radius, type sizes) ----

export interface Length {
  n: number;
  unit: string;
}

/** `16px` → 16 px, `1.5rem` → 1.5 rem, `0` → 0 px; anything else (calc(), var()) → null. */
export function parseLength(v: string): Length | null {
  const s = v.trim();
  if (s === "0") return { n: 0, unit: "px" };
  const m = /^(-?\d*\.?\d+)(px|rem|em|%)$/.exec(s);
  return m ? { n: Number(m[1]), unit: m[2]! } : null;
}

export const formatLength = (l: Length): string => `${Math.round(l.n * 1000) / 1000}${l.unit}`;

/** The step a drag moves a length by, and its range: px in whole pixels, rem/em in quarters. */
export function lengthRange(unit: string): { step: number; max: number } {
  return unit === "px" ? { step: 1, max: 160 } : unit === "%" ? { step: 1, max: 100 } : { step: 0.125, max: 10 };
}

// ---- Per-mode edits (competitor audit #5): the Tokens tab's Light | Dark columns ----

/** The mode id of a token's base value (`:root`, `html`, `@theme`) in the token edit API (`default` is accepted too). */
export const BASE_MODE = "base";
/** Write the value into every mode's declaration. */
export const ALL_MODES = "all";

export interface TokenEditInput {
  /** The custom property, e.g. `--color-surface`. */
  name: string;
  value: string;
  /** `base` (or `default`), a theme id (`dark`, `light`, …) or `all`; absent: the pre-mode behaviour. */
  mode?: string;
}

interface Wiring {
  api?: Pick<TokensApi, "setTokenValue">;
  /** After a write: reload the tokens and the session. */
  after?: () => void;
  /** Set (or with null, restore) a token's value on every screen's `:root`. */
  preview?: (name: string, value: string | null) => void;
  /** Force a theme on every canvas screen (null: the system theme). */
  forceTheme?: (theme: string | null) => void;
  /** The theme forced now. */
  theme?: () => string | null;
  /** The themes the app's overlay found. */
  themes: readonly string[];
}

let wiring: Wiring = { themes: [] };
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** Wire the app's API, refresh, preview and theme controls (merged into what is wired). Returns an unwire. */
export function wireTokenEdits(w: Partial<Wiring>): () => void {
  const themesChanged = w.themes !== undefined && w.themes.join("|") !== wiring.themes.join("|");
  wiring = { ...wiring, ...w };
  if (themesChanged) emit();
  // Unwiring an app's API (it unmounted) drops everything it wired but the themes.
  return () => {
    if (w.api && wiring.api === w.api) wiring = { themes: wiring.themes };
  };
}

/** The app's themes, for components that show one column per mode. */
export function useTokenEditThemes(): readonly string[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => wiring.themes,
  );
}

/**
 * Write a token's value (in one mode, or all): one `tokens` session step, then the wired refresh. Rejects with
 * the server's reason (`no-mode` when no tokens file has a block for that mode, `not-css`, …).
 */
export async function editToken(input: TokenEditInput, api: Pick<TokensApi, "setTokenValue"> | undefined = wiring.api): Promise<TokenValueResult> {
  const client = api ?? createApi();
  if (!client.setTokenValue) throw new Error("This server can't edit tokens");
  const r = await client.setTokenValue(input.name, input.value, input.mode);
  wiring.after?.();
  return r;
}

/** One mode column of a token editor. */
export interface TokenModeColumn {
  /** What `editToken` gets as `mode`. */
  mode: string;
  /** "Light", "Dark", "Default", … */
  label: string;
  /** The value in that mode (the base value when the mode doesn't override it). */
  value: string;
  /** False when the mode inherits the base value (editing it adds a declaration to its block). */
  declared: boolean;
  /** The theme to force on the canvas while previewing this mode (null: the system theme). */
  theme: string | null;
}

const label = (id: string) => (id ? id[0]!.toUpperCase() + id.slice(1) : id);

/**
 * The modes a token is edited in: its base value, then one column per theme it overrides or
 * the app declares. The base is labelled Light unless the token has its own light value (then
 * Default). Fewer than two columns: the token has no modes (edit its one value, no `mode`).
 */
export function tokenModeColumns(token: Pick<Token, "value" | "themes">, appThemes: readonly string[] = []): TokenModeColumn[] {
  const own = token.themes ?? {};
  const ids: string[] = [];
  for (const id of [...Object.keys(own), ...appThemes]) {
    if (/^[A-Za-z0-9_-]{1,64}$/.test(id) && id !== BASE_MODE && id !== ALL_MODES && id !== "default" && !ids.includes(id)) ids.push(id);
  }
  if (!ids.length) return [];
  const hasLight = own.light !== undefined;
  const out: TokenModeColumn[] = [
    { mode: BASE_MODE, label: hasLight ? "Default" : "Light", value: token.value, declared: true, theme: hasLight ? null : "light" },
  ];
  for (const id of ids) {
    if (id === "light" && !hasLight) continue;
    out.push({ mode: id, label: label(id), value: own[id] ?? token.value, declared: own[id] !== undefined, theme: id });
  }
  return out.length > 1 ? out : [];
}

/** The theme forced before a mode preview started (restored by `restoreModeTheme`). */
let before: { theme: string | null } | null = null;

/**
 * Preview `value` for the token in one mode: force that mode's theme on every canvas screen,
 * then set the value on `:root` so the change shows in that theme.
 */
export function previewTokenMode(name: string, value: string | null, column: Pick<TokenModeColumn, "theme"> | null): void {
  if (column) forceModeTheme(column);
  wiring.preview?.(name, value);
}

/** End a preview: restore the token's live value and the theme forced before. */
export function endTokenModePreview(name: string): void {
  wiring.preview?.(name, null);
  restoreModeTheme();
}

/** Force a mode's theme on every canvas screen, remembering the theme forced before (once). */
export function forceModeTheme(column: Pick<TokenModeColumn, "theme">): void {
  if (!wiring.forceTheme) return;
  if (!before) before = { theme: wiring.theme?.() ?? null };
  if ((wiring.theme?.() ?? null) !== column.theme) wiring.forceTheme(column.theme);
}

/** Put back the theme that was forced before the first `forceModeTheme`. */
export function restoreModeTheme(): void {
  const was = before;
  before = null;
  if (!was || !wiring.forceTheme) return;
  if ((wiring.theme?.() ?? null) !== was.theme) wiring.forceTheme(was.theme);
}
