// A setup file of the `packages` vitest project (vitest.config.ts). That project runs with `isolate: false`, so the
// files in one worker share one DOM window, and what a file leaves in it is the next file's starting page (#322).
// Before and after each file this takes out the two leftovers that change what the next file sees:
// - an installed overlay: `installOverlay` returns the one already on `window.__INSPA_OVERLAY__`, so the next
//   file's overlay would post to the previous file's listener and its first test would see no messages at all.
//   A file's own afterEach misses it whenever something before `destroy()` in that hook throws.
// - the page's markup, which the next file's lookups and queries would read.
// Globals that modules set when they are first imported (React, ReactDOM, the plugin's revs and marks) stay: the
// module is not imported again in the next file, so taking them out would break it.
import { afterAll, beforeAll } from "vitest";

function resetWindow() {
  if (typeof window === "undefined") return;
  const w = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (window));
  const overlay = /** @type {{ destroy?: () => void } | undefined} */ (w.__INSPA_OVERLAY__);
  try {
    overlay?.destroy?.();
  } catch {
    // A half torn-down overlay: the key below still goes, so the next file installs its own.
  }
  delete w.__INSPA_OVERLAY__;
  if (typeof document !== "undefined" && document.body) document.body.innerHTML = "";
}

beforeAll(resetWindow);
afterAll(resetWindow);
