// @vitest-environment happy-dom
// @vitest-environment-options {"url": "http://localhost:5173/invoices"}
import { FrameErrorMessageSchema } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OverlayContext } from "../context.js";
import type { OverlayToUiMessage } from "../protocol.js";
import { HOT_UPDATE_EVENT } from "../style-sync.js";
import {
  appFrame,
  type FrameErrorOptions,
  installFrameErrorWith,
  LOOK_AGAIN_MS,
  MAX_FRAME_ERRORS,
  SERVER_ERROR_MS,
  SOURCE_LOOKUP_MS,
  STILL_SHOWN_MS,
  WAIT_FOR_HELLO_MAX_MS,
} from "./frame-error.js";

const ORIGIN = "http://localhost:5173";
const EDITOR = "http://localhost:4400";

let posted: Array<{ message: OverlayToUiMessage; to?: string }>;
let parentOrigin: string | null;
let dispose: (() => void) | undefined;

function install(options: FrameErrorOptions = {}): void {
  const ctx = {
    win: window,
    post: (message: OverlayToUiMessage, to?: string) => posted.push({ message, to }),
    get parentOrigin() {
      return parentOrigin;
    },
  } as unknown as OverlayContext;
  const feature = installFrameErrorWith(ctx, { resolve: async () => null, selfUrl: "/@inspa/overlay/", ...options });
  dispose = () => feature.dispose?.();
}

/** An error as the browser hands it to the window: an ErrorEvent carrying the thrown value. */
function uncaught(error: unknown, message = error instanceof Error ? `Uncaught ${error.name}: ${error.message}` : "Uncaught"): void {
  window.dispatchEvent(new ErrorEvent("error", { error, message, filename: `${ORIGIN}/src/App.tsx`, lineno: 3, colno: 9 }));
}

/** A thrown TypeError whose stack is a V8 stack in the project's code. */
function typeError(line = 42): TypeError {
  const e = new TypeError("items is undefined");
  e.stack = `TypeError: items is undefined\n    at onClick (${ORIGIN}/src/billing/InvoiceTable.tsx?t=1732850000:${line}:13)\n    at callCallback (${ORIGIN}/node_modules/.vite/deps/react-dom_client.js?v=1:3672:14)`;
  return e;
}

/** What was posted of errors: a page with nothing to show says that first (`inspa:frame-gone`). */
const errors = () => posted.filter((p) => p.message.type !== "inspa:frame-gone");

const flush = () => new Promise((r) => setTimeout(r, 0));

/** Makes the page look framed (a parent window that is not itself) until the returned function is called. */
function framed(): () => void {
  const parent = {};
  Object.defineProperty(window, "parent", { configurable: true, get: () => parent });
  return () => {
    delete (window as { parent?: unknown }).parent;
    if (window.parent !== window) Object.defineProperty(window, "parent", { configurable: true, get: () => window });
  };
}

beforeEach(() => {
  posted = [];
  parentOrigin = EDITOR;
  document.body.textContent = "";
  vi.useRealTimers();
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  vi.useRealTimers();
});

describe("the page crashed (FR-8, #442)", () => {
  it("posts nothing for an error the page survives, and says when a crashed page shows its screen again", async () => {
    vi.useFakeTimers();
    const unframe = framed();
    install();
    document.body.textContent = "Save";
    uncaught(typeError());
    await vi.advanceTimersByTimeAsync(STILL_SHOWN_MS + 1);
    expect(posted).toEqual([]);
    document.body.textContent = "";
    uncaught(typeError());
    await vi.advanceTimersByTimeAsync(SOURCE_LOOKUP_MS + STILL_SHOWN_MS);
    expect(posted.map((p) => p.message.type)).toEqual(["inspa:frame-gone", "inspa:frame-error"]);
    document.body.textContent = "Invoices";
    await vi.advanceTimersByTimeAsync(STILL_SHOWN_MS + 1);
    expect(posted.map((p) => p.message.type)).toEqual(["inspa:frame-gone", "inspa:frame-error", "inspa:frame-shown"]);
    unframe();
  });

  it("reads what Next's older error document says was thrown (a middleware's error)", async () => {
    vi.useFakeTimers();
    const unframe = framed();
    const nav = vi.spyOn(performance, "getEntriesByType").mockReturnValue([{ type: "navigate", responseStatus: 500 }] as never);
    const data = { page: "/_error", err: { name: "Error", message: "Sign-in keys are missing", stack: "at middleware" } };
    document.body.innerHTML = `<div id="__next"></div><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script>`;
    try {
      install({ reload: vi.fn(), askAgain: async () => false });
      await vi.advanceTimersByTimeAsync(SERVER_ERROR_MS + STILL_SHOWN_MS);
      expect(posted.map((p) => p.message)).toMatchObject([
        { type: "inspa:frame-gone" },
        { type: "inspa:frame-error", message: "Sign-in keys are missing", stack: "at middleware" },
      ]);
    } finally {
      nav.mockRestore();
      unframe();
    }
  });

  it("tells the server's error page as a crash, with what Next says was thrown, and not once Next drew the page after all", async () => {
    vi.useFakeTimers();
    const unframe = framed();
    const nav = vi.spyOn(performance, "getEntriesByType").mockReturnValue([{ type: "navigate", responseStatus: 500 }] as never);
    document.documentElement.id = "__next_error__";
    document.body.innerHTML = `This page couldn't load<template data-next-error-message="items is undefined" data-next-error-stack="at Page"></template>`;
    let fine = false;
    const reload = vi.fn();
    const options = { reload, askAgain: async () => fine };
    try {
      install(options);
      await vi.advanceTimersByTimeAsync(SERVER_ERROR_MS + STILL_SHOWN_MS * 2);
      expect(posted.map((p) => p.message)).toMatchObject([
        { type: "inspa:frame-gone" },
        { type: "inspa:frame-error", message: "items is undefined", stack: "at Page" },
      ]);
      expect(reload).not.toHaveBeenCalled();
      fine = true;
      await vi.advanceTimersByTimeAsync(LOOK_AGAIN_MS * 4);
      expect(reload).toHaveBeenCalledTimes(1);
      dispose?.();
      posted = [];
      install(options);
      document.documentElement.id = "";
      await vi.advanceTimersByTimeAsync(SERVER_ERROR_MS * 2);
      expect(errors()).toEqual([]);
    } finally {
      document.documentElement.id = "";
      nav.mockRestore();
      unframe();
    }
  });

  it("posts one inspa:frame-error for a TypeError thrown in a click handler", async () => {
    install();
    const button = document.createElement("button");
    button.addEventListener("click", () => {
      throw typeError();
    });
    document.body.append(button);
    // A browser reports a listener's exception on the window as an ErrorEvent. happy-dom rethrows it from click()
    // instead, so when nothing reached the window the ErrorEvent a browser would fire stands in for it.
    const routed = vi.fn();
    window.addEventListener("error", routed, { once: true });
    try {
      button.click();
    } catch {
      // happy-dom rethrows the listener's exception from click() instead of reporting it on the window.
    }
    if (!routed.mock.calls.length) uncaught(typeError());
    await flush();
    expect(posted).toHaveLength(1);
    const { message, to } = posted[0]!;
    expect(to).toBe(EDITOR);
    expect(FrameErrorMessageSchema.parse(message)).toEqual(message);
    expect(message).toMatchObject({ type: "inspa:frame-error", message: "TypeError: items is undefined", via: "error" });
    expect((message as { stack: string }).stack).toContain("InvoiceTable.tsx");
  });

  it("posts two identical throws from the same place once", async () => {
    install();
    uncaught(typeError());
    uncaught(typeError());
    await flush();
    expect(posted).toHaveLength(1);
    // The same message from another line is another error.
    uncaught(typeError(57));
    await flush();
    expect(posted).toHaveLength(2);
  });

  it("posts the same error again after a hot update, once", async () => {
    install();
    uncaught(typeError());
    await flush();
    expect(posted).toHaveLength(1);
    // The updated code throws the same error from the same place: news, since the daemon may have cleared the crash.
    window.dispatchEvent(new Event(HOT_UPDATE_EVENT));
    uncaught(typeError());
    uncaught(typeError());
    await flush();
    expect(posted).toHaveLength(2);
    expect(posted[1]!.message).toMatchObject({ type: "inspa:frame-error", message: "TypeError: items is undefined" });
  });

  it("adds the file and line the resolver found, from the project's first frame", async () => {
    const resolve = vi.fn(async () => ({ file: "src/billing/InvoiceTable.tsx", line: 42, column: 13 }));
    install({ resolve });
    uncaught(typeError());
    await flush();
    expect(resolve).toHaveBeenCalledWith({ url: `${ORIGIN}/src/billing/InvoiceTable.tsx?t=1732850000`, line: 42, column: 13 });
    expect(posted[0]!.message).toMatchObject({ source: { file: "src/billing/InvoiceTable.tsx", line: 42, column: 13 } });
  });

  it("posts without a source when the lookup is too slow or fails", async () => {
    vi.useFakeTimers();
    install({ resolve: () => new Promise(() => {}) });
    uncaught(typeError());
    expect(posted).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(SOURCE_LOOKUP_MS);
    expect(posted).toHaveLength(1);
    expect(posted[0]!.message).not.toHaveProperty("source");
    vi.useRealTimers();
    dispose?.();
    posted = [];
    install({ resolve: async () => Promise.reject(new Error("no map")) });
    uncaught(typeError());
    await flush();
    expect(posted).toHaveLength(1);
    expect(posted[0]!.message).not.toHaveProperty("source");
  });

  it("reports an unhandled rejection, also of a value that is not an Error", async () => {
    install();
    const rejection = (reason: unknown) => {
      const e = new Event("unhandledrejection") as Event & { reason: unknown };
      e.reason = reason;
      window.dispatchEvent(e);
    };
    rejection("session expired");
    rejection({ code: 401 });
    rejection(new RangeError("page out of range"));
    await flush();
    expect(posted.map((p) => (p.message as { message: string }).message)).toEqual(["session expired", '{"code":401}', "RangeError: page out of range"]);
    for (const p of posted) {
      expect(p.message).toMatchObject({ via: "rejection" });
      expect(FrameErrorMessageSchema.safeParse(p.message).success).toBe(true);
    }
  });

  it("leaves out noise: ResizeObserver loops, muted cross-origin errors, the overlay's own errors", async () => {
    install();
    window.dispatchEvent(new ErrorEvent("error", { message: "ResizeObserver loop completed with undelivered notifications." }));
    window.dispatchEvent(new ErrorEvent("error", { message: "Script error." }));
    const own = new Error("overlay broke");
    own.stack = `Error: overlay broke\n    at render (${ORIGIN}/node_modules/@inspa/overlay/dist/client.js:10:5)`;
    uncaught(own);
    await flush();
    expect(posted).toHaveLength(0);
  });

  it("waits for the editor's hello before posting, and posts to that origin only", async () => {
    vi.useFakeTimers();
    parentOrigin = null;
    const unframe = framed();
    try {
      install();
      uncaught(typeError());
      await vi.advanceTimersByTimeAsync(1000);
      expect(posted).toHaveLength(0);
      parentOrigin = EDITOR;
      await vi.advanceTimersByTimeAsync(300);
      expect(errors()).toHaveLength(1);
      expect(errors()[0]!.to).toBe(EDITOR);
    } finally {
      unframe();
    }
  });

  it("stops waiting for a hello after WAIT_FOR_HELLO_MAX_MS and drops what waited", async () => {
    vi.useFakeTimers();
    parentOrigin = null;
    const unframe = framed();
    try {
      install();
      uncaught(typeError());
      await vi.advanceTimersByTimeAsync(WAIT_FOR_HELLO_MAX_MS + 500);
      expect(vi.getTimerCount()).toBe(0);
      // A hello long after: nothing old goes, and a new error does not start the wait again.
      parentOrigin = EDITOR;
      await vi.advanceTimersByTimeAsync(1000);
      expect(posted).toHaveLength(0);
    } finally {
      unframe();
    }
  });

  it("keeps nothing and polls for nothing in a page that is not in a frame", async () => {
    vi.useFakeTimers();
    parentOrigin = null;
    expect(window.parent).toBe(window);
    install();
    uncaught(typeError());
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
    parentOrigin = EDITOR;
    await vi.advanceTimersByTimeAsync(1000);
    expect(posted).toHaveLength(0);
  });

  it("posts at most MAX_FRAME_ERRORS distinct errors per load and cuts long messages", async () => {
    install();
    for (let i = 0; i < MAX_FRAME_ERRORS + 5; i++) uncaught(new Error(`boom ${i} ${"x".repeat(3000)}`));
    await flush();
    expect(posted).toHaveLength(MAX_FRAME_ERRORS);
    for (const p of posted) expect(FrameErrorMessageSchema.safeParse(p.message).success).toBe(true);
  });

  it("stops listening when disposed", async () => {
    install();
    dispose?.();
    uncaught(typeError());
    await flush();
    expect(posted).toHaveLength(0);
  });
});

describe("errors a React error boundary caught (FR-8, #442)", () => {
  /** What react-dom 19.3.1's development `defaultOnCaughtError` logs for an error its boundary caught. */
  const reactCaught = (error: unknown) =>
    console.error(
      "%o\n\n%s\n\n%s\n",
      error,
      "The above error occurred in the <InvoiceTable> component.",
      "React will try to recreate this component tree from scratch using the error boundary you provided, ErrorBoundary.",
    );
  let logged: unknown[][];
  let realError: typeof console.error;
  beforeEach(() => {
    logged = [];
    realError = console.error;
    console.error = (...args: unknown[]) => {
      logged.push(args);
    };
  });
  afterEach(() => {
    dispose?.();
    dispose = undefined;
    console.error = realError;
  });

  it("posts one inspa:frame-error via boundary, and the log still reaches the console", async () => {
    const resolve = vi.fn(async () => ({ file: "src/billing/InvoiceTable.tsx", line: 42, column: 13 }));
    install({ resolve });
    reactCaught(typeError());
    reactCaught(typeError());
    await flush();
    expect(logged).toHaveLength(2);
    expect(posted).toHaveLength(1);
    expect(posted[0]!.to).toBe(EDITOR);
    expect(posted[0]!.message).toMatchObject({
      type: "inspa:frame-error",
      message: "TypeError: items is undefined",
      via: "boundary",
      source: { file: "src/billing/InvoiceTable.tsx", line: 42 },
    });
    expect(FrameErrorMessageSchema.safeParse(posted[0]!.message).success).toBe(true);
  });

  it("posts the same boundary error again after a hot update, once", async () => {
    install();
    reactCaught(typeError());
    await flush();
    expect(posted).toHaveLength(1);
    window.dispatchEvent(new Event(HOT_UPDATE_EVENT));
    reactCaught(typeError());
    reactCaught(typeError());
    await flush();
    expect(posted).toHaveLength(2);
    expect(posted[1]!.message).toMatchObject({ type: "inspa:frame-error", via: "boundary" });
  });

  it("loads the page again when a hot update leaves it crashed, and tells only a crash that comes back", async () => {
    const unframe = framed();
    const reload = vi.fn();
    install({ reload });
    window.dispatchEvent(new Event(HOT_UPDATE_EVENT));
    reactCaught(typeError());
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(posted.map((p) => p.message)).toEqual([{ type: "inspa:frame-gone", version: 1, afterUpdate: true }]);
    // The page that load makes.
    dispose?.();
    install({ reload });
    reactCaught(typeError());
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(errors().map((p) => p.message.type)).toEqual(["inspa:frame-error"]);
    unframe();
  });

  it("loads the page again when one of its scripts never came, and tells it if that load fails the same way", async () => {
    const unframe = framed();
    const reload = vi.fn();
    const timedOut = () => Object.assign(new Error("Loading chunk app/layout failed.\n(timeout: http://x/layout.js)"), { name: "ChunkLoadError" });
    const type = vi.spyOn(performance, "getEntriesByType").mockReturnValue([{ type: "navigate" }] as never);
    install({ reload });
    reactCaught(timedOut());
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(errors()).toEqual([]);
    dispose?.();
    type.mockReturnValue([{ type: "reload" }] as never);
    install({ reload });
    reactCaught(timedOut());
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(errors()).toHaveLength(1);
    type.mockRestore();
    unframe();
  });

  it("posts once when the window already reported the same error (React 18 in development)", async () => {
    install();
    uncaught(typeError());
    // React 18's line carries no error object, and the same error again from the same place is not news.
    console.error(
      "The above error occurred in the <InvoiceTable> component:\n\n    at InvoiceTable\n\nReact will try to recreate this component tree from scratch using the error boundary you provided, ErrorBoundary.",
    );
    reactCaught(typeError());
    await flush();
    expect(errors()).toHaveLength(1);
    expect(errors()[0]!.message).toMatchObject({ via: "error" });
  });

  it("leaves the app's own console.error calls alone", async () => {
    install();
    console.error(typeError());
    console.error("Failed to load invoices", new Error("network"));
    await flush();
    expect(posted).toHaveLength(0);
    expect(logged).toHaveLength(2);
  });

  it("puts console.error back when disposed, and keeps a later replacement", async () => {
    const before = console.error;
    install();
    expect(console.error).not.toBe(before);
    dispose?.();
    dispose = undefined;
    expect(console.error).toBe(before);

    install();
    const later = vi.fn();
    console.error = later;
    dispose?.();
    dispose = undefined;
    expect(console.error).toBe(later);
    reactCaught(typeError());
    await flush();
    expect(posted).toHaveLength(0);
  });

  it("never throws out of console.error, even when the error cannot be read", async () => {
    install();
    const hostile = {
      get message(): string {
        throw new Error("no");
      },
      stack: "",
    };
    expect(() => reactCaught(hostile)).not.toThrow();
    expect(logged).toHaveLength(1);
  });
});

describe("appFrame", () => {
  it("skips dependencies and other origins, in V8 and Firefox stacks", () => {
    const v8 = `Error: x\n    at a (https://cdn.example/lib.js:1:1)\n    at b (${ORIGIN}/node_modules/.vite/deps/react.js:2:2)\n    at C (${ORIGIN}/src/C.tsx:7:3)`;
    expect(appFrame(v8, ORIGIN)).toEqual({ url: `${ORIGIN}/src/C.tsx`, line: 7, column: 3 });
    const ff = `b@${ORIGIN}/@vite/client:1:1\nC@${ORIGIN}/src/C.tsx:8:4`;
    expect(appFrame(ff, ORIGIN)).toEqual({ url: `${ORIGIN}/src/C.tsx`, line: 8, column: 4 });
    expect(appFrame("Error: x", ORIGIN)).toBeNull();
  });
});
