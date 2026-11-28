/**
 * The early script (#1422): what the local proxy puts in a page before any of the app's scripts,
 * so that click-to-source works on React 19 with no build plugin.
 *
 * It is a classic, parser-blocking `<script src="/__inspa/early.js">`, injected in front of the
 * overlay's module script. Module scripts are deferred, so this one runs before React and before
 * the app's first module. Its whole body is `installCapture` from the overlay
 * (packages/vite-plugin/src/overlay/runtime-source/react19/capture.ts), called with `window`:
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

/** The classic script that runs `installCapture` (given as a function, or as its source text). */
export function earlySource(installCapture: { toString(): string }): string {
  // Whatever happens in there, the page's own scripts must still run.
  return `try {\n  (${installCapture.toString()})(window);\n} catch {}\n`;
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
