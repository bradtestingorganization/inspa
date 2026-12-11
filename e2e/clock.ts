// The page clock helper (#1495): "X is still there after N s" without waiting N s of wall time.
//
// A fixed `page.waitForTimeout(n)` before an at-rest check is slow on a fast runner and flaky on a loaded one, and
// `npm run lint` refuses new ones of a second or more (scripts/lint-e2e-sleeps.mjs). For a check that something
// *stays* because of the page's own timers (a toast that must not auto-dismiss, a hint that must not time out, a
// debounce that must not fire), use Playwright's fake clock and fast-forward it instead:
//
//     await installClock(page);               // 1. before page.goto / setContent: only timers made after it are fake
//     await page.goto(url);
//     ...
//     await stillAfter(page, 10_000, () => expect(toast).toBeVisible({ timeout: 1_000 }));
//
// - Install order matters. `page.clock` only controls timers (setTimeout, setInterval, requestAnimationFrame,
//   Date.now, performance.now) created after the install; a timer the page set earlier runs on real time and would
//   never fire during `stillAfter`, so the check would pass even when the feature is broken. `stillAfter` therefore
//   throws unless `installClock` ran for the page's context first. Installing covers every frame of the context,
//   the app iframe included.
// - After the install time still flows at the normal rate, so the rest of the spec behaves as before.
// - `stillAfter` uses `page.clock.runFor`, which fires every timer due in the window in order, chained timeouts and
//   repeating intervals included (`fastForward` would fire each due timer at most once).
// - After `runFor` it lets every frame drain its queued in-page work (one MessageChannel round trip, which is how
//   React schedules renders) before the second check, so a timer whose effect lands a task later still fails it.
// - It proves timer-driven behaviour only. A change that arrives over the network, a socket or a file watcher (a
//   frame re-running, a status flipping back after a server event) lands in real time, after the second check has
//   already passed: the check would pass vacuously. There, wait for the request itself (`page.waitForResponse`, or
//   `expect.poll` on a request count) and then assert; the clock does not help.
import type { BrowserContext, Page } from "@playwright/test";

const installed = new WeakSet<BrowserContext>();

/** Installs Playwright's fake clock for the page's context. Call it before the page loads what you will check. */
export async function installClock(page: Page, options?: Parameters<Page["clock"]["install"]>[0]): Promise<void> {
  await page.clock.install(options);
  installed.add(page.context());
}

/**
 * Asserts that `check` holds now and still holds `ms` of page time later, fast-forwarding the page clock instead of
 * sleeping. Give `check` a short timeout of its own (`toBeVisible({ timeout: 1_000 })`): it runs on real time.
 */
export async function stillAfter(page: Page, ms: number, check: () => Promise<unknown>): Promise<void> {
  if (!installed.has(page.context())) {
    throw new Error("stillAfter: call installClock(page) before the page loads (e2e/clock.ts): timers made before the install run on real time");
  }
  await check();
  await page.clock.runFor(ms);
  await settle(page);
  await check();
}

/** One MessageChannel round trip in every frame (not a timer, so the fake clock does not hold it back). */
async function settle(page: Page): Promise<void> {
  const roundTrip = () =>
    new Promise<void>((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => resolve();
      channel.port2.postMessage(0);
    });
  for (const frame of page.frames()) await frame.evaluate(roundTrip).catch(() => {}); // a frame may detach meanwhile
}
