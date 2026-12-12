/** The engine a page runs on, as far as its user agent tells (#1713). */
export type BrowserEngine = "chromium" | "firefox" | "webkit" | "unknown";

/** Every browser on iOS and iPadOS runs on WebKit, whatever its name. */
const IOS_BROWSER = /\b(CriOS|FxiOS|EdgiOS|OPiOS)\//;
const IOS_NAMES: Record<string, string> = { CriOS: "Chrome", FxiOS: "Firefox", EdgiOS: "Edge", OPiOS: "Opera" };
/** Chromium's user agents also say `AppleWebKit/` and `Safari/`; headless Chrome says `HeadlessChrome/`. */
const CHROMIUM = /\b(Chrome|HeadlessChrome|Chromium|Edg|OPR)\//;

/** The engine of the browser, by its user agent (#1713): `CriOS/` (Chrome on iOS) is WebKit, `HeadlessChrome/` is Chromium. */
export function browserEngine(userAgent: string): BrowserEngine {
  if (IOS_BROWSER.test(userAgent)) return "webkit";
  if (CHROMIUM.test(userAgent)) return "chromium";
  if (/\bFirefox\//.test(userAgent)) return "firefox";
  if (/\bAppleWebKit\//.test(userAgent)) return "webkit";
  return "unknown";
}

/**
 * What to call the browser a page runs in, for a message about that browser (#1688): the React 19
 * lookup reads stacks, and what a stack says depends on the JavaScript engine.
 * From the user agent, and only as far as it tells: an embedded WebKit view (the Inspa desktop
 * app's window is one) says "AppleWebKit" and no browser's name.
 */
export function browserName(userAgent: string): string {
  const ios = IOS_BROWSER.exec(userAgent);
  if (ios) return `This browser (${IOS_NAMES[ios[1]!]} on iOS, which runs on WebKit, the engine of Safari)`;
  if (/\bHeadlessChrome\//.test(userAgent)) return "This browser (headless Chrome)";
  if (CHROMIUM.test(userAgent)) return "This browser (Chrome or another Chromium browser)";
  if (/\bFirefox\//.test(userAgent)) return "This browser (Firefox)";
  if (/\bAppleWebKit\//.test(userAgent))
    return /\bVersion\/[\d.]+ .*Safari\//.test(userAgent) ? "This browser (Safari)" : "This window (WebKit, the engine of Safari and of the Inspa desktop app)";
  return "This browser";
}

/**
 * True in Chrome and Firefox (#1713): the browsers whose stacks Inspa reads in full. A stack it
 * cannot read there is not the engine's doing, so opening the session in one of them is no advice.
 */
export function isStackReadingBrowser(userAgent: string): boolean {
  const engine = browserEngine(userAgent);
  return engine === "chromium" || engine === "firefox";
}

/** What to do about a stack Inspa cannot read in Chrome or Firefox (#1713). */
export const PLUGIN_READS_NO_STACK =
  "Add the Inspa build plugin (inspa init), which finds where elements are written without reading stacks, to select them here.";

/** The page's user agent, "" where there is none (a test without a window). */
export function pageUserAgent(): string {
  try {
    return typeof navigator === "object" && navigator && typeof navigator.userAgent === "string" ? navigator.userAgent : "";
  } catch {
    return "";
  }
}
