// @vitest-environment jsdom
/**
 * The React 19 reader (#1422): on the spike's recordings (fibers and a capture built by hand
 * around the recorded stacks, `fetch` replaced by the recorded modules), and through the stamper
 * on the repo's real React 19 development build.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installRuntimeStamper, type RuntimeStamper } from "../stamper.js";
import { loadReact19 } from "../test/react19.mjs";
import { viteRecordings } from "../test/recordings.mjs";
import { formatLocation, type SourceReader } from "../types.js";
import { installCapture, type Capture } from "./capture.js";
import { createMapLoader, type MapLoader } from "./maps.js";
import { createReact19Reader } from "./reader.js";
import type { DecodedSourceMap } from "./sourcemap.js";
import { frameOfStack, type StackFrame } from "./stack.js";
import { clearBundlerGlobals } from "../test/page-globals.js";

const ROOT = "/Users/dev/app";
const HOOK = "__REACT_DEVTOOLS_GLOBAL_HOOK__";
const CAPTURE = "__INSPA_R19__";
type Props = Record<string, unknown>;
type Win = Record<string, unknown>;
const win = window as unknown as Win;

/** Wait for the map loader's promises and the listeners behind them. */
const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

// A capture of another file's test must not be replayed here, nor this one's there (`isolate: false`).
beforeEach(() => clearBundlerGlobals());

afterEach(() => {
  clearBundlerGlobals();
  delete win[CAPTURE];
  delete win[HOOK];
  document.body.innerHTML = "";
});

// ── by hand: fibers as React 19 shapes them, around recorded stacks ──

interface FakeFiber {
  tag: number;
  type: unknown;
  stateNode: unknown;
  memoizedProps: Props;
  return: FakeFiber | null;
  child: FakeFiber | null;
  sibling: FakeFiber | null;
  alternate: FakeFiber | null;
  _debugOwner: FakeFiber | null;
}

/** A capture whose elements are given, not made by a wrapped jsxDEV. */
function fakeCapture(): { capture: Capture; element(props: Props, stack: string | null | undefined): void } {
  const calls = new Map<unknown, { source: unknown; element: object }>();
  const capture: Capture = { via: "vite", capLifted: true, wrap: (runtime) => runtime, lookup: (props) => calls.get(props) };
  return {
    capture,
    element: (props, stack) => void calls.set(props, { source: undefined, element: { props, ...(stack == null ? {} : { _debugStack: { stack } }) } }),
  };
}

const fiber = (tag: number, type: unknown, props: Props, parent: FakeFiber | null, owner: FakeFiber | null): FakeFiber => {
  const node: FakeFiber = { tag, type, stateNode: null, memoizedProps: props, return: parent, child: null, sibling: null, alternate: null, _debugOwner: owner };
  if (parent) {
    if (!parent.child) parent.child = node;
    else {
      let last = parent.child;
      while (last.sibling) last = last.sibling;
      last.sibling = node;
    }
  }
  return node;
};

/** A host fiber with its DOM node, which carries the committed props as React leaves them. */
const host = (tagName: string, props: Props, parent: FakeFiber | null, owner: FakeFiber | null): FakeFiber => {
  const node = fiber(5, tagName, props, parent, owner);
  const el = document.createElement(tagName);
  (el as unknown as Record<string, unknown>)["__reactProps$test"] = props;
  (el as unknown as Record<string, unknown>)["__reactFiber$test"] = node;
  node.stateNode = el;
  return node;
};

function recordedLoader(scripts: Record<string, { text: string }>, asked: string[] = []): MapLoader {
  return createMapLoader(async (url) => (asked.push(url), { ok: url in scripts, text: async () => scripts[url]?.text ?? "" }));
}

describe("on the spike's recordings", () => {
  const recordings = viteRecordings();
  const withStacks = recordings.filter((r) => Object.keys(r.scripts).length > 0);

  for (const recording of withStacks) {
    it(`${recording.name}: 20 of 20 marked elements get the location the build plugin stamps, with one request per module`, async () => {
      const { capture, element } = fakeCapture();
      win[CAPTURE] = capture;
      const asked: string[] = [];
      const reader = createReact19Reader({ maps: recordedLoader(recording.scripts, asked) });
      const updates = vi.fn();
      reader.onUpdate!(updates);

      function Marked() {}
      const marked = fiber(0, Marked, {}, null, null);
      /** mark → the host fiber to read, and what it should say. */
      const cases: { mark: string; kind: string; node: FakeFiber; where: string }[] = [];
      for (const [mark, { kind, where }] of Object.entries(recording.expected)) {
        if (kind === "host") {
          const props = { "data-mark": mark };
          element(props, recording.stacks[mark]);
          cases.push({ mark, kind, where, node: host("div", props, marked, marked) });
        } else {
          // A usage: the stack is the one of `<Card mark=... />`, and the element to read is the root the component renders.
          function Card() {}
          const cardProps = { mark };
          element(cardProps, recording.stacks[mark]);
          const card = fiber(0, Card, cardProps, marked, marked);
          const rootProps = { "data-cmark": mark };
          element(rootProps, recording.stacks.m01); // some host location: what is checked is `usage`
          cases.push({ mark, kind, where, node: host("section", rootProps, card, card) });
        }
      }
      expect(cases).toHaveLength(20);

      // The first read starts the request and answers null; nothing is stamped from a guess.
      expect(cases.map((c) => reader.read(c.node, ROOT))).toEqual(cases.map(() => null));
      expect(cases.map((c) => reader.miss!(c.node, ROOT))).toEqual(cases.map(() => "pending"));
      expect(updates).not.toHaveBeenCalled();
      await settle();
      expect(updates).toHaveBeenCalledTimes(1);
      expect(asked).toEqual(Object.keys(recording.scripts));

      const located: Record<string, string> = {};
      const expected: Record<string, string> = {};
      for (const c of cases) {
        const source = reader.read(c.node, ROOT);
        expected[c.mark] = c.where;
        located[c.mark] = !source ? "none" : c.kind === "host" ? formatLocation(source) : source.usage ? formatLocation(source.usage) : "no usage";
        expect(source?.component).toBe(c.kind === "host" ? "Marked" : "Card");
        if (c.kind === "host") expect(source?.usage).toBeNull(); // Marked itself was not made by a captured call
        expect(reader.miss!(c.node, ROOT)).toBeNull();
      }
      expect(located).toEqual(expected);
      expect(asked).toEqual(Object.keys(recording.scripts)); // no second request
    });
  }

  it("React 19.0 (no _debugStack on any element): nothing is stamped, and the reason is no-stack", async () => {
    const recording = recordings.find((r) => r.name === "vite8-oxc-react19.0")!;
    expect(Object.values(recording.stacks).every((stack) => stack === null)).toBe(true);
    const { capture, element } = fakeCapture();
    win[CAPTURE] = capture;
    const asked: string[] = [];
    const reader = createReact19Reader({ maps: recordedLoader(recording.scripts, asked) });
    for (const mark of Object.keys(recording.expected)) {
      const props = { "data-mark": mark };
      element(props, recording.stacks[mark]);
      const node = host("div", props, null, null);
      expect(reader.read(node, ROOT)).toBeNull();
      expect(reader.miss!(node, ROOT)).toBe("no-stack");
    }
    await settle();
    expect(asked).toEqual([]);
  });
});

describe("what leaves an element without a source", () => {
  const recording = viteRecordings().find((r) => r.name === "vite7-esbuild")!;
  const good = recording.stacks.m01!;
  const url = (frameOfStack(good) as StackFrame).url;

  async function reasonFor(stack: string | null | undefined, scripts: Record<string, { text: string }> = recording.scripts, capture = true) {
    const fake = fakeCapture();
    if (capture) win[CAPTURE] = fake.capture;
    const reader = createReact19Reader({ maps: recordedLoader(scripts) });
    const props = { id: "x" };
    if (stack !== undefined) fake.element(props, stack);
    const node = host("div", props, null, null);
    reader.read(node, ROOT);
    await settle();
    return { source: reader.read(node, ROOT), reason: reader.miss!(node, ROOT) };
  }

  it("the control: the same element with its recorded stack and module is found", async () => {
    expect(await reasonFor(good)).toMatchObject({ source: { file: "src/Marked.jsx", line: 23, column: 5 }, reason: null });
  });

  it("no capture in the page, or an element the wrapper never saw: no-capture", async () => {
    expect(await reasonFor(good, recording.scripts, false)).toEqual({ source: null, reason: "no-capture" });
    expect(await reasonFor(undefined)).toEqual({ source: null, reason: "no-capture" });
  });

  it("no stack: no-stack (React 19.0); a stack of an unknown shape: unread-stack (#1688)", async () => {
    expect(await reasonFor(null)).toEqual({ source: null, reason: "no-stack" });
    expect(await reasonFor("Error: react-stack-top-frame\n    at somethingElse (http://127.0.0.1:5333/src/Marked.jsx:38:26)")).toEqual({
      source: null,
      reason: "unread-stack",
    });
    // JavaScriptCore's unnamed first frame without the wrapper's frame under it is not known as React's.
    expect(
      await reasonFor("@http://127.0.0.1:5333/node_modules/.vite/deps/react_jsx-dev-runtime.js:196:30\nMarked@http://127.0.0.1:5333/src/Marked.jsx:38:26"),
    ).toEqual({ source: null, reason: "unread-stack" });
  });

  it("React's placeholder stack: placeholder", async () => {
    expect(await reasonFor(good.replace(/^(.*\n)\s+at exports\.jsxDEV /, "$1    at UnknownOwner "))).toEqual({ source: null, reason: "placeholder" });
  });

  it("a Server Component's stack: server", async () => {
    const stack =
      "Error: react-stack-top-frame\n    at fakeJSXCallSite (about://React/Server/file:///app/app/layout.jsx?0:1:1)\n    at RootLayout (about://React/Server/file:///app/app/layout.jsx?1:12:5)";
    expect(await reasonFor(stack)).toEqual({ source: null, reason: "server" });
  });

  it("a module with no source map, one that cannot be fetched, or a frame the map does not cover: no-map", async () => {
    const text = recording.scripts[url]!.text;
    const noMap = { [url]: { text: text.slice(0, text.lastIndexOf("//# sourceMappingURL=")) } };
    expect(await reasonFor(good, noMap)).toEqual({ source: null, reason: "no-map" });
    expect(await reasonFor(good, {})).toEqual({ source: null, reason: "no-map" });
    expect(await reasonFor(good.replace(/Marked\.jsx:\d+:\d+\)/, "Marked.jsx:99999:1)"))).toEqual({ source: null, reason: "no-map" });
    expect(await reasonFor(good.replace(/http:\/\/127\.0\.0\.1:5333\/src\/Marked\.jsx/, "webpack-internal:///./src/Marked.jsx"))).toEqual({
      source: null,
      reason: "no-map",
    });
  });

  it("a file outside the project or in node_modules: no stamp, and no reason either", async () => {
    const fake = fakeCapture();
    win[CAPTURE] = fake.capture;
    const lib = "http://127.0.0.1:5333/node_modules/.vite/deps/some-ui.js?v=1";
    const map = Buffer.from(JSON.stringify({ version: 3, sources: ["../../some-ui/src/Button.jsx"], mappings: "AAAA" })).toString("base64");
    const reader = createReact19Reader({ maps: recordedLoader({ [lib]: { text: `x();\n//# sourceMappingURL=data:application/json;base64,${map}` } }) });
    const props = { id: "lib" };
    fake.element(
      props,
      `Error: react-stack-top-frame\n    at exports.jsxDEV (http://127.0.0.1:5333/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=1:244:31)\n    at Button (${lib}:1:1)`,
    );
    const node = host("button", props, null, null);
    reader.read(node, ROOT);
    await settle();
    expect(reader.read(node, ROOT)).toBeNull();
    expect(reader.miss!(node, ROOT)).toBeNull();
  });

  it("is not for React 18 fibers, production fibers or anything else, and never throws", () => {
    const reader = createReact19Reader({ maps: recordedLoader({}) });
    const trap = new Proxy(
      {},
      {
        get: () => {
          throw new Error("boom");
        },
        has: () => {
          throw new Error("boom");
        },
      },
    ); // prettier-ignore
    for (const node of [
      null,
      undefined,
      1,
      "div",
      {},
      { type: "div" },
      { type: "div", _debugOwner: null, _debugSource: null },
      { type: () => null, _debugOwner: null },
      trap,
    ]) {
      expect(reader.read(node, ROOT)).toBeNull();
      expect(reader.miss!(node, ROOT)).toBeNull();
    }
    // A React 19 host fiber with no DOM node behind it.
    expect(reader.read({ type: "div", _debugOwner: null, stateNode: null }, ROOT)).toBeNull();
    expect(reader.miss!({ type: "div", _debugOwner: null, stateNode: null }, ROOT)).toBe("no-capture");
  });

  it("starts from the props on the DOM node, not from the fiber copy the node happens to hold", async () => {
    const fake = fakeCapture();
    win[CAPTURE] = fake.capture;
    const reader = createReact19Reader({ maps: recordedLoader(recording.scripts) });
    // The node's fiber is the stale copy: its memoizedProps are the previous render's (mark m01, line 23).
    const stale = { "data-mark": "old" };
    const committed = { "data-mark": "new" };
    fake.element(stale, recording.stacks.m01);
    fake.element(committed, recording.stacks.m02);
    const node = host("div", stale, null, null);
    (node.stateNode as unknown as Record<string, unknown>)["__reactProps$test"] = committed;
    node.alternate = { ...node, memoizedProps: committed, alternate: node };
    reader.read(node, ROOT);
    await settle();
    expect(formatLocation(reader.read(node, ROOT)!)).toBe(recording.expected.m02!.where);
  });
});

// ── through the stamper, with the real React 19 ──

/** A map that sends line N of the test file to line N, column 1 of `src/App.tsx`. */
const lineMap = (): DecodedSourceMap => ({
  sources: [`http://localhost:5173/src/App.tsx`],
  contentHashes: [null],
  contents: [null],
  lines: Array.from({ length: 5000 }, (_, line) => [[0, 0, line, 0]]),
});

describe("the stamper on a real React 19 page", () => {
  let stamper: RuntimeStamper | undefined;
  let unmount: (() => void) | undefined;
  afterEach(() => {
    stamper?.dispose();
    unmount?.();
    stamper = unmount = undefined;
  });

  function page(reader: SourceReader) {
    const capture = installCapture(window);
    stamper = installRuntimeStamper(document, { readers: [reader], root: ROOT });
    const lib = loadReact19(win[HOOK]);
    capture.wrap(lib.runtime, "vite");
    const container = document.createElement("div");
    document.body.append(container);
    const root = lib.client.createRoot(container);
    unmount = () => lib.ReactDOM.flushSync(() => root.unmount());
    const jsxDEV = lib.runtime.jsxDEV as (type: unknown, props: Props, key?: string) => unknown;
    return { capture, lib, jsxDEV, render: (element: unknown) => lib.ReactDOM.flushSync(() => root.render(element)) };
  }
  const attr = (selector: string, name: string) => document.querySelector(selector)!.getAttribute(`data-inspa-${name}`);
  /** The line of the JSX call that made the element now on this DOM node, read from its own stack. */
  const lineOf = (capture: Capture, selector: string) => {
    const el = document.querySelector(selector)!;
    const props = (el as unknown as Record<string, unknown>)[Object.keys(el).find((k) => k.startsWith("__reactProps$"))!];
    return (frameOfStack((capture.lookup(props)!.element as { _debugStack: { stack: string } })._debugStack.stack) as StackFrame).line;
  };

  it("stamps src, component and usage once the module's map is in, and follows a re-render to the new JSX", async () => {
    let release: (map: DecodedSourceMap) => void = () => {};
    const asked: string[] = [];
    const maps: MapLoader = { load: (url) => (asked.push(url), new Promise((resolve) => (release = resolve))) };
    const { capture, lib, jsxDEV, render } = page(createReact19Reader({ maps }));
    let show: (second: boolean) => void = () => {};
    function Card(props: { children?: unknown }) {
      return jsxDEV("section", { id: "card", children: jsxDEV("h2", { id: "heading", children: props.children }) });
    }
    function App() {
      const [second, setSecond] = lib.React.useState(false);
      show = setSecond;
      // Two JSX elements for one slot, written on two lines of the file.
      const a = () => jsxDEV("p", { id: "p", className: "a" }, "p");
      const b = () => jsxDEV("p", { id: "p", className: "b" }, "p");
      return jsxDEV("main", { id: "main", children: [second ? b() : a(), jsxDEV(Card, { children: "Total" }, "card")] });
    }
    render(jsxDEV(App, {}));

    // The map is still loading: nothing is stamped, and the stamper says the elements are waiting.
    expect(stamper!.mode).toBe("hook");
    expect(attr("#p", "src")).toBeNull();
    expect(stamper!.unstamped()).toMatchObject({ pending: 4, "no-capture": 0, "no-map": 0 });
    expect(asked).toHaveLength(1);

    release(lineMap());
    await settle();
    const first = lineOf(capture, "#p");
    expect(attr("#p", "src")).toBe(`src/App.tsx:${first}:1`);
    expect(attr("#p", "component")).toBe("App");
    expect(attr("#p", "usage")).toBeNull();
    expect(attr("#main", "src")).toBe(`src/App.tsx:${lineOf(capture, "#main")}:1`);
    // The root element of <Card>: the component is Card, the usage is where App wrote <Card>.
    expect(attr("#card", "component")).toBe("Card");
    expect(attr("#card", "src")).toBe(`src/App.tsx:${lineOf(capture, "#card")}:1`);
    const usage = attr("#card", "usage")!;
    expect(usage).toMatch(/^src\/App\.tsx:\d+:1$/);
    expect(usage).not.toBe(attr("#card", "src"));
    expect(attr("#heading", "component")).toBe("Card");
    expect(attr("#heading", "usage")).toBeNull();
    expect(stamper!.unstamped()).toMatchObject({ pending: 0, "no-capture": 0, "no-stack": 0, placeholder: 0, server: 0, "no-map": 0, stale: 0 });
    expect(stamper!.owns(document.querySelector("#p")!)).toBe(true);

    // Another JSX element in the same slot: same DOM node, same fiber, a new stamp.
    const p = document.querySelector("#p");
    lib.ReactDOM.flushSync(() => show(true));
    expect(document.querySelector("#p")).toBe(p);
    const second = lineOf(capture, "#p");
    expect(second).not.toBe(first);
    expect(attr("#p", "src")).toBe(`src/App.tsx:${second}:1`);
    expect(asked).toHaveLength(1);
  });

  it("gives the element of a component that is all one package part the place that component is used", async () => {
    const { capture, lib, jsxDEV, render } = page(createReact19Reader({ maps: { load: async () => lineMap() } }));
    const { createElement } = lib.React;
    // A package's part, and the project's own component made of it (`TabsTrigger`).
    const Trigger = (props: Props) => createElement("button", props);
    const TabsTrigger = (props: Props) => jsxDEV(Trigger, { ...props, className: "tab" });
    let given: Props = {};
    function App() {
      const tab = jsxDEV(TabsTrigger, { id: "tab", children: "Files" }) as { props: Props };
      given = tab.props;
      return jsxDEV("main", { children: tab });
    }
    render(jsxDEV(App, {}));
    await settle();
    const { line } = frameOfStack((capture.lookup(given)!.element as { _debugStack: { stack: string } })._debugStack.stack) as StackFrame;
    expect(attr("#tab", "component")).toBe("TabsTrigger");
    expect(attr("#tab", "usage")).toBe(`src/App.tsx:${line}:1`);
    expect(attr("#tab", "src")).not.toBe(attr("#tab", "usage"));
  });

  it("places what a slot was handed where it is written, not where the slot is", async () => {
    const { capture, lib, jsxDEV, render } = page(createReact19Reader({ maps: { load: async () => lineMap() } }));
    const { cloneElement, createElement } = lib.React;
    // As a prebuilt slot draws its one child (`<Button asChild><a/></Button>`), a ref included.
    const Slot = ({ children, ...own }: { children: { props: Props } }) =>
      cloneElement(children, { ...own, ref: () => {}, className: `button ${children.props.className}` });
    // A link of a package: its `a` is made by createElement.
    const Link = ({ to, ...rest }: Props) => createElement("a", { href: to, ...rest });
    const Button = (props: Props) => jsxDEV(Slot, { ...props, title: "Button" });
    const given: Record<string, Props> = {};
    const keep = (element: unknown) => ((given[(element as { props: { id: string } }).props.id] = (element as { props: Props }).props), element);
    function App() {
      return jsxDEV("main", {
        children: [
          jsxDEV(Button, { children: keep(jsxDEV("a", { id: "plain", className: "x", children: "Plain" })) }, "1"),
          jsxDEV(Button, { children: keep(jsxDEV(Link, { id: "link", to: "/tasks", className: "x", children: "Tasks" })) }, "2"),
        ],
      });
    }
    render(jsxDEV(App, {}));
    await settle();
    const lineOfGiven = (id: string) =>
      (frameOfStack((capture.lookup(given[id])!.element as { _debugStack: { stack: string } })._debugStack.stack) as StackFrame).line;
    expect(document.querySelector("#plain")!.className).toBe("button x");
    expect(attr("#plain", "src")).toBe(`src/App.tsx:${lineOfGiven("plain")}:1`);
    expect(attr("#plain", "component")).toBe("App");
    expect(attr("#link", "component")).toBe("Link");
    expect(attr("#link", "src") ?? attr("#link", "usage")).toBe(`src/App.tsx:${lineOfGiven("link")}:1`);
  });

  it("without the capture nothing is stamped, and every element is counted as no-capture", () => {
    const reader = createReact19Reader({ maps: { load: async () => lineMap() } });
    stamper = installRuntimeStamper(document, { readers: [reader], root: ROOT });
    const lib = loadReact19(win[HOOK]);
    const container = document.createElement("div");
    document.body.append(container);
    const root = lib.client.createRoot(container);
    unmount = () => lib.ReactDOM.flushSync(() => root.unmount());
    lib.ReactDOM.flushSync(() => root.render(lib.runtime.jsxDEV("main", { id: "main", children: lib.runtime.jsxDEV("h1", { id: "title" }) })));
    expect(attr("#main", "src")).toBeNull();
    expect(stamper.unstamped()).toMatchObject({ pending: 0, "no-capture": 2, "no-stack": 0, placeholder: 0, server: 0, "no-map": 0, stale: 0 });
  });
});
