// CPU throttle for e2e runs (#1738): `INSPA_E2E_CPU_THROTTLE=4 npx playwright test ...` slows every page's CPU 4x
// through CDP (Emulation.setCPUThrottlingRate), the way a loaded CI runner or a slow laptop does, so a flaky test
// fails here instead of on someone's PR. Off unless the variable is set to a number above 1: a normal run is unchanged.
// .github/workflows/e2e-stress.yml sets it; locally, set it yourself.
//
// It needs no change to any spec: playwright.config.ts (evaluated in every worker) calls installCpuThrottle, which
// adds a listener to Playwright's client instrumentation. Every browser context a worker creates (the `page`
// fixture's, and the ones specs make with browser.newContext() or browser.newPage()) then throttles each of its pages:
// pages from context.newPage() before it returns (so before the test's first goto), popups as they open. Each throttled
// page appends one line to $INSPA_E2E_CPU_THROTTLE_LOG when that is set, which e2e/repeat-reporter.mjs counts, so the
// job summary shows the throttle that was applied, not the one that was asked for.
// The throttle is per renderer process: the editor and its app frames (127.0.0.1, other ports) share one; a
// cross-site iframe in a process of its own would not be throttled.
import { appendFileSync } from "node:fs";
import { createRequire } from "node:module";

/** The throttle rate from the environment: a number above 1 (at most 20), or null for off. */
export function throttleRate(env = process.env) {
  const raw = String(env.INSPA_E2E_CPU_THROTTLE ?? "").trim();
  if (!raw) return null;
  const rate = Number(raw);
  if (!Number.isFinite(rate) || rate > 20) throw new Error(`INSPA_E2E_CPU_THROTTLE must be a number from 1 to 20, not "${raw}"`);
  return rate > 1 ? rate : null;
}

/**
 * Throttles every page of every browser context `playwright` creates from now on to `rate`. Returns the listener
 * (for tests, to remove it). `log` is a file each throttled page appends a line to.
 */
export function addCpuThrottle(playwright, rate, { log } = {}) {
  const done = new WeakMap();
  const throttle = (context, page) => {
    if (!done.has(page)) {
      done.set(
        page,
        (async () => {
          // The session stays attached: Chrome drops a session's emulation when it detaches.
          const cdp = await context.newCDPSession(page);
          await cdp.send("Emulation.setCPUThrottlingRate", { rate });
          if (log) appendFileSync(log, `${JSON.stringify({ rate, pid: process.pid })}\n`);
        })().catch((err) => {
          // A page that closed before the throttle landed has nothing to throttle; anything else is a real error.
          if (!page.isClosed()) throw err;
        }),
      );
    }
    return done.get(page);
  };
  const listener = {
    runAfterCreateBrowserContext: async (context) => {
      const newPage = context.newPage.bind(context);
      context.newPage = async (...args) => {
        const page = await newPage(...args);
        await throttle(context, page);
        return page;
      };
      context.on("page", (page) => void throttle(context, page).catch(() => {}));
      await Promise.all(context.pages().map((page) => throttle(context, page)));
    },
  };
  playwright._instrumentation.addListener(listener);
  return listener;
}

/** playwright.config.ts's entry: throttles this process's pages when INSPA_E2E_CPU_THROTTLE asks; else does nothing. */
export function installCpuThrottle(env = process.env) {
  const rate = throttleRate(env);
  if (rate === null) return null;
  // Once per process, however often the config is evaluated in it.
  if (globalThis.__inspaCpuThrottle) return globalThis.__inspaCpuThrottle;
  // The same playwright-core instance @playwright/test's fixtures use (its `playwright` fixture requires it too).
  const playwright = createRequire(import.meta.url)("playwright-core");
  globalThis.__inspaCpuThrottle = addCpuThrottle(playwright, rate, { log: env.INSPA_E2E_CPU_THROTTLE_LOG || undefined });
  return globalThis.__inspaCpuThrottle;
}
