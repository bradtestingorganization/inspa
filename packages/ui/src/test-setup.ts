import { cleanup, configure } from "@testing-library/react";
import { vi } from "vitest";
import * as React from "react";

// findBy*/waitFor give up after 1s by default. Under parallel load a re-render after a click or a
// postMessage can take longer than that, which made App tests race their own renders (#315).
// Waiting longer only costs time when a test is already failing.
configure({ asyncUtilTimeout: 10_000 });

// Node 25+ ships its own global Web Storage (`localStorage`/`sessionStorage`). Without
// `--localstorage-file` it is undefined (or throws), and because the global already exists vitest's
// jsdom environment doesn't replace it with jsdom's, so `window.localStorage` broke the App tests
// (#440). Point both names at the jsdom window's storage. A no-op on Node 20/22, where vitest has
// already installed jsdom's (the descriptor is just redefined to the same object).
const dom = (globalThis as { jsdom?: { window: Window } }).jsdom;
if (dom) {
  for (const key of ["localStorage", "sessionStorage"] as const) {
    const storage = dom.window[key];
    Object.defineProperty(globalThis, key, { get: () => storage, configurable: true, enumerable: true });
  }
}

// The ui project runs with `isolate: false` (vitest.config.ts, #401): test files in one worker share a
// jsdom window instead of building a new one per file, which was most of this project's wall time.
// This file still runs before every test file, so reset what a previous file could have left behind.

cleanup();
document.body.innerHTML = "";
try {
  window.localStorage.clear();
  window.sessionStorage.clear();
} catch {
  // storage unavailable: nothing to clear
}
vi.unstubAllGlobals();
vi.unstubAllEnvs();
vi.useRealTimers();

// React 19's dev build captures an `Error` stack for every element it creates (an "owner stack", only used to
// annotate dev warnings), up to 10,000 per render pass. In the App.*.test.tsx suites that was ~20% of their CPU
// (#549). Tests read no owner stacks, so pin the counter at its cap: React then reuses one shared stack.
// Warnings still fire, just without the extra owner frames. If React renames the field this does nothing.
{
  const internals = (React as unknown as Record<string, { recentlyCreatedOwnerStacks?: number } | undefined>)
    .__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  if (internals && "recentlyCreatedOwnerStacks" in internals) {
    Object.defineProperty(internals, "recentlyCreatedOwnerStacks", { get: () => 1e4, set: () => {}, configurable: true });
  }
}
