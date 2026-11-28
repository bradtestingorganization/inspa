// @vitest-environment jsdom
/**
 * #1611: an element with no source of its own is never selected as "the nearest ancestor that
 * happens to have a stamp". Every way an element can lack a source is listed here once
 * (`WAYS`), on a real React 18.3.1 page (the runtime lookup), on a page stamped like the build
 * plugin's, and with React 19 fibers; for each one a pointer on the element finds either the USAGE
 * that rendered it or nothing, with a sentence that says why. Never a container.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { COMPONENT_ATTRIBUTE, SRC_ATTRIBUTE, USAGE_ATTRIBUTE, USAGE_OF_ATTRIBUTE } from "./constants.js";
import { describeElement, findStamped, labelOf, stampedAncestor, whyNotStamped } from "./element.js";
import { createReact19Reader, installRuntimeStamper, pluginUsageReader, type Capture, type RuntimeStamper } from "./runtime-source/index.js";
import { viteRecordings } from "./runtime-source/test/recordings.mjs";

const ROOT = "/Users/dev/repo/apps/web";
const HOOK = "__REACT_DEVTOOLS_GLOBAL_HOOK__";
const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "runtime-source", "test", "fixtures", "react-18.3.1");
const fixture = (name: string) => readFileSync(join(FIXTURES, name), "utf8");

type Props = Record<string, unknown>;
interface Source {
  fileName: string;
  lineNumber: number;
  columnNumber: number;
}
interface React18 {
  createElement(type: unknown, props?: Props | null, ...children: unknown[]): unknown;
  cloneElement(element: unknown, props?: Props | null): unknown;
}
interface ReactDOM18 {
  createRoot(container: Element): { render(element: unknown): void; unmount(): void };
  createPortal(children: unknown, container: Element): unknown;
  flushSync(fn: () => void): void;
}
type JsxDEV = (type: unknown, props: Props, key: string | undefined, isStatic: boolean, source: Source | undefined, self: unknown) => unknown;

function loadReact18(): { React: React18; ReactDOM: ReactDOM18; jsxDEV: JsxDEV } {
  const w = window as unknown as { React?: React18; ReactDOM?: ReactDOM18 };
  delete w.React;
  delete w.ReactDOM;
  const umd = (code: string) => new Function("exports", "module", "define", "require", code).call(window, undefined, undefined, undefined, undefined);
  umd(fixture("react.development.js"));
  umd(fixture("react-dom.development.js"));
  const React = w.React!;
  const jsxRuntime: { jsxDEV?: JsxDEV } = {};
  new Function("exports", "module", "require", fixture("react-jsx-dev-runtime.development.js")).call(window, jsxRuntime, { exports: jsxRuntime }, () => React);
  return { React, ReactDOM: w.ReactDOM!, jsxDEV: jsxRuntime.jsxDEV! };
}

/** A file of the project (`src/App.tsx`), or any other file by its absolute path. */
const at = (file: string, lineNumber: number, columnNumber: number): Source => ({ fileName: file.startsWith("/") ? file : `${ROOT}/${file}`, lineNumber, columnNumber });
const $ = (selector: string) => document.querySelector(selector)!;

/**
 * Every way an element can lack a source of its own. `usage`: the place in the project's files a
 * pointer on it must find (with the component used there); `refused`: nothing can be found, and the
 * sentence must mention this.
 */
interface Way {
  name: string;
  /** The element pointed at. */
  selector: string;
  usage?: { src: string; of: string; from: "outside" | "package" | "unknown" };
  refused?: RegExp;
}

const WAYS: Way[] = [
  { name: "a component of a sibling workspace package", selector: "#ws", usage: { src: "src/App.tsx:7:7", of: "SharedButton", from: "outside" } },
  { name: "an inner element of that component", selector: "#ws-label", usage: { src: "src/App.tsx:7:7", of: "SharedButton", from: "outside" } },
  { name: "a component from node_modules", selector: "#nm", usage: { src: "src/App.tsx:8:7", of: "Picker", from: "package" } },
  { name: "a deep element of the node_modules component", selector: "#nm-cell", usage: { src: "src/App.tsx:8:7", of: "Picker", from: "package" } },
  { name: "a node_modules component that renders into a portal", selector: "#nm-portal", usage: { src: "src/App.tsx:8:7", of: "Picker", from: "unknown" } },
  { name: "createElement in the project's own component", selector: "#ce", usage: { src: "src/main.tsx:5:13", of: "App", from: "unknown" } },
  { name: "cloneElement of an element with no source", selector: "#cl", usage: { src: "src/main.tsx:5:13", of: "App", from: "unknown" } },
  { name: "a component in a file outside the project root", selector: "#out", usage: { src: "src/App.tsx:11:7", of: "Widget", from: "outside" } },
  { name: "an element nothing in the project places (its own React root, made in code)", selector: "#lone", refused: /cannot be selected/ },
  { name: "a sibling package's element nothing in the project places", selector: "#lone-ws", refused: /packages\/ui\/src\/Banner\.tsx.*cannot be selected/ },
];

/** What a pointer on `selector` finds, checked against the way's expectation. */
function expectUsageOrRefusal(way: Way): void {
  const el = $(way.selector);
  const found = findStamped(el);
  if (way.usage) {
    expect(found, way.name).not.toBeNull();
    expect(found!.getAttribute(SRC_ATTRIBUTE), way.name).toBe(way.usage.src);
    expect(found!.getAttribute(USAGE_OF_ATTRIBUTE), way.name).toBe(way.usage.of);
    // The element found is the instance's own root (or the element itself): it never holds elements of the page around it.
    expect(found === el || found!.contains(el) || way.selector === "#nm-portal", way.name).toBe(true);
    expect(found!.querySelector("#own, #main") ?? null, way.name).toBeNull();
    const info = describeElement(found!);
    expect(info.usageOf, way.name).toMatchObject({ component: way.usage.of, from: way.usage.from });
    expect(info.usage, way.name).toBeUndefined();
    const where = way.usage.src.replace(/:\d+$/, "");
    expect(info.label, way.name).toBe(`${way.usage.of}, used in ${where}`);
    expect(labelOf(found!), way.name).toBe(info.label);
    expect(whyNotStamped(el), way.name).toBeNull();
  } else {
    expect(found, way.name).toBeNull();
    expect(whyNotStamped(el), way.name).toMatch(way.refused!);
  }
}

/** The rule itself, over every element of the page: what is found is the element, or a usage; never a container with its own source. */
function expectNoContainerAnywhere(): void {
  for (const el of Array.from(document.body.querySelectorAll("*"))) {
    const found = findStamped(el);
    if (!found || found === el) continue;
    expect(found.hasAttribute(USAGE_OF_ATTRIBUTE), `${el.tagName}#${el.id} fell to <${found.tagName.toLowerCase()} ${found.getAttribute(SRC_ATTRIBUTE)}>`).toBe(true);
  }
}

let stamper: RuntimeStamper | undefined;
const cleanup: Array<() => void> = [];
afterEach(() => {
  stamper?.dispose();
  stamper = undefined;
  for (const fn of cleanup.splice(0)) fn();
  delete (window as unknown as Record<string, unknown>)[HOOK];
  delete (window as unknown as Record<string, unknown>).__INSPA_R19__;
  document.body.innerHTML = "";
});

describe("React 18, no build plugin: every way an element can lack a source", () => {
  /**
   *   src/main.tsx      root.render(<App />)                                   line 5
   *   src/App.tsx       <main id="main">                                       line 6
   *                       <SharedButton />        ../../packages/ui            line 7
   *                       <Picker />              node_modules/date-kit        line 8
   *                       {createElement("div", { id: "ce" })}
   *                       {cloneElement(createElement("em"), { id: "cl" })}
   *                       <Widget />              /srv/shared/Widget.tsx       line 11
   *                       <Card><p id="own" /></Card>    src/Card.tsx          line 12
   *                     </main>
   */
  function render() {
    stamper = installRuntimeStamper(document, { root: ROOT });
    const { React, ReactDOM, jsxDEV } = loadReact18();
    const ui = "/Users/dev/repo/packages/ui/src";
    const kit = `${ROOT}/node_modules/date-kit/dist`;
    const portalHost = document.createElement("div");
    portalHost.id = "portal-host";
    document.body.append(portalHost);

    function SharedButton(this: unknown) {
      return jsxDEV("button", { id: "ws", children: jsxDEV("span", { id: "ws-label", children: "Save" }, undefined, false, at(`${ui}/Button.tsx`, 6, 7), this) }, undefined, false, at(`${ui}/Button.tsx`, 5, 5), this);
    }
    function Grid(this: unknown) {
      return jsxDEV("table", { children: jsxDEV("tbody", { children: jsxDEV("tr", { children: jsxDEV("td", { id: "nm-cell", children: "1" }, undefined, false, at(`${kit}/Grid.js`, 3, 3), this) }, undefined, false, undefined, this) }, undefined, false, undefined, this) }, undefined, false, at(`${kit}/Grid.js`, 2, 3), this);
    }
    function Picker(this: unknown) {
      return jsxDEV(
        "div",
        { id: "nm", children: [jsxDEV(Grid, {}, "grid", false, at(`${kit}/Picker.js`, 9, 5), this), ReactDOM.createPortal(React.createElement("div", { id: "nm-portal" }, "popup"), portalHost)] },
        undefined,
        true,
        at(`${kit}/Picker.js`, 8, 3),
        this,
      );
    }
    function Widget(this: unknown) {
      return jsxDEV("aside", { id: "out", children: "w" }, undefined, false, at("/srv/shared/Widget.tsx", 3, 10), this);
    }
    function Card(this: unknown, props: Props) {
      return jsxDEV("section", { id: "card", children: props.children }, undefined, false, at("src/Card.tsx", 2, 10), this);
    }
    function App(this: unknown) {
      return jsxDEV(
        "main",
        {
          id: "main",
          children: [
            jsxDEV(SharedButton, {}, "a", false, at("src/App.tsx", 7, 7), this),
            jsxDEV(Picker, {}, "b", false, at("src/App.tsx", 8, 7), this),
            React.createElement("div", { id: "ce", key: "c" }, "made in code"),
            React.cloneElement(React.createElement("em", { key: "d" }), { id: "cl" }),
            jsxDEV(Widget, {}, "e", false, at("src/App.tsx", 11, 7), this),
            jsxDEV(Card, { children: jsxDEV("p", { id: "own", children: "mine" }, undefined, false, at("src/App.tsx", 12, 13), this) }, "f", false, at("src/App.tsx", 12, 7), this),
          ],
        },
        undefined,
        true,
        at("src/App.tsx", 6, 5),
        this,
      );
    }
    function Banner(this: unknown) {
      return jsxDEV("header", { id: "lone-ws", children: "b" }, undefined, false, at(`${ui}/Banner.tsx`, 4, 5), this);
    }
    const mount = (element: unknown) => {
      const container = document.createElement("div");
      document.body.append(container);
      const root = ReactDOM.createRoot(container);
      ReactDOM.flushSync(() => root.render(element));
      cleanup.push(() => ReactDOM.flushSync(() => root.unmount()));
    };
    mount(jsxDEV(App, {}, undefined, false, at("src/main.tsx", 5, 13), undefined));
    // Two more roots that no JSX of the project renders.
    mount(React.createElement("div", { id: "lone" }, "x"));
    mount(React.createElement(Banner));
  }

  for (const way of WAYS) {
    it(`${way.name}: ${way.usage ? `the usage ${way.usage.src}` : "not selectable, and it says why"}`, () => {
      render();
      expectUsageOrRefusal(way);
    });
  }

  it("no element of the page falls to a container that merely has a stamp", () => {
    render();
    expect(stamper!.mode).toBe("hook");
    expectNoContainerAnywhere();
    // What was wrong (#1611): the shared button used to find <main>.
    expect(findStamped($("#ws"))).not.toBe($("#main"));
    expect(findStamped($("#ws"))).toBe($("#ws"));
    expect(findStamped($("#ws-label"))).toBe($("#ws"));
    expect(findStamped($("#nm-cell"))).toBe($("#nm"));
    // A portal is somewhere else in the page: it is its own root of the same usage.
    expect(findStamped($("#nm-portal"))).toBe($("#nm-portal"));
  });

  it("elements that do have a source are selected as before: host elements, and the inner element of a project component", () => {
    render();
    expect(findStamped($("#main"))).toBe($("#main"));
    expect($("#main").getAttribute(SRC_ATTRIBUTE)).toBe("src/App.tsx:6:5");
    expect($("#main").hasAttribute(USAGE_OF_ATTRIBUTE)).toBe(false);
    // <Card> is the project's: its root is the element in Card.tsx with the call site as usage, not a usage-only stamp.
    expect(findStamped($("#card"))).toBe($("#card"));
    expect($("#card").getAttribute(SRC_ATTRIBUTE)).toBe("src/Card.tsx:2:10");
    expect($("#card").getAttribute(USAGE_ATTRIBUTE)).toBe("src/App.tsx:12:7");
    expect($("#card").hasAttribute(USAGE_OF_ATTRIBUTE)).toBe(false);
    expect(findStamped($("#own"))).toBe($("#own"));
    expect($("#own").getAttribute(SRC_ATTRIBUTE)).toBe("src/App.tsx:12:13");
    expect(describeElement($("#own")).usageOf).toBeUndefined();
    // Moving up from a selection is still by the page's structure.
    expect(stampedAncestor($("#own"))).toBe($("#card"));
    expect(stampedAncestor($("#ws"))).toBe($("#main"));
  });

  it("a node React did not render belongs to the element that holds it", () => {
    render();
    const raw = document.createElement("b");
    $("#own").append(raw);
    expect(findStamped(raw)).toBe($("#own"));
    expect(findStamped(raw.appendChild(document.createTextNode("t")))).toBe($("#own"));
  });

  it("the sibling package's file is named from the project root, and the package of a node_modules component by name", () => {
    render();
    expect(describeElement($("#ws")).usageOf).toEqual({ component: "SharedButton", from: "outside", definedIn: "../../packages/ui/src/Button.tsx" });
    expect(describeElement($("#nm")).usageOf).toEqual({ component: "Picker", from: "package", package: "date-kit" });
    expect(describeElement($("#ce")).usageOf).toEqual({ component: "App", from: "unknown" });
  });
});

describe("a page the build plugin stamped: the same rule", () => {
  /**
   * As the plugin compiles it: host elements of the project carry `data-inspa-src`, the host
   * element of a sibling package carries one that leads out of the project, a `node_modules`
   * component's elements carry none, and every component element of the project's JSX carries
   * `data-inspa-usage` as a prop (which only reaches the DOM when the component spreads its props).
   */
  function render() {
    const { React, ReactDOM } = loadReact18();
    const h = React.createElement;
    const SharedButton = (_props: Props) => h("button", { id: "ws", "data-inspa-src": "../../packages/ui/src/Button.tsx:5:5", "data-inspa-component": "SharedButton" }, h("span", { id: "ws-label", "data-inspa-src": "../../packages/ui/src/Button.tsx:6:7", "data-inspa-component": "SharedButton" }, "Save"));
    const Picker = (_props: Props) => h("div", { id: "nm" }, h("span", { id: "nm-cell" }, "1"));
    const Card = (props: Props) => h("section", { id: "card", "data-inspa-src": "src/Card.tsx:2:10", "data-inspa-component": "Card" }, props.children as unknown);
    const App = (_props: Props) =>
      h(
        "main",
        { id: "main", "data-inspa-src": "src/App.tsx:6:5", "data-inspa-component": "App" },
        h(SharedButton, { "data-inspa-usage": "src/App.tsx:7:7" }),
        h(Picker, { "data-inspa-usage": "src/App.tsx:8:7" }),
        h("div", { id: "ce" }, "made in code"),
        h(Card, { "data-inspa-usage": "src/App.tsx:12:7" }, h("p", { id: "own", "data-inspa-src": "src/App.tsx:12:13", "data-inspa-component": "App" }, "mine")),
      );
    const container = document.createElement("div");
    document.body.append(container);
    const root = ReactDOM.createRoot(container);
    ReactDOM.flushSync(() => root.render(h(App, { "data-inspa-usage": "src/main.tsx:5:13" })));
    cleanup.push(() => ReactDOM.flushSync(() => root.unmount()));
    // Installed after the page rendered, as ./features/runtime-source.ts does once it has seen the plugin's stamps.
    stamper = installRuntimeStamper(document, { readers: [pluginUsageReader], root: "." });
  }

  const PLUGIN_WAYS: Way[] = [
    { name: "a component of a sibling workspace package (its stamp leads out of the project)", selector: "#ws", usage: { src: "src/App.tsx:7:7", of: "SharedButton", from: "outside" } },
    { name: "an inner element of that component", selector: "#ws-label", usage: { src: "src/App.tsx:7:7", of: "SharedButton", from: "outside" } },
    { name: "a component from node_modules (no stamp)", selector: "#nm", usage: { src: "src/App.tsx:8:7", of: "Picker", from: "unknown" } },
    { name: "an inner element of the node_modules component", selector: "#nm-cell", usage: { src: "src/App.tsx:8:7", of: "Picker", from: "unknown" } },
    { name: "createElement in the project's own component", selector: "#ce", usage: { src: "src/main.tsx:5:13", of: "App", from: "unknown" } },
  ];
  for (const way of PLUGIN_WAYS) {
    it(`${way.name}: the usage ${way.usage!.src}`, () => {
      render();
      expectUsageOrRefusal(way);
    });
  }

  it("the plugin's own stamps inside the project are not touched, and nothing falls to a container", () => {
    render();
    expectNoContainerAnywhere();
    expect($("#main").getAttribute(SRC_ATTRIBUTE)).toBe("src/App.tsx:6:5");
    expect($("#card").getAttribute(SRC_ATTRIBUTE)).toBe("src/Card.tsx:2:10");
    expect($("#own").getAttribute(SRC_ATTRIBUTE)).toBe("src/App.tsx:12:13");
    expect(findStamped($("#own"))).toBe($("#own"));
    expect(describeElement($("#ws")).usageOf).toEqual({ component: "SharedButton", from: "outside", definedIn: "../../packages/ui/src/Button.tsx" });
    // The stamp that led out of the project is gone from the inner element: it is not selectable on its own.
    expect($("#ws-label").hasAttribute(SRC_ATTRIBUTE)).toBe(false);
  });
});

describe("React 19 fibers", () => {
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
  function fakeCapture() {
    const calls = new Map<unknown, { source: unknown; element: object }>();
    const capture: Capture = { via: "vite", capLifted: true, wrap: (runtime) => runtime, lookup: (props) => calls.get(props) } as Capture;
    return { capture, element: (props: Props, stack: string | null | undefined) => void calls.set(props, { source: undefined, element: { props, ...(stack == null ? {} : { _debugStack: { stack } }) } }) };
  }
  const fiber = (tag: number, type: unknown, props: Props, parent: FakeFiber | null): FakeFiber => {
    const node: FakeFiber = { tag, type, stateNode: null, memoizedProps: props, return: parent, child: null, sibling: null, alternate: null, _debugOwner: parent };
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
  const host = (tagName: string, props: Props, parent: FakeFiber | null, into: Element): FakeFiber => {
    const node = fiber(5, tagName, props, parent);
    const el = document.createElement(tagName);
    if (typeof props.id === "string") el.id = props.id;
    (el as unknown as Record<string, unknown>)["__reactProps$test"] = props;
    (el as unknown as Record<string, unknown>)["__reactFiber$test"] = node;
    node.stateNode = el;
    into.append(el);
    return node;
  };
  const settle = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };

  it("React 19.0.x (no element records where it is written): nothing is selectable, and it says why", async () => {
    const { capture, element } = fakeCapture();
    (window as unknown as Record<string, unknown>).__INSPA_R19__ = capture;
    function App() {}
    function Button() {}
    const appProps = {};
    element(appProps, null);
    const app = fiber(0, App, appProps, null);
    const mainProps = { id: "main" };
    element(mainProps, null);
    const main = host("main", mainProps, app, document.body);
    const buttonProps = {};
    element(buttonProps, null);
    const button = fiber(0, Button, buttonProps, main);
    const hostProps = { id: "btn" };
    element(hostProps, null);
    host("button", hostProps, button, $("#main"));

    stamper = installRuntimeStamper(document, { readers: [createReact19Reader({ maps: { load: async () => null } })], root: ROOT });
    await settle();
    stamper.stamp();
    expect(document.querySelector(`[${SRC_ATTRIBUTE}]`)).toBeNull();
    for (const selector of ["#btn", "#main"]) {
      expect(findStamped($(selector))).toBeNull();
      expect(whyNotStamped($(selector))).toMatch(/React recorded no stack for this element.*React 19\.0 records none.*cannot be selected/);
    }
  });

  it("an element the capture never saw (a prebuilt library), under a component used in the project: the usage", async () => {
    const recording = viteRecordings().find((r) => r.name === "vite7-esbuild")!;
    const { capture, element } = fakeCapture();
    (window as unknown as Record<string, unknown>).__INSPA_R19__ = capture;
    function Marked() {}
    function Picker() {}
    const markedProps = {};
    const marked = fiber(0, Marked, markedProps, null);
    const mainProps = { id: "main" };
    element(mainProps, recording.stacks.m02);
    const main = host("main", mainProps, marked, document.body);
    // <Picker /> is written in the project (the recorded stack of m01); what it renders was never captured.
    const pickerProps = {};
    element(pickerProps, recording.stacks.m01);
    const picker = fiber(0, Picker, pickerProps, main);
    const root = host("div", { id: "nm" }, picker, $("#main"));
    host("span", { id: "nm-cell" }, root, $("#nm"));

    const scripts = recording.scripts as Record<string, { text: string }>;
    const reader = createReact19Reader({ maps: { load: async (url) => (await import("./runtime-source/index.js")).createMapLoader(async (u) => ({ ok: u in scripts, text: async () => scripts[u]?.text ?? "" })).load(url) } });
    stamper = installRuntimeStamper(document, { readers: [reader], root: ROOT });
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 20));
    stamper.stamp();

    const where = recording.expected.m01!.where;
    expect($("#main").getAttribute(SRC_ATTRIBUTE)).toBe(recording.expected.m02!.where);
    expect($("#nm").getAttribute(SRC_ATTRIBUTE)).toBe(where);
    expect($("#nm").getAttribute(USAGE_OF_ATTRIBUTE)).toBe("Picker");
    expect(findStamped($("#nm-cell"))).toBe($("#nm"));
    expect(findStamped($("#nm"))).not.toBe($("#main"));
    expect(describeElement($("#nm")).usageOf).toEqual({ component: "Picker", from: "unknown" });
    expectNoContainerAnywhere();
  });
});

describe("#1729: the usage of the instance that made the element, never of one that only passes it through", () => {
  /**
   * A plugin page, React 18.3.1:
   *   src/main.tsx   <App />                                                     line 5
   *   src/App.tsx    <main>
   *                    <Providers>{createElement("p", { id: "through" })}</Providers>     line 7 (Providers: `({ children }) => children`)
   *                    <Dialog>{createElement("em", { id: "in-dialog" })}</Dialog>         line 8 (node_modules: <div id="dialog">{children}</div>)
   *                    <Card />                                                     line 9
   *                    <Anchor href="#x" />                                         line 10 (node_modules: <a {...props}>)
   *                    <Providers>{loose}</Providers>                               line 11 (`loose` made at module level)
   *   src/Card.tsx   <div id="card"> <Wrapper> (const Wrapper = "section", line 3) </div>
   */
  function render() {
    const { React, ReactDOM } = loadReact18();
    const h = React.createElement;
    const loose = h("i", { id: "loose" }, "made outside any render");
    const Providers = (props: Props) => props.children as unknown;
    const Dialog = (props: Props) => h("div", { id: "dialog" }, props.children as unknown);
    const Anchor = (props: Props) => h("a", { id: "anchor", ...props });
    const Wrapper = "section";
    const Card = (_props: Props) =>
      h("div", { id: "card", "data-inspa-src": "src/Card.tsx:2:5", "data-inspa-component": "Card" }, h(Wrapper, { id: "wrapper", "data-inspa-usage": "src/Card.tsx:3:7" }, h("span", { id: "wrapped", "data-inspa-src": "src/Card.tsx:4:9", "data-inspa-component": "Card" }, "inner")));
    const App = (_props: Props) =>
      h(
        "main",
        { id: "main", "data-inspa-src": "src/App.tsx:6:5", "data-inspa-component": "App" },
        h(Providers, { "data-inspa-usage": "src/App.tsx:7:7" }, h("p", { id: "through" }, "made in App")),
        h(Dialog, { "data-inspa-usage": "src/App.tsx:8:7" }, h("em", { id: "in-dialog" }, "made in App")),
        h(Card, { "data-inspa-usage": "src/App.tsx:9:7" }),
        h(Anchor, { "data-inspa-usage": "src/App.tsx:10:7", href: "#x" }, "link"),
        h(Providers, { "data-inspa-usage": "src/App.tsx:11:7" }, loose),
      );
    const container = document.createElement("div");
    document.body.append(container);
    const root = ReactDOM.createRoot(container);
    ReactDOM.flushSync(() => root.render(h(App, { "data-inspa-usage": "src/main.tsx:5:13" })));
    cleanup.push(() => ReactDOM.flushSync(() => root.unmount()));
    stamper = installRuntimeStamper(document, { readers: [pluginUsageReader], root: "." });
  }

  it("an element handed to a pass-through component as children: the usage of the component that made it (App), not <Providers>", () => {
    render();
    expect($("#through").getAttribute(SRC_ATTRIBUTE)).toBe("src/main.tsx:5:13");
    expect($("#through").getAttribute(USAGE_OF_ATTRIBUTE)).toBe("App");
    expect(document.querySelector(`[${SRC_ATTRIBUTE}="src/App.tsx:7:7"]`)).toBeNull();
  });

  it("a package component's own root has its usage; what it shows as children keeps the usage of whoever made that", () => {
    render();
    expect($("#dialog").getAttribute(SRC_ATTRIBUTE)).toBe("src/App.tsx:8:7");
    expect($("#dialog").getAttribute(USAGE_OF_ATTRIBUTE)).toBe("Dialog");
    expect(findStamped($("#in-dialog"))).toBe($("#in-dialog"));
    expect($("#in-dialog").getAttribute(SRC_ATTRIBUTE)).toBe("src/main.tsx:5:13");
    expect($("#in-dialog").getAttribute(USAGE_OF_ATTRIBUTE)).toBe("App");
  });

  it("a host element with a usage of its own (a tag chosen at run time) keeps that place: its own JSX, not where its component is used", () => {
    render();
    expect($("#wrapper").getAttribute(SRC_ATTRIBUTE)).toBe("src/Card.tsx:3:7");
    expect($("#wrapper").getAttribute(USAGE_ATTRIBUTE)).toBe("src/Card.tsx:3:7");
    expect($("#wrapper").getAttribute(COMPONENT_ATTRIBUTE)).toBe("Card");
    expect($("#wrapper").hasAttribute(USAGE_OF_ATTRIBUTE)).toBe(false);
    expect(findStamped($("#wrapper"))).toBe($("#wrapper"));
    expect(describeElement($("#wrapper")).usageOf).toBeUndefined();
    expect(document.querySelector(`[${SRC_ATTRIBUTE}="src/App.tsx:9:7"]`)).toBeNull();
  });

  it("a usage a package component hands on to its element is still that component's usage", () => {
    render();
    expect($("#anchor").getAttribute(SRC_ATTRIBUTE)).toBe("src/App.tsx:10:7");
    expect($("#anchor").getAttribute(USAGE_OF_ATTRIBUTE)).toBe("Anchor");
  });

  it("an element nothing records the maker of (made outside any render) is not given the usage of what shows it", () => {
    render();
    expect($("#loose").hasAttribute(SRC_ATTRIBUTE)).toBe(false);
    expect(findStamped($("#loose"))).toBeNull();
    expect(whyNotStamped($("#loose"))).toMatch(/cannot be selected/);
    expectNoContainerAnywhere();
  });

  it("without the plugin (React 18's own records): the same, a pass-through component's usage is not given to its children", () => {
    stamper = installRuntimeStamper(document, { root: ROOT });
    const { React, ReactDOM, jsxDEV } = loadReact18();
    function Providers(props: Props) {
      return props.children as unknown;
    }
    function App(this: unknown) {
      return jsxDEV("main", { id: "main", children: jsxDEV(Providers, { children: React.createElement("p", { id: "through" }, "made in App") }, undefined, false, at("src/App.tsx", 7, 7), this) }, undefined, false, at("src/App.tsx", 6, 5), this);
    }
    const container = document.createElement("div");
    document.body.append(container);
    const root = ReactDOM.createRoot(container);
    ReactDOM.flushSync(() => root.render(jsxDEV(App, {}, undefined, false, at("src/main.tsx", 5, 13), undefined)));
    cleanup.push(() => ReactDOM.flushSync(() => root.unmount()));
    expect($("#through").getAttribute(SRC_ATTRIBUTE)).toBe("src/main.tsx:5:13");
    expect($("#through").getAttribute(USAGE_OF_ATTRIBUTE)).toBe("App");
  });
});
