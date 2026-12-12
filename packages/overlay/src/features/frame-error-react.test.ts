// @vitest-environment jsdom
// @vitest-environment-options {"url": "http://localhost:5173/invoices"}
/**
 * Errors an error boundary caught, against the repo's real React 19 production build (#951, part 3): a production
 * build logs only the error, and an app's own `onCaughtError` may log nothing, so the overlay hears the boundary
 * through the DevTools hook. The hook must be on the page before React loads, as the early script puts it.
 */
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OverlayContext } from "../context.js";
import type { OverlayToUiMessage } from "../protocol.js";
import { installFrameErrorWith } from "./frame-error.js";

const HOOK = "__REACT_DEVTOOLS_GLOBAL_HOOK__";
const require = createRequire(import.meta.url);

type ReactLike = {
  createElement: (...args: unknown[]) => unknown;
  Component: new (props: unknown) => { props: { children?: unknown }; state: unknown };
};
type Client = { createRoot: (el: Element, options?: Record<string, unknown>) => { render: (el: unknown) => void; unmount: () => void } };
type Dom = { flushSync: (fn: () => void) => void };

let posted: OverlayToUiMessage[];
let dispose: (() => void) | undefined;

/** A minimal DevTools hook, as the early script makes it, then a fresh production React that talks to it. */
function loadReact(): { React: ReactLike; client: Client; dom: Dom } {
  const roots = new Set<unknown>();
  const hook = {
    renderers: new Map<number, unknown>(),
    supportsFiber: true,
    inject(renderer: unknown) {
      this.renderers.set(1, renderer);
      return 1;
    },
    getFiberRoots: () => roots,
    onScheduleFiberRoot() {},
    onCommitFiberRoot(_id: unknown, root: unknown) {
      roots.add(root);
    },
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
  };
  (globalThis as Record<string, unknown>)[HOOK] = hook;
  (window as unknown as Record<string, unknown>)[HOOK] = hook;
  for (const key of Object.keys(require.cache)) if (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(key)) delete require.cache[key];
  // `react`, `react-dom` and `react-dom/client` pick their production builds when NODE_ENV says so at load.
  const env = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    const React = require("react") as ReactLike;
    const dom = require("react-dom") as Dom;
    const client = require("react-dom/client") as Client;
    expect(Object.keys(require.cache).some((k) => k.endsWith("react-dom-client.production.js"))).toBe(true);
    return { React, client, dom };
  } finally {
    process.env.NODE_ENV = env;
  }
}

function install(): void {
  const ctx = {
    win: window,
    post: (message: OverlayToUiMessage) => posted.push(message),
    parentOrigin: "http://localhost:4400",
  } as unknown as OverlayContext;
  const feature = installFrameErrorWith(ctx, { resolve: async () => null, selfUrl: "/@inspa/overlay/" });
  dispose = () => feature.dispose?.();
}

/** A boundary that keeps what `getDerivedStateFromError` gives it: `{ error }` or only `{ hasError: true }`. */
function boundaryClass(React: ReactLike, keep: boolean) {
  class Boundary extends React.Component {
    static getDerivedStateFromError(error: unknown) {
      return keep ? { error } : { hasError: true };
    }
    constructor(props: unknown) {
      super(props);
      this.state = {};
    }
    render() {
      const s = this.state as { error?: unknown; hasError?: boolean };
      return s.error || s.hasError ? React.createElement("p", null, "Something went wrong") : this.props.children;
    }
  }
  return Boundary;
}

function thrower(message: string) {
  return function Table(): never {
    throw new TypeError(message);
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const boundaryPosts = () => posted.filter((m) => m.type === "inspa:frame-error" && (m as { via?: string }).via === "boundary");

let container: HTMLElement;
let consoleError: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  posted = [];
  container = document.createElement("div");
  document.body.append(container);
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  consoleError.mockRestore();
  container.remove();
  delete (globalThis as Record<string, unknown>)[HOOK];
  delete (window as unknown as Record<string, unknown>)[HOOK];
});

describe("error boundaries in a React 19 production build (#951)", () => {
  it("posts a catch in the first render, from the boundary's state", async () => {
    const { React, client, dom } = loadReact();
    install();
    const root = client.createRoot(container);
    const Boundary = boundaryClass(React, true);
    dom.flushSync(() => root.render(React.createElement(Boundary, null, React.createElement(thrower("items is undefined")))));
    expect(container.textContent).toBe("Something went wrong");
    await flush();
    const posts = boundaryPosts();
    expect(posts).toHaveLength(1);
    expect((posts[0] as { message: string }).message).toBe("TypeError: items is undefined");
    root.unmount();
  });

  it("posts a catch in the first render of a boundary that keeps no error, from the production log", async () => {
    const { React, client, dom } = loadReact();
    install();
    const root = client.createRoot(container);
    const Boundary = boundaryClass(React, false);
    dom.flushSync(() => root.render(React.createElement(Boundary, null, React.createElement(thrower("rows is null")))));
    await flush();
    expect(boundaryPosts().map((m) => (m as { message: string }).message)).toEqual(["TypeError: rows is null"]);
    root.unmount();
  });

  it("posts a later catch through the root's onCaughtError, and the app's own handler still runs", async () => {
    const { React, client, dom } = loadReact();
    install();
    const appHandler = vi.fn();
    const root = client.createRoot(container, { onCaughtError: appHandler });
    const Boundary = boundaryClass(React, false);
    dom.flushSync(() => root.render(React.createElement(Boundary, null, React.createElement("p", null, "fine"))));
    expect(boundaryPosts()).toHaveLength(0);
    dom.flushSync(() => root.render(React.createElement(Boundary, null, React.createElement(thrower("total is NaN")))));
    await flush();
    expect(appHandler).toHaveBeenCalledTimes(1);
    expect((appHandler.mock.calls[0]?.[0] as Error).message).toBe("total is NaN");
    expect(consoleError).not.toHaveBeenCalled();
    expect(boundaryPosts().map((m) => (m as { message: string }).message)).toEqual(["TypeError: total is NaN"]);
    root.unmount();
  });

  it("posts a first-render catch under a silent onCaughtError when the boundary keeps the error", async () => {
    const { React, client, dom } = loadReact();
    install();
    const root = client.createRoot(container, { onCaughtError: () => {} });
    const Boundary = boundaryClass(React, true);
    dom.flushSync(() => root.render(React.createElement(Boundary, null, React.createElement(thrower("user is undefined")))));
    await flush();
    expect(boundaryPosts().map((m) => (m as { message: string }).message)).toEqual(["TypeError: user is undefined"]);
    root.unmount();
  });

  it("posts nothing for a render that caught nothing, and for an app's own console.error", async () => {
    const { React, client, dom } = loadReact();
    install();
    const root = client.createRoot(container);
    console.error(new Error("fetch failed, retrying"));
    dom.flushSync(() => root.render(React.createElement(boundaryClass(React, false), null, React.createElement("p", null, "fine"))));
    await flush();
    expect(boundaryPosts()).toHaveLength(0);
    root.unmount();
  });

  it("finds a hook made just after it was installed (the runtime stamper's), before React renders", async () => {
    install();
    const { React, client, dom } = loadReact();
    await Promise.resolve();
    const root = client.createRoot(container);
    dom.flushSync(() => root.render(React.createElement(boundaryClass(React, true), null, React.createElement(thrower("plan is null")))));
    await flush();
    expect(boundaryPosts().map((m) => (m as { message: string }).message)).toEqual(["TypeError: plan is null"]);
    root.unmount();
  });

  it("puts the hook's onCommitFiberRoot back when disposed", () => {
    loadReact();
    const hook = (window as unknown as Record<string, { onCommitFiberRoot: unknown }>)[HOOK]!;
    const before = hook.onCommitFiberRoot;
    install();
    expect(hook.onCommitFiberRoot).not.toBe(before);
    dispose?.();
    dispose = undefined;
    expect(hook.onCommitFiberRoot).toBe(before);
  });
});
