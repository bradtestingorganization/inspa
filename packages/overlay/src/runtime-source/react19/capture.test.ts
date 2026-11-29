// @vitest-environment jsdom
/**
 * The React 19 capture (#1422) against the repo's real React 19 development build, in jsdom.
 * Each test loads a fresh React (../test/react19.mjs) after the capture is in, as the proxy's
 * early script is in a page before the app's first module.
 */
import vm from "node:vm";
import { afterEach, describe, expect, it } from "vitest";
import { loadReact19 } from "../test/react19.mjs";
import { installCapture, type Capture } from "./capture.js";
import { frameOfStack } from "./stack.js";

type Props = Record<string, unknown>;
type JsxDEV = (
  type: unknown,
  props: Props,
  key?: string,
  isStatic?: boolean,
  source?: unknown,
  self?: unknown,
) => { props: Props; _debugStack?: { stack: string } };
interface FakeWindow {
  __INSPA_R19__?: Capture;
  __REACT_DEVTOOLS_GLOBAL_HOOK__?: { renderers: Map<number, unknown>; inject(renderer: unknown): number };
}

const HOOK = "__REACT_DEVTOOLS_GLOBAL_HOOK__";
const containers: HTMLElement[] = [];
const cleanups: (() => void)[] = [];

/** A page with the capture installed before React loads, and `jsxDEV` wrapped as the proxy's module does it. */
function page(options: { capture?: boolean } = {}) {
  const win: FakeWindow = {};
  const capture = options.capture === false ? null : installCapture(win as unknown as Window);
  const lib = loadReact19(win[HOOK]);
  capture?.wrap(lib.runtime, "vite");
  const container = document.createElement("div");
  document.body.append(container);
  containers.push(container);
  const root = lib.client.createRoot(container);
  cleanups.push(() => lib.ReactDOM.flushSync(() => root.unmount()));
  const render = (element: unknown) => lib.ReactDOM.flushSync(() => root.render(element));
  return { win, capture, lib, container, render, jsxDEV: lib.runtime.jsxDEV as JsxDEV };
}

const propsOf = (el: Element): Props => {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"))!;
  return (el as unknown as Record<string, Props>)[key]!;
};
const fiberOf = (el: Element) => {
  const key = Object.keys(el).find((k) => k.startsWith("__reactFiber$"))!;
  return (el as unknown as Record<string, { _debugStack?: { stack: string } }>)[key]!;
};

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  for (const container of containers.splice(0)) container.remove();
});

describe("installCapture", () => {
  it("is one self-contained function: its source text runs in an empty context", () => {
    const win: FakeWindow = {};
    const api = vm.runInNewContext(`(${installCapture.toString()})(win)`, { win }) as Capture;
    expect(Object.keys(api).sort()).toEqual(expect.arrayContaining(["lookup", "via", "wrap"]));
    expect(win.__INSPA_R19__).toBe(api);
    expect(api.via).toBeNull();
    expect(typeof win[HOOK]?.inject).toBe("function");
    expect((win[HOOK] as unknown as { getFiberRoots(id: number): Set<unknown> }).getFiberRoots(1).size).toBe(0);

    // It works there too: wrap a runtime, make an element, look it up by its props.
    const runtime = { jsxDEV: (type: unknown, config: Props) => ({ type, props: config }) };
    expect(api.wrap(runtime, "vite")).toBe(runtime);
    expect(api.via).toBe("vite");
    const props = { id: "a" };
    const source = { fileName: "/app/src/A.tsx", lineNumber: 3, columnNumber: 5 };
    const element = (runtime.jsxDEV as unknown as JsxDEV)("div", props, undefined, false, source);
    expect(api.lookup(props)).toMatchObject({ source, element, epoch: 0 });
    expect(api.lookup(props)!.element).toBe(element);
    expect(api.lookup({ id: "a" })).toBeUndefined();
    for (const notProps of [null, undefined, "x", 1]) expect(api.lookup(notProps)).toBeUndefined();
  });

  it("installs once per window, wraps a runtime once, and leaves an existing hook in place", () => {
    const seen: unknown[] = [];
    const theirs = {
      renderers: new Map<number, unknown>(),
      supportsFiber: true,
      inject: (renderer: unknown) => (seen.push(renderer), 7),
      onCommitFiberRoot() {},
    };
    const win = { [HOOK]: theirs } as unknown as FakeWindow;
    const api = installCapture(win as unknown as Window);
    expect(installCapture(win as unknown as Window)).toBe(api);
    expect(win[HOOK]).toBe(theirs);
    // The hook that was there still gets every renderer, and its answer is passed back.
    const renderer = { currentDispatcherRef: { recentlyCreatedOwnerStacks: 5 } };
    expect(win[HOOK]!.inject(renderer)).toBe(7);
    expect(seen).toEqual([renderer]);
    // Nothing is wrapped yet: React's counter counts as it does without Inspa, so its cap holds.
    expect(renderer.currentDispatcherRef.recentlyCreatedOwnerStacks).toBe(5);
    renderer.currentDispatcherRef.recentlyCreatedOwnerStacks++;
    expect(renderer.currentDispatcherRef.recentlyCreatedOwnerStacks).toBe(6);
    expect(api.capLifted).toBe(false);

    const runtime = { jsxDEV: (type: unknown, config: Props) => ({ type, props: config }) };
    api.wrap(runtime, "vite");
    // A runtime is wrapped: the counter reads 0 whatever React writes to it.
    expect(api.capLifted).toBe(true);
    expect(renderer.currentDispatcherRef.recentlyCreatedOwnerStacks).toBe(0);
    renderer.currentDispatcherRef.recentlyCreatedOwnerStacks++;
    renderer.currentDispatcherRef.recentlyCreatedOwnerStacks = 20_000;
    expect(renderer.currentDispatcherRef.recentlyCreatedOwnerStacks).toBe(0);
    const wrapped = runtime.jsxDEV;
    api.wrap(runtime, "again");
    expect(runtime.jsxDEV).toBe(wrapped);
    expect(api.via).toBe("vite");
  });

  it("its hook answers getFiberRoots with each renderer's mounted roots, as the DevTools hook does (#622)", () => {
    const { win, lib, container, render } = page();
    const hook = win[HOOK] as unknown as { renderers: Map<number, unknown>; getFiberRoots(id: number): Set<{ containerInfo?: unknown }> };
    render(lib.React.createElement("p", null, "hi"));
    // What react-router-devtools does on every navigation (epic-stack): walk the renderers, ask each for its roots.
    const ids = [...hook.renderers.keys()];
    expect(ids).toHaveLength(1);
    const roots = hook.getFiberRoots(ids[0]!);
    expect([...roots].map((root) => root.containerInfo)).toEqual([container]);
    expect(hook.getFiberRoots(ids[0]!)).toBe(roots);
    // A second root of the same renderer is listed beside the first, and leaves when it unmounts.
    const other = document.createElement("div");
    document.body.append(other);
    containers.push(other);
    const second = lib.client.createRoot(other);
    lib.ReactDOM.flushSync(() => second.render(lib.React.createElement("p", null, "there")));
    expect([...roots].map((root) => root.containerInfo)).toEqual([container, other]);
    lib.ReactDOM.flushSync(() => second.unmount());
    expect([...roots].map((root) => root.containerInfo)).toEqual([container]);
    expect(hook.getFiberRoots(99).size).toBe(0);
    // Roots of another shape are never listed, and never throw.
    const onCommit = (win[HOOK] as unknown as { onCommitFiberRoot(id: number, root: unknown): void }).onCommitFiberRoot;
    for (const odd of [null, undefined, 3, {}, { current: null }]) expect(() => onCommit(ids[0]!, odd)).not.toThrow();
    expect(roots.size).toBe(1);
  });

  it("never throws on a runtime, a renderer or a window of another shape", () => {
    const api = installCapture({} as Window);
    for (const runtime of [null, undefined, 3, {}, { jsxDEV: "no" }, Object.freeze({ jsxDEV: () => null })]) expect(api.wrap(runtime, "vite")).toBe(runtime);
    expect(api.via).toBeNull();
    // An element that is not an object, or has no props, passes through uncaptured.
    const odd = { jsxDEV: (type: unknown) => (type === "null" ? null : type === "string" ? "text" : { type }) };
    api.wrap(odd, "vite");
    expect(odd.jsxDEV("null")).toBeNull();
    expect(odd.jsxDEV("string")).toBe("text");
    expect(odd.jsxDEV("bare")).toEqual({ type: "bare" });
    const win = {} as FakeWindow;
    installCapture(win as unknown as Window);
    for (const renderer of [null, undefined, {}, { currentDispatcherRef: null }, { currentDispatcherRef: Object.freeze({ recentlyCreatedOwnerStacks: 0 }) }]) {
      expect(() => win[HOOK]!.inject(renderer)).not.toThrow();
    }
    expect(() => installCapture(Object.freeze({}) as Window)).not.toThrow();
  });
});

describe("with the real React 19 development build", () => {
  it("keeps the source argument and the element of every jsxDEV call, under the props React puts on the DOM node", () => {
    const { capture, lib, render, container, jsxDEV } = page();
    expect(Number.parseInt(lib.React.version, 10)).toBe(19);
    expect(capture!.via).toBe("vite");
    expect(capture!.capLifted).toBe(true);
    const source = { fileName: "/app/src/App.tsx", lineNumber: 7, columnNumber: 7 };
    function App() {
      return jsxDEV("h1", { id: "title", children: "Invoices" }, undefined, false, source);
    }
    render(jsxDEV(App, {}));
    const h1 = container.querySelector("#title")!;
    const call = capture!.lookup(propsOf(h1))!;
    expect(call.source).toBe(source);
    const element = call.element as { type: unknown; props: Props; _debugStack: { stack: string } };
    expect(element.type).toBe("h1");
    expect(element.props).toBe(propsOf(h1));
    // The element's own stack: React's frame, the wrapper's, then the code that wrote the JSX (this file).
    const lines = element._debugStack.stack.split("\n");
    expect(lines[1]).toMatch(/jsxDEV/);
    expect(lines[2]).toMatch(/__inspaJsxDEV/);
    const frame = frameOfStack(element._debugStack.stack);
    expect(frame).toMatchObject({ url: expect.stringContaining("capture.test.ts") });
  });

  it("a re-render of the same DOM node answers for the new element, where the fiber keeps the first one's stack", () => {
    const { capture, lib, render, container, jsxDEV } = page();
    let show: (second: boolean) => void = () => {};
    function App() {
      const [second, setSecond] = lib.React.useState(false);
      show = setSecond;
      // Two different JSX elements of one type in one slot: React reuses the fiber and the DOM node.
      return second ? jsxDEV("p", { id: "p", className: "b" }) : jsxDEV("p", { id: "p", className: "a" });
    }
    render(jsxDEV(App, {}));
    const p = container.querySelector("#p")!;
    const first = capture!.lookup(propsOf(p))!.element as { _debugStack: { stack: string } };
    const firstFrame = frameOfStack(first._debugStack.stack);
    lib.ReactDOM.flushSync(() => show(true));
    expect(container.querySelector("#p")).toBe(p);
    expect(p.className).toBe("b");
    const second = capture!.lookup(propsOf(p))!.element as { _debugStack: { stack: string } };
    expect(second).not.toBe(first);
    const secondFrame = frameOfStack(second._debugStack.stack);
    expect(secondFrame).toMatchObject({ url: expect.stringContaining("capture.test.ts") });
    expect(secondFrame).not.toEqual(firstFrame);
    // Why the fiber is not used: both of its copies still have the stack of the element it was made from.
    const fiber = fiberOf(p) as { _debugStack?: { stack: string }; alternate?: { _debugStack?: { stack: string } } };
    expect(frameOfStack(fiber._debugStack?.stack)).toEqual(firstFrame);
    expect(frameOfStack(fiber.alternate?._debugStack?.stack)).toEqual(firstFrame);
  });

  const big = (jsxDEV: JsxDEV, lib: { React: { StrictMode: unknown } }, count: number) => {
    function Big() {
      const rows = [];
      for (let i = 0; i < count; i++) rows.push(jsxDEV("i", { "data-row": i }, String(i)));
      return jsxDEV("div", { id: "big", children: rows });
    }
    return jsxDEV(lib.React.StrictMode, { children: jsxDEV(Big, {}) });
  };
  const stacksOf = (capture: Capture, container: Element) => {
    const rows = Array.from(container.querySelectorAll("[data-row]"));
    const frames = rows.map((row) =>
      frameOfStack((capture.lookup(propsOf(row))?.element as { _debugStack?: { stack: string } } | undefined)?._debugStack?.stack),
    );
    return {
      rows: rows.length,
      real: frames.filter((f) => f !== null && typeof f === "object").length,
      placeholder: frames.filter((f) => f === "placeholder").length,
    };
  };

  it("12,000 elements under StrictMode in one render all have real stacks", () => {
    const { capture, lib, render, container, jsxDEV } = page();
    render(big(jsxDEV, lib, 12_000));
    expect(stacksOf(capture!, container)).toEqual({ rows: 12_000, real: 12_000, placeholder: 0 });
  });

  it("with the early script but no wrapped runtime, React keeps its cap: the page costs what it costs without Inspa", () => {
    const win: FakeWindow = {};
    const capture = installCapture(win as unknown as Window);
    const lib = loadReact19(win[HOOK]); // the hook is there and holds React's counter; nothing calls wrap()
    const container = document.createElement("div");
    document.body.append(container);
    containers.push(container);
    const root = lib.client.createRoot(container);
    cleanups.push(() => lib.ReactDOM.flushSync(() => root.unmount()));
    lib.ReactDOM.flushSync(() => root.render(big(lib.runtime.jsxDEV as JsxDEV, lib, 12_000)));
    expect(capture.via).toBeNull();
    expect(capture.capLifted).toBe(false);
    const rows = Array.from(container.querySelectorAll("[data-row]"));
    expect(rows).toHaveLength(12_000);
    const placeholders = rows.filter((row) => frameOfStack(fiberOf(row)._debugStack?.stack) === "placeholder").length;
    expect(placeholders).toBeGreaterThan(0);
  });

  it("without the hook React caps them: the same render leaves placeholder stacks", () => {
    // React loaded with no DevTools hook, so nothing lifts the cap; jsxDEV is still wrapped.
    const { lib, render, container, jsxDEV: plain } = page({ capture: false });
    const capture = installCapture({} as Window);
    capture.wrap(lib.runtime, "vite");
    render(big(lib.runtime.jsxDEV as JsxDEV, lib, 12_000));
    expect(plain).not.toBe(lib.runtime.jsxDEV);
    const { rows, real, placeholder } = stacksOf(capture, container);
    expect(rows).toBe(12_000);
    expect(placeholder).toBeGreaterThan(0);
    expect(real + placeholder).toBe(12_000);
    expect(capture.capLifted).toBe(false);
  });
});
