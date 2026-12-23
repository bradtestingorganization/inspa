/**
 * The early script (#1422): what the local proxy puts in a page before any of the app's scripts,
 * so that click-to-source works on React 19 with no build plugin.
 *
 * It is a classic, parser-blocking `<script src="/__inspa/early.js">`, injected in front of the
 * overlay's module script. Module scripts are deferred, so this one runs before React and before
 * the app's first module. Its whole body is `installCapture` from the overlay
 * (packages/overlay/src/runtime-source/react19/capture.ts), called with `window`:
 * it wraps `jsxDEV` when ./vite-runtime.ts hands it the runtime, and lifts React's cap on stacks.
 *
 * The function is taken from the built overlay modules the proxy already serves (`overlayDir`),
 * as source text. An overlay folder without that module (an older build) means no early script:
 * the proxy then injects and answers exactly as it did before.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/** URL of the early script. Under `/__inspa/`, so the proxy answers it itself. */
export const EARLY_PATH = "/__inspa/early.js";

/** The tag injected in front of the overlay's. No `async`, no `defer`, no `type="module"`: it must run first. */
export const EARLY_TAG = `<script src="${EARLY_PATH}"></script>`;

/** The built overlay module that holds `installCapture`, relative to the overlay folder. */
export const CAPTURE_MODULE = "runtime-source/react19/capture.js";

/** What {@link reloadWhenRebuilt} uses of the page's window (this package has no DOM types). */
interface PageWindow {
  parent: unknown;
  location: { href: string; origin: string; reload(): void };
  addEventListener(type: "error", on: (e: { target: unknown }) => void, capture: true): void;
  fetch(url: string, init: { cache: "no-store" }): Promise<{ ok: boolean; text(): Promise<string> }>;
}

/**
 * A page on the canvas whose own script is gone loads again. An app that names its scripts by their content (webpack's
 * `[contenthash]`) was built again between the page and its script, so the page waited for a file that no longer exists
 * and stayed blank, with nothing running in it to hear of the next build. Only when the page as it is now asks for another
 * script: one that is simply missing is the app's own mistake. Runs in the page, as source text.
 */
export function reloadWhenRebuilt(w: PageWindow): void {
  if (w.parent === w) return;
  w.addEventListener(
    "error",
    (e) => {
      const s = e.target as { tagName?: string; async?: boolean; getAttribute(name: string): string | null } | null;
      const src = s?.tagName === "SCRIPT" && !s.async ? s.getAttribute("src") : null;
      if (!src || new URL(src, w.location.href).origin !== w.location.origin) return;
      void w
        .fetch(w.location.href, { cache: "no-store" })
        .then((r) => (r.ok ? r.text() : src))
        .then((html) => {
          if (!html.includes(src)) w.location.reload();
        })
        .catch(() => undefined);
    },
    true,
  );
}

/** The classic script that runs `installCapture` (given as a function, or as its source text). */
export function earlySource(installCapture: { toString(): string }): string {
  // Whatever happens in there, the page's own scripts must still run.
  return [installCapture, reloadWhenRebuilt].map((run) => `try {\n  (${run.toString()})(window);\n} catch {}\n`).join("");
}

/** The early script for the overlay build in `overlayDir`, or null when that build has no capture module. */
export async function loadEarlySource(overlayDir: string): Promise<string | null> {
  const file = path.join(overlayDir, CAPTURE_MODULE);
  if (!existsSync(file)) return null;
  try {
    // Loaded from its text, not its path: the module stands alone by contract (an import of its own
    // would fail here, and then there is no early script), it loads the same whatever package the
    // folder sits in, and its `sourceMappingURL` comment names a map the CLI does not ship.
    const text = readFileSync(file, "utf8").replace(/^\/\/# sourceMappingURL=.*$/gm, "");
    const module = (await import(`data:text/javascript;base64,${Buffer.from(text).toString("base64")}`)) as { installCapture?: unknown };
    return typeof module.installCapture === "function" ? earlySource(module.installCapture) : null;
  } catch {
    return null;
  }
}
