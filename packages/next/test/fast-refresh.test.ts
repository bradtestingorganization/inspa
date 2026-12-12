// @vitest-environment happy-dom
// @vitest-environment-options {"url": "http://localhost:3000/invoices"}
import { HOT_UPDATE_EVENT as OVERLAY_HOT_UPDATE_EVENT } from "@inspa/overlay/style-sync";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fireHotUpdateOnFastRefresh, HOT_UPDATE_EVENT, watchFastRefresh } from "../src/fast-refresh.js";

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
