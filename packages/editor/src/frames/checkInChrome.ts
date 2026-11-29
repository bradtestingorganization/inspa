/**
 * Check in Chrome (#235; master doc › E04 Frames, FR-11 frame menu; ARCH-Target › Choices › Desktop, Designer panel
 * P0-5): one click opens the selected frames in the user's Chrome, at each frame's URL, size and theme, beside the
 * canvas, for pixel checks the Tauri window's WebKit can't give on macOS.
 *
 * Ported from `packages/ui/src/checkInChrome.ts` on the branch of closed PR #260 (never merged), with its tests. The
 * one change is the input: an editor `Frame` already carries `src`, the URL the host built for its route (and, as the
 * slices add them, its state and base branch), so the URL is that `src`, not `appUrl + screenRoute(...)` again.
 *
 * - `chromeTarget` is the pure part: the frame's `src`, only while it stays on the app's origin (`appUrl`), its size
 *   (the new window's size) and its forced theme as `?__inspa_theme=<name>` (`THEME_QUERY`). A System frame carries
 *   no theme. Nothing reads that query yet: the page honouring it is the overlay's (engine lane).
 * - `openExternal` is the port: in the desktop window it asks the shell (Tauri's opener plugin, `with: "chrome"`);
 *   in a browser tab it opens a new window at the frame's size. When the shell can't open Chrome the caller says
 *   only that (a refusal doesn't mean Chrome is missing: the page's IPC may not be allowed the opener at all) and
 *   offers the default browser (`openInDefaultBrowser`); when that fails too it says so instead of closing.
 * - In a browser tab `checkInChrome` must run in the click's own task: an await before it (an RPC, a command that
 *   resolves later) loses the gesture and the pop-up blocker stops every window.
 */
import type { Frame } from "../doc.js";

/** The query a page opened outside the canvas reads its forced theme from (beside `__inspa_present`). */
export const THEME_QUERY = "__inspa_theme";

export interface ChromeTarget {
  frameId: string;
  url: string;
  width: number;
  height: number;
  /** The frame's forced theme; null = the system theme. */
  theme: string | null;
}

/** What a frame gives Check in Chrome. `theme` until the theme chip (FR-6) puts it on `Frame`. */
export type ChromeFrame = Pick<Frame, "id" | "w" | "h" | "src"> & { theme?: string | null };

/** The external page for one frame, or null when it has nothing to open (a draft, no app running, off the app's origin). */
export function chromeTarget(f: ChromeFrame, appUrl: string | null | undefined): ChromeTarget | null {
  if (!f.src || !appUrl) return null;
  let u: URL;
  try {
    u = new URL(f.src);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (u.origin !== new URL(appUrl).origin) return null;
  } catch {
    return null;
  }
  const theme = f.theme || null;
  if (theme) u.searchParams.set(THEME_QUERY, theme);
  return { frameId: f.id, url: u.toString(), width: Math.round(f.w), height: Math.round(f.h), theme };
}

/** One page per selected frame, in the selection's order; frames with nothing to open are left out. */
export function chromeTargets(frames: readonly ChromeFrame[], ids: readonly string[], appUrl: string | null | undefined): ChromeTarget[] {
  const out: ChromeTarget[] = [];
  for (const id of ids) {
    const f = frames.find((x) => x.id === id);
    const t = f ? chromeTarget(f, appUrl) : null;
    if (t) out.push(t);
  }
  return out;
}

interface TauriOpener {
  core?: { invoke?: (cmd: string, args: object) => Promise<unknown> };
}

/**
 * - `opened`: it opened.
 * - `chrome-failed`: the desktop shell refused or failed to open Chrome (not installed, or the page not allowed the
 *   opener: the shell doesn't say which, so neither is claimed).
 * - `default-failed`: the desktop shell couldn't open the default browser either.
 * - `blocked`: a browser tab's `window.open` came back null (a pop-up blocker).
 */
export type OpenResult = "opened" | "chrome-failed" | "default-failed" | "blocked";

export interface OpenExternalOptions {
  browser?: "chrome" | "default";
  width?: number;
  height?: number;
}

/** The one sentence shown when Chrome couldn't be opened (the caller offers the default browser beside it). */
export const CHROME_FAILED = "This couldn't open in Chrome. You can open it in your default browser instead.";
/** The one sentence shown when the default browser couldn't be opened either (no further fallback). */
export const DEFAULT_FAILED = "This couldn't open in your default browser either.";
/** The one sentence shown when a browser tab's pop-up blocker stopped the new window. */
export const POPUP_BLOCKED = "The browser blocked the new window. Allow pop-ups for inspa and try again.";

/** The sentence for a result that didn't open; null for `opened`. Plain words and no URL, so Simple shows them too. */
export function openFailureText(r: OpenResult): string | null {
  if (r === "chrome-failed") return CHROME_FAILED;
  if (r === "default-failed") return DEFAULT_FAILED;
  if (r === "blocked") return POPUP_BLOCKED;
  return null;
}

/**
 * Opens `url` outside the editor. Desktop: the shell's opener (`plugin:opener|open_url`, `with: "chrome"` unless
 * the default browser is asked for); a rejection there reads as that browser failing to open, never as Chrome
 * missing. Browser tab: `window.open` in a new window at the frame's size (a tab when the browser ignores the
 * size); null back from it = a pop-up blocker.
 */
export async function openExternal(url: string, opts: OpenExternalOptions = {}, win: Window = window): Promise<OpenResult> {
  const invoke = (win as { __TAURI__?: TauriOpener }).__TAURI__?.core?.invoke;
  if (invoke) {
    try {
      await invoke("plugin:opener|open_url", opts.browser === "default" ? { url } : { url, with: "chrome" });
      return "opened";
    } catch {
      return opts.browser === "default" ? "default-failed" : "chrome-failed";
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

/**
 * The fallback: opens every target in the default browser and reports the first that didn't open. Every call
 * starts in the click's task (a browser tab keeps the gesture); the results are awaited after.
 */
export async function openInDefaultBrowser(targets: readonly ChromeTarget[], win: Window = window): Promise<OpenResult> {
  const results = await Promise.all(targets.map((t) => openExternal(t.url, { browser: "default", width: t.width, height: t.height }, win)));
  return results.find((r) => r !== "opened") ?? "opened";
}
