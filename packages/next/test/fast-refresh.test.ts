// @vitest-environment happy-dom
// @vitest-environment-options {"url": "http://localhost:3000/invoices"}
import { installFrameErrorWith } from "@inspa/overlay/features/frame-error";
import { HOT_UPDATE_EVENT as OVERLAY_HOT_UPDATE_EVENT } from "@inspa/overlay/style-sync";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fireHotUpdateOnFastRefresh, HOT_UPDATE_EVENT, watchFastRefresh } from "../src/fast-refresh.js";

const ORIGIN = "http://localhost:3000";
type WithHelpers = Window & { $RefreshHelpers$?: unknown };

/**
 * `self.$RefreshHelpers$` as Next's client runtime sets it: each re-run React Refresh boundary calls `scheduleUpdate`
 * (read at call time), which runs `performReactRefresh` later; react-dom then re-renders synchronously (`render`).
 */
function fakeHelpers(render: () => void) {
  const helpers = {
    isReactRefreshBoundary: () => true,
    scheduleUpdate(this: unknown) {
      calls.push(this);
      queueMicrotask(render);
    },
  };
  (window as WithHelpers).$RefreshHelpers$ = helpers;
  return helpers;
}

/** What a boundary module does after a hot update re-ran it. */
const hotUpdate = () => ((window as WithHelpers).$RefreshHelpers$ as { scheduleUpdate: () => void }).scheduleUpdate();
const tick = () => new Promise((r) => setTimeout(r, 0));

let log: string[];
let calls: unknown[];
const onHot = () => log.push("hot-update");

beforeEach(() => {
  log = [];
  calls = [];
  window.addEventListener(HOT_UPDATE_EVENT, onHot);
});
afterEach(() => {
  window.removeEventListener(HOT_UPDATE_EVENT, onHot);
  delete (window as WithHelpers).$RefreshHelpers$;
});

describe("fireHotUpdateOnFastRefresh", () => {
  it("uses the overlay's event name", () => {
    expect(HOT_UPDATE_EVENT).toBe(OVERLAY_HOT_UPDATE_EVENT);
  });

  it("fires inspa:hot-update when Next schedules a Fast Refresh, before React re-renders, and the refresh runs unchanged", async () => {
    const helpers = fakeHelpers(() => log.push("render"));
    expect(fireHotUpdateOnFastRefresh(window)).toBe(true);
    hotUpdate();
    await tick();
    expect(log).toEqual(["hot-update", "render"]);
    expect(calls).toEqual([helpers]);
  });

  it("wraps once however often it is called", async () => {
    fakeHelpers(() => log.push("render"));
    fireHotUpdateOnFastRefresh(window);
    expect(fireHotUpdateOnFastRefresh(window)).toBe(true);
    hotUpdate();
    await tick();
    expect(log).toEqual(["hot-update", "render"]);
  });

  it("does nothing without Next's Fast Refresh (production, or not a Next page)", () => {
    expect(fireHotUpdateOnFastRefresh(window)).toBe(false);
    (window as WithHelpers).$RefreshHelpers$ = {};
    expect(fireHotUpdateOnFastRefresh(window)).toBe(false);
  });

  it("never stops the app's refresh, whatever the listener does", async () => {
    fakeHelpers(() => log.push("render"));
    watchFastRefresh(window, () => {
      throw new Error("listener broke");
    });
    hotUpdate();
    await tick();
    expect(log).toEqual(["render"]);
  });
});

describe("with the overlay's frame errors", () => {
  it("posts an identical throw again after a Fast Refresh, once", async () => {
    const posted: unknown[] = [];
    const ctx = { win: window, post: (message: unknown) => posted.push(message), parentOrigin: "http://localhost:4400" };
    const feature = installFrameErrorWith(ctx as never, { resolve: async () => null, selfUrl: "/@inspa/overlay/" });
    const throwOnce = () => {
      const error = new TypeError("items is undefined");
      error.stack = `TypeError: items is undefined\n    at InvoiceTable (${ORIGIN}/_next/static/chunks/app/invoices/page.js:42:13)`;
      window.dispatchEvent(
        new ErrorEvent("error", {
          error,
          message: "Uncaught TypeError: items is undefined",
          filename: `${ORIGIN}/_next/static/chunks/app/invoices/page.js`,
          lineno: 42,
          colno: 13,
        }),
      );
    };
    const flush = () => new Promise((r) => setTimeout(r, 0));
    try {
      // The new code still throws: React Refresh re-renders after scheduleUpdate, and the same error comes again.
      fakeHelpers(() => {
        throwOnce();
        throwOnce();
      });
      fireHotUpdateOnFastRefresh(window);
      throwOnce();
      await flush();
      expect(posted).toHaveLength(1);
      throwOnce();
      await flush();
      expect(posted).toHaveLength(1);
      hotUpdate();
      await flush();
      expect(posted).toHaveLength(2);
      expect(posted[1]).toMatchObject({ type: "inspa:frame-error", message: "TypeError: items is undefined" });
    } finally {
      feature.dispose?.();
    }
  });
});
