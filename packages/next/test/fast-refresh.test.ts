// @vitest-environment happy-dom
// @vitest-environment-options {"url": "http://localhost:3000/invoices"}
import { installFrameErrorWith } from "@inspa/overlay/features/frame-error";
import { HOT_UPDATE_EVENT as OVERLAY_HOT_UPDATE_EVENT } from "@inspa/overlay/style-sync";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fireHotUpdateOnFastRefresh, HOT_UPDATE_EVENT, watchFastRefresh } from "../src/fast-refresh.js";

const ORIGIN = "http://localhost:3000";
type Hooked = Window & { __REACT_DEVTOOLS_GLOBAL_HOOK__?: unknown };

/**
 * A devtools hook as React Refresh leaves it in a Next page: `renderers` holds react-dom's internals, whose
 * `scheduleRefresh` re-renders synchronously, and `inject` registers a renderer loaded later.
 */
function fakeHook(scheduleRefresh: (root: unknown, update: unknown) => unknown) {
  const renderers = new Map<number, { scheduleRefresh: typeof scheduleRefresh; setRefreshHandler: () => void }>();
  renderers.set(1, { scheduleRefresh, setRefreshHandler: () => {} });
  const hook = {
    renderers,
    inject(internals: { scheduleRefresh: typeof scheduleRefresh; setRefreshHandler: () => void }) {
      const id = renderers.size + 1;
      renderers.set(id, internals);
      return id;
    },
  };
  (window as Hooked).__REACT_DEVTOOLS_GLOBAL_HOOK__ = hook;
  return hook;
}

/** What React Refresh's performReactRefresh does: call each renderer's scheduleRefresh, read at call time. */
function performReactRefresh(hook: ReturnType<typeof fakeHook>): void {
  for (const helpers of hook.renderers.values()) helpers.scheduleRefresh({ root: true }, { updatedFamilies: new Set(), staleFamilies: new Set() });
}

let log: string[];
const onHot = () => log.push("hot-update");

beforeEach(() => {
  log = [];
  window.addEventListener(HOT_UPDATE_EVENT, onHot);
});
afterEach(() => {
  window.removeEventListener(HOT_UPDATE_EVENT, onHot);
  delete (window as Hooked).__REACT_DEVTOOLS_GLOBAL_HOOK__;
});

describe("fireHotUpdateOnFastRefresh", () => {
  it("uses the overlay's event name", () => {
    expect(HOT_UPDATE_EVENT).toBe(OVERLAY_HOT_UPDATE_EVENT);
  });

  it("fires inspa:hot-update before React re-renders, and the refresh runs unchanged", () => {
    const calls: unknown[][] = [];
    const hook = fakeHook(function (this: unknown, ...args: unknown[]) {
      log.push("render");
      calls.push([this, ...args]);
      return "done";
    });
    const internals = hook.renderers.get(1)!;
    expect(fireHotUpdateOnFastRefresh(window)).toBe(true);
    const root = { root: 1 };
    const update = { updatedFamilies: new Set(), staleFamilies: new Set() };
    expect(internals.scheduleRefresh(root, update)).toBe("done");
    expect(log).toEqual(["hot-update", "render"]);
    expect(calls).toEqual([[internals, root, update]]);
  });

  it("hears a renderer injected later, and wraps once however often it is called", () => {
    const hook = fakeHook(() => log.push("render 1"));
    fireHotUpdateOnFastRefresh(window);
    fireHotUpdateOnFastRefresh(window);
    hook.inject({ scheduleRefresh: () => log.push("render 2"), setRefreshHandler: () => {} });
    performReactRefresh(hook);
    expect(log).toEqual(["hot-update", "render 1", "hot-update", "render 2"]);
  });

  it("does nothing without the devtools hook (production, no React Refresh)", () => {
    expect(fireHotUpdateOnFastRefresh(window)).toBe(false);
  });

  it("never stops the app's refresh, whatever the listener does", () => {
    const hook = fakeHook(() => log.push("render"));
    watchFastRefresh(window, () => {
      throw new Error("listener broke");
    });
    performReactRefresh(hook);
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
      window.dispatchEvent(new ErrorEvent("error", { error, message: "Uncaught TypeError: items is undefined", filename: `${ORIGIN}/_next/static/chunks/app/invoices/page.js`, lineno: 42, colno: 13 }));
    };
    const flush = () => new Promise((r) => setTimeout(r, 0));
    try {
      // The new code still throws: react-dom's scheduleRefresh re-renders synchronously, so the throw is inside it.
      const hook = fakeHook(() => {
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
      performReactRefresh(hook);
      await flush();
      expect(posted).toHaveLength(2);
      expect(posted[1]).toMatchObject({ type: "inspa:frame-error", message: "TypeError: items is undefined" });
    } finally {
      feature.dispose?.();
    }
  });
});
