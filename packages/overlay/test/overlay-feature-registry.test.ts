// @vitest-environment happy-dom
// A self-contained overlay feature is one module plus one line in src/features/index.ts:
// installOverlay() installs every installer exported there with the shared context, routes its
// messages, draws it on every overlay frame and disposes it. Here that file is swapped for a
// registry with one made-up feature.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { OverlayContext } from "../src/context.js";
import type { OverlayFeature } from "../src/features.js";

const probe = vi.hoisted(() => ({
  ctx: null as unknown,
  messages: [] as Array<{ data: unknown; origin: string }>,
  renders: 0,
  disposed: 0,
  /** Also claim a message type a built-in feature handles. */
  clash: false,
}));

vi.mock("../src/features/index.js", () => ({
  installProbe: (ctx: OverlayContext): OverlayFeature => {
    probe.ctx = ctx;
    return {
      onMessage: {
        // A type no built-in feature handles (the requests module listens for it on its own).
        "inspa:request-hold": (data, e) => void probe.messages.push({ data, origin: e.origin }),
        ...(probe.clash ? { "inspa:grid": () => {} } : {}),
      },
      render: () => void probe.renders++,
      dispose: () => void probe.disposed++,
    };
  },
}));

import type { OverlayHandle } from "../src/client.js";

// This file runs in the `packages` vitest project, where the files of one worker share a module
// registry (`isolate: false`). So the overlay is loaded here, after a reset, or a copy another file
// loaded earlier (with the real registry) would be used; and the mock is taken out again at the
// end, or the files after this one would get the made-up registry (#1546).
let installOverlay: typeof import("../src/client.js").installOverlay;
beforeAll(async () => {
  vi.resetModules();
  ({ installOverlay } = await import("../src/client.js"));
});
afterAll(() => {
  vi.doUnmock("../src/features/index.js");
  vi.resetModules();
});

/**
 * An install that throws half-way cannot be destroyed: its listeners, observers, timers and layer
 * would stay in this worker's window, which the test files that run after this one share. This
 * records what is added from now on and returns the function that takes it all out again.
 */
function recordInstall(): () => void {
  const undo: Array<() => void> = [];
  const restore: Array<() => void> = [];
  for (const target of [window, document] as EventTarget[]) {
    const add = target.addEventListener;
    target.addEventListener = function (this: EventTarget, ...args: Parameters<EventTarget["addEventListener"]>) {
      undo.push(() => target.removeEventListener(...args));
      return add.apply(this, args);
    };
    restore.push(() => void (target.addEventListener = add));
  }
  const globals = globalThis as unknown as Record<string, unknown>;
  const RealObserver = globals.MutationObserver as typeof MutationObserver;
  globals.MutationObserver = class extends RealObserver {
    constructor(callback: MutationCallback) {
      super(callback);
      undo.push(() => this.disconnect());
    }
  };
  restore.push(() => void (globals.MutationObserver = RealObserver));
  for (const [set, clear] of [
    ["setTimeout", "clearTimeout"],
    ["setInterval", "clearInterval"],
  ] as const) {
    const real = globals[set] as (...args: unknown[]) => unknown;
    globals[set] = (...args: unknown[]) => {
      const id = real(...args);
      undo.push(() => (globals[clear] as (id: unknown) => void)(id));
      return id;
    };
    restore.push(() => void (globals[set] = real));
  }
  const before = new Set(document.querySelectorAll("[data-inspa-overlay]"));
  // The overlay's kit and motion sheets are adopted before a feature throws (../src/sheets.ts); left adopted, the
  // next file's overlay-kit.test.ts found two foreign sheets ahead of its own (#322).
  const sheets = document.adoptedStyleSheets;
  return () => {
    for (const fn of [...restore, ...undo]) fn();
    for (const el of document.querySelectorAll("[data-inspa-overlay]")) if (!before.has(el)) el.remove();
    document.adoptedStyleSheets = sheets;
  };
}

describe("overlay feature registry: a feature from features/index.ts", () => {
  let overlay: OverlayHandle | undefined;
  const fromParent = (data: object, origin = "http://ui.test") =>
    window.dispatchEvent(new MessageEvent("message", { data: { version: 1, ...data }, source: window.parent, origin }));

  afterEach(() => {
    overlay?.destroy();
    overlay = undefined;
    (window as unknown as { __INSPA_OVERLAY__?: unknown }).__INSPA_OVERLAY__ = undefined;
    Object.assign(probe, { ctx: null, messages: [], renders: 0, disposed: 0, clash: false });
  });

  it("is installed with the shared context, gets its messages, is drawn each frame and disposed", async () => {
    document.body.innerHTML = `<main data-inspa-src="src/App.tsx:1:1" data-inspa-component="App">Hi</main>`;
    overlay = installOverlay({ post: () => {}, storage: null });
    const ctx = probe.ctx as OverlayContext;
    expect(ctx.win).toBe(window);
    expect(ctx.doc).toBe(document);
    expect(ctx.layer.hasAttribute("data-inspa-overlay")).toBe(true);

    // The context reads the overlay's live state, and its actions are the overlay's own.
    expect(ctx.selected).toBeNull();
    ctx.select(document.querySelector("main"));
    expect(overlay.selected).toBe(document.querySelector("main"));
    expect(ctx.selected).toBe(overlay.selected);
    expect(ctx.mode).toBe("off");
    fromParent({ type: "inspa:mode", mode: "design" });
    expect(ctx.mode).toBe("design");
    expect(ctx.parentOrigin).toBeNull();
    fromParent({ type: "inspa:hello" });
    expect(ctx.parentOrigin).toBe("http://ui.test");

    fromParent({ type: "inspa:request-hold", hold: [] });
    expect(probe.messages).toHaveLength(1);
    expect(probe.messages[0]!.origin).toBe("http://ui.test");
    expect(probe.messages[0]!.data).toMatchObject({ type: "inspa:request-hold" });

    const before = probe.renders;
    ctx.schedule();
    await vi.waitFor(() => expect(probe.renders).toBeGreaterThan(before), { timeout: 5000, interval: 10 });

    expect(probe.disposed).toBe(0);
    overlay.destroy();
    overlay = undefined;
    expect(probe.disposed).toBe(1);
  });

  it("does not get messages from anyone but the parent, or of another protocol version", () => {
    overlay = installOverlay({ post: () => {}, storage: null });
    window.dispatchEvent(new MessageEvent("message", { data: { version: 1, type: "inspa:request-hold" }, source: null }));
    window.dispatchEvent(new MessageEvent("message", { data: { version: 99, type: "inspa:request-hold" }, source: window.parent }));
    expect(probe.messages).toHaveLength(0);
  });

  it("only gets the messages a presenting overlay still answers", () => {
    overlay = installOverlay({ post: () => {}, storage: null });
    fromParent({ type: "inspa:present", on: true });
    fromParent({ type: "inspa:request-hold", hold: [] }); // on the present-mode allow list
    expect(probe.messages).toHaveLength(1);
    fromParent({ type: "inspa:mode", mode: "edit" }); // not on it: dropped before any feature sees it
    expect(overlay.overlayMode).toBe("off");
    fromParent({ type: "inspa:present", on: false });
    fromParent({ type: "inspa:mode", mode: "edit" });
    expect(overlay.overlayMode).toBe("edit");
  });

  it("throws at install when it handles a message type a built-in feature already handles", () => {
    probe.clash = true;
    const undo = recordInstall();
    try {
      expect(() => installOverlay({ post: () => {}, storage: null })).toThrow(/two features handle "inspa:grid"/);
    } finally {
      undo();
    }
  });
});
