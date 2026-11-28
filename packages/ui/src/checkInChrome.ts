/**
 * Check in Chrome (#235, master doc › ARCH-Target › Choices › Desktop, Designer panel P0-5): one click opens the
 * selected frames in the user's Chrome, at each frame's route, size and theme, beside the canvas, for pixel checks
 * the Tauri window's WebKit can't give on macOS.
 *
 * - `chromeTarget` is the pure part: the proxied app URL plus the frame's route (with its data state, as its live
 *   frame loads it), the frame's size (the new window's size) and its forced theme as `?__inspa_theme=<name>`
 *   (`THEME_QUERY`; the overlay forces it in a page that isn't framed). A System frame carries no theme.
 * - `openExternal` is the port: in the desktop window it asks the shell (Tauri's opener plugin, `with: "chrome"`);
 *   in a browser tab it opens a new window at the frame's size. When Chrome can't be opened it says so and the
 *   caller offers the default browser.
 */
import { type Screen, screenRoute } from "./canvasModel.js";
import type { DataStates } from "./protocol.js";

/** The query a page opened outside the canvas reads its forced theme from (beside `__inspa_present`). */
export const THEME_QUERY = "__inspa_theme";

export interface ChromeTarget {
  screenId: string;
  url: string;
  width: number;
  height: number;
  /** The frame's forced theme; null = the system theme. */
  theme: string | null;
}

/** The app URLs a frame can load from: the design session's, and the base branch's (Compare with main). */
export interface ChromeBases {
  appUrl: string | null | undefined;
  mainUrl?: string | null | undefined;
}

/** The external page for one frame, or null when its app isn't running (no URL to open). */
export function chromeTarget(s: Pick<Screen, "id" | "route" | "w" | "h" | "theme" | "branch" | "dataState">, bases: ChromeBases, dataStates: DataStates | null = null): ChromeTarget | null {
  const base = s.branch === "main" ? bases.mainUrl : bases.appUrl;
  if (!base) return null;
  let u: URL;
  try {
    u = new URL(screenRoute(s as Screen, dataStates), base);
    if (u.origin !== new URL(base).origin) return null;
  } catch {
    return null;
  }
  const theme = s.theme || null;
  if (theme) u.searchParams.set(THEME_QUERY, theme);
  return { screenId: s.id, url: u.toString(), width: Math.round(s.w), height: Math.round(s.h), theme };
}

/** One page per selected frame, in the selection's order; frames with no running app are left out. */
export function chromeTargets(screens: readonly Screen[], ids: readonly string[], bases: ChromeBases, dataStates: DataStates | null = null): ChromeTarget[] {
  const out: ChromeTarget[] = [];
  for (const id of ids) {
    const s = screens.find((x) => x.id === id);
    const t = s ? chromeTarget(s, bases, dataStates) : null;
    if (t) out.push(t);
  }
  return out;
}

interface TauriOpener {
  core?: { invoke?: (cmd: string, args: object) => Promise<unknown> };
}

export type OpenResult = "opened" | "no-chrome" | "blocked";

export interface OpenExternalOptions {
  browser?: "chrome" | "default";
  width?: number;
  height?: number;
}

/** The one sentence shown when Chrome couldn't be opened (the caller offers the default browser beside it). */
export const NO_CHROME = "Chrome isn't installed on this computer, so this can open in your default browser instead.";

/**
 * Opens `url` outside the editor. Desktop: the shell's opener (`plugin:opener|open_url`, `with: "chrome"` unless
 * the default browser is asked for); a failure there reads as no Chrome. Browser tab: `window.open` in a new window
 * at the frame's size (a tab when the browser ignores the size); null back from it = a pop-up blocker.
 */
export async function openExternal(url: string, opts: OpenExternalOptions = {}, win: Window = window): Promise<OpenResult> {
  const invoke = (win as { __TAURI__?: TauriOpener }).__TAURI__?.core?.invoke;
  if (invoke) {
    try {
      await invoke("plugin:opener|open_url", opts.browser === "default" ? { url } : { url, with: "chrome" });
      return "opened";
    } catch {
      return opts.browser === "default" ? "blocked" : "no-chrome";
    }
  }
  return openInTab({ url, width: opts.width ?? 0, height: opts.height ?? 0 }, win);
}

function openInTab(t: Pick<ChromeTarget, "url" | "width" | "height">, win: Window): OpenResult {
  const features = t.width && t.height ? `popup,width=${Math.round(t.width)},height=${Math.round(t.height)}` : "";
  const opened = win.open(t.url, "_blank", features);
  if (opened) {
    try {
      opened.opener = null;
    } catch {
      /* cross-origin already */
    }
  }
  return opened ? "opened" : "blocked";
}

/**
 * Opens every target; the first that can't use Chrome stops the rest and is reported (the caller offers a fallback).
 * In a browser tab every window opens in the same task as the click (an await between them loses the gesture).
 */
export async function checkInChrome(targets: readonly ChromeTarget[], win: Window = window): Promise<OpenResult> {
  if (!(win as { __TAURI__?: TauriOpener }).__TAURI__?.core?.invoke) {
    const results = targets.map((t) => openInTab(t, win));
    return results.find((r) => r !== "opened") ?? "opened";
  }
  for (const t of targets) {
    const r = await openExternal(t.url, { browser: "chrome", width: t.width, height: t.height }, win);
    if (r !== "opened") return r;
  }
  return "opened";
}
