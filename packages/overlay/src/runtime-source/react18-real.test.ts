// @vitest-environment jsdom
/**
 * Runtime source (#1419) against a real React 18.3.1 development build.
 *
 * The repo runs React 19, which has no `fiber._debugSource`, so React 18 is loaded here from files
 * committed under ./test/fixtures/react-18.3.1 (unmodified, from the npm tarballs; MIT, see LICENSE there):
 *   react.development.js                   react@18.3.1      umd/react.development.js
 *   react-dom.development.js               react-dom@18.3.1  umd/react-dom.development.js
 *   react-jsx-dev-runtime.development.js   react@18.3.1      cjs/react-jsx-dev-runtime.development.js
 * (react@18.3.1 sha512-wS+hAgJShR0KhEvPJArfuPVN1+Hz1t0Y6n5jLrGQbkb4urgPE/0Rve+1kMB1v/oWgHgm4WIcV+i7F2pTVj+2iQ==,
 *  react-dom@18.3.1 sha512-5m4nQKp+rZRb09LNH59GM4BxTh9251/ylbKIbpe7TpGxfJ+9kv6BLkLBXIjjspbgbnIBNqlI23tRnTWT0snUIw==)
 * It is not an npm dependency: the workspaces and the lockfile know nothing about it.
 *
 * Elements are made the way the JSX dev transform compiles them: `jsxDEV(type, props, key, isStatic,
 * { fileName, lineNumber, columnNumber }, this)` (the automatic runtime, what Vite's React plugins emit),
 * and `createElement(type, { __source })` (the classic runtime).
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installRuntimeStamper, sourceOfFiber, type RuntimeStamper } from "./index.js";
import { clearBundlerGlobals } from "./test/page-globals.js";

const ROOT = "/Users/dev/app";
const HOOK = "__REACT_DEVTOOLS_GLOBAL_HOOK__";
const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "test", "fixtures", "react-18.3.1");
const fixture = (name: string) => readFileSync(join(FIXTURES, name), "utf8");
const CODE = {
  react: fixture("react.development.js"),
  reactDom: fixture("react-dom.development.js"),
  jsxDev: fixture("react-jsx-dev-runtime.development.js"),
};

type Props = Record<string, unknown>;
interface Source {
  fileName: string;
  lineNumber: number;
  columnNumber?: number;
}
interface React18 {
  version: string;
  createElement(type: unknown, props?: Props | null, ...children: unknown[]): unknown;
  useState<T>(initial: T): [T, (next: T) => void];
  memo<T>(component: T): T;
  forwardRef<T>(render: T): T;
  Fragment: unknown;
}
interface ReactDOM18 {
  version: string;
  createRoot(container: Element): { render(element: unknown): void; unmount(): void };
  flushSync(fn: () => void): void;
}
type JsxDEV = (type: unknown, props: Props, key: string | undefined, isStatic: boolean, source: Source, self: unknown) => unknown;

/**
 * A fresh React 18.3.1 on this window, as two <script> tags would give it: the UMD builds find no
 * module system and set `window.React` / `window.ReactDOM`. ReactDOM looks for the DevTools hook
 * once, right here, while it loads.
 */
function loadReact18(): { React: React18; ReactDOM: ReactDOM18; jsxDEV: JsxDEV } {
  const w = window as unknown as { React?: React18; ReactDOM?: ReactDOM18 };
  delete w.React;
  delete w.ReactDOM;
  const umd = (code: string) => new Function("exports", "module", "define", "require", code).call(window, undefined, undefined, undefined, undefined);
  umd(CODE.react);
  umd(CODE.reactDom);
  const React = w.React!;
  const ReactDOM = w.ReactDOM!;
  const jsxRuntime: { jsxDEV?: JsxDEV } = {};
  new Function("exports", "module", "require", CODE.jsxDev).call(window, jsxRuntime, { exports: jsxRuntime }, (id: string) => {
    if (id === "react") return React;
    throw new Error(`unexpected require(${id})`);
  });
  return { React, ReactDOM, jsxDEV: jsxRuntime.jsxDEV! };
}

const at = (file: string, lineNumber: number, columnNumber?: number): Source => ({
  fileName: `${ROOT}/${file}`,
  lineNumber,
  ...(columnNumber === undefined ? {} : { columnNumber }),
});
const stamps = (el: Element | null) =>
  el ? [el.getAttribute("data-inspa-src"), el.getAttribute("data-inspa-component"), el.getAttribute("data-inspa-usage")] : "missing";
const fiberOf = (el: Element) => {
  const key = Object.keys(el).find((k) => k.startsWith("__reactFiber$"))!;
  return (el as unknown as Record<string, unknown>)[key];
};
const mutationsDelivered = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * The app, written out as the dev transform compiles it:
 *
 *   src/main.tsx      root.render(<App />)                                          line 5
 *   src/App.tsx       function App() {
 *                       const [rows, setRows] = useState(["a"]); const [alt, setAlt] = useState(false);
 *                       return <main className="app">                               line 6
 *                         <Button kind="primary" id="save">Save</Button>            line 7
 *                         <ul>{rows.map((r) => <Row key={r} name={r} />)}</ul>      line 8 (ul col 7, Row col 26)
 *                         {alt ? <p id="msg">on</p> : <p id="msg">off</p>}          line 9 (col 16 / col 35)
 *                         <Search />                                                line 10
 *                       </main>
 *                     }
 *   src/ui/Button.tsx function Button(props) { return <button {...props}><span className="label">{props.children}</span></button> }   lines 3, 4
 *   src/Row.tsx       const Row = memo(function Row({ name }) { return <><li id={name}>{name}</li></> })    line 2
 *   src/Search.tsx    const Search = forwardRef(function Search(props, ref) { return <input ref={ref} id="q" /> })   line 4
 */
function app({ React, jsxDEV }: { React: React18; jsxDEV: JsxDEV }) {
  const controls: { setRows?: (rows: string[]) => void; setAlt?: (alt: boolean) => void } = {};

  function Button(this: unknown, props: Props) {
    return jsxDEV(
      "button",
      { ...props, children: jsxDEV("span", { className: "label", children: props.children }, undefined, false, at("src/ui/Button.tsx", 4, 7), this) },
      undefined,
      false,
      at("src/ui/Button.tsx", 3, 10),
      this,
    );
  }
  const Row = React.memo(function Row(this: unknown, { name }: Props) {
    return jsxDEV(
      React.Fragment,
      { children: jsxDEV("li", { id: name, children: name }, undefined, false, at("src/Row.tsx", 2, 12), this) },
      undefined,
      false,
      at("src/Row.tsx", 2, 10),
      this,
    );
  });
  const Search = React.forwardRef(function Search(this: unknown, _props: Props, ref: unknown) {
    return jsxDEV("input", { ref, id: "q" }, undefined, false, at("src/Search.tsx", 4, 10), this);
  });
  function App(this: unknown) {
    const [rows, setRows] = React.useState(["a"]);
    const [alt, setAlt] = React.useState(false);
    controls.setRows = setRows;
    controls.setAlt = setAlt;
    return jsxDEV(
      "main",
      {
        className: "app",
        children: [
          jsxDEV(Button, { kind: "primary", id: "save", children: "Save" }, undefined, false, at("src/App.tsx", 7, 7), this),
          jsxDEV(
            "ul",
            { children: rows.map((r) => jsxDEV(Row, { name: r }, r, false, at("src/App.tsx", 8, 26), this)) },
            undefined,
            false,
            at("src/App.tsx", 8, 7),
            this,
          ),
          alt
            ? jsxDEV("p", { id: "msg", children: "on" }, undefined, false, at("src/App.tsx", 9, 16), this)
            : jsxDEV("p", { id: "msg", children: "off" }, undefined, false, at("src/App.tsx", 9, 35), this),
          jsxDEV(Search, {}, undefined, false, at("src/App.tsx", 10, 7), this),
        ],
      },
      undefined,
      true,
      at("src/App.tsx", 6, 12),
      this,
    );
  }
  const element = jsxDEV(App, {}, undefined, false, at("src/main.tsx", 5, 13), undefined);
  return { element, controls };
}

const $ = (selector: string) => document.querySelector(selector);

function expectFirstRender() {
  expect(stamps($("main"))).toEqual(["src/App.tsx:6:12", "App", "src/main.tsx:5:13"]);
  // <button {...props}>: defined in Button.tsx, used in App.tsx.
  expect(stamps($("button"))).toEqual(["src/ui/Button.tsx:3:10", "Button", "src/App.tsx:7:7"]);
  expect(stamps($("button > span"))).toEqual(["src/ui/Button.tsx:4:7", "Button", null]);
  expect(stamps($("ul"))).toEqual(["src/App.tsx:8:7", "App", null]);
  // memo(function Row) returning a fragment: the <li> is the instance's root.
  expect(stamps($("li#a"))).toEqual(["src/Row.tsx:2:12", "Row", "src/App.tsx:8:26"]);
  expect(stamps($("p#msg"))).toEqual(["src/App.tsx:9:35", "App", null]);
  expect(stamps($("input#q"))).toEqual(["src/Search.tsx:4:10", "Search", "src/App.tsx:10:7"]);
}

let stamper: RuntimeStamper | undefined;
let unmount: (() => void) | undefined;

// A capture of another file's test must not be replayed here, nor this one's there (`isolate: false`).
// Nor another file's DevTools hook: React loaded with one left on the page reports its commits to it, and the
// stamper behind it stamped the page that "installed after React" expects bare (#322, --sequence.shuffle
// --sequence.seed=7). The afterEach below removes this file's own; this removes whatever ran before it.
beforeEach(() => {
  clearBundlerGlobals();
  const w = window as unknown as Record<string, unknown>;
  delete w[HOOK];
  delete w.__INSPA__;
});

afterEach(() => {
  clearBundlerGlobals();
  unmount?.();
  unmount = undefined;
  stamper?.dispose();
  stamper = undefined;
  const w = window as unknown as Record<string, unknown>;
  delete w[HOOK];
  delete w.__INSPA__;
  delete w.React;
  delete w.ReactDOM;
  document.body.innerHTML = "";
});

function mount(lib: ReturnType<typeof loadReact18>) {
  const container = document.createElement("div");
  container.id = "root";
  document.body.appendChild(container);
  const { element, controls } = app(lib);
  const root = lib.ReactDOM.createRoot(container);
  lib.ReactDOM.flushSync(() => root.render(element));
  unmount = () => lib.ReactDOM.flushSync(() => root.unmount());
  return { container, controls };
}

describe("runtime source with a real React 18.3.1", () => {
  it("loads the pinned development build", () => {
    const { React, ReactDOM } = loadReact18();
    expect(React.version).toBe("18.3.1");
    expect(ReactDOM.version).toBe("18.3.1");
  });

  it("sourceOfFiber reads React's own fibers", () => {
    const lib = loadReact18();
    mount(lib);
    expect(sourceOfFiber(fiberOf($("button > span")!), ROOT)).toEqual({ file: "src/ui/Button.tsx", line: 4, column: 7, component: "Button", usage: null });
    expect(sourceOfFiber(fiberOf($("button")!), ROOT)).toEqual({
      file: "src/ui/Button.tsx",
      line: 3,
      column: 10,
      component: "Button",
      usage: { file: "src/App.tsx", line: 7, column: 7 },
    });
    expect(sourceOfFiber(fiberOf($("button")!), "/Users/dev/other")).toBeNull();
  });

  it("installed before React: stamps through the DevTools hook after every commit", () => {
    (window as unknown as Record<string, unknown>).__INSPA__ = { version: 1, root: ROOT };
    stamper = installRuntimeStamper(document);
    const lib = loadReact18(); // ReactDOM finds the stamper's hook as it loads
    const { controls } = mount(lib);
    expect(stamper.mode).toBe("hook");
    expectFirstRender();

    // A re-render that adds nodes.
    lib.ReactDOM.flushSync(() => controls.setRows!(["a", "b", "c"]));
    expect(stamps($("li#b"))).toEqual(["src/Row.tsx:2:12", "Row", "src/App.tsx:8:26"]);
    expect(stamps($("li#c"))).toEqual(["src/Row.tsx:2:12", "Row", "src/App.tsx:8:26"]);

    // React keeps the <p> DOM node for the other branch of the ternary: the stamp follows the JSX.
    const p = $("p#msg");
    lib.ReactDOM.flushSync(() => controls.setAlt!(true));
    expect($("p#msg")).toBe(p);
    expect(p!.textContent).toBe("on");
    expect(stamps(p)).toEqual(["src/App.tsx:9:16", "App", null]);

    // React's own updates leave the stamps in place.
    expect(stamps($("button"))).toEqual(["src/ui/Button.tsx:3:10", "Button", "src/App.tsx:7:7"]);
    expect($("button")!.outerHTML).toBe(
      '<button kind="primary" id="save" data-inspa-src="src/ui/Button.tsx:3:10" data-inspa-component="Button" data-inspa-usage="src/App.tsx:7:7"><span class="label" data-inspa-src="src/ui/Button.tsx:4:7" data-inspa-component="Button">Save</span></button>',
    );
  });

  it("the hook it makes answers getFiberRoots with each renderer's mounted roots, as the DevTools hook does (#622)", () => {
    (window as unknown as Record<string, unknown>).__INSPA__ = { version: 1, root: ROOT };
    stamper = installRuntimeStamper(document);
    const hook = (window as unknown as Record<string, { renderers: Map<number, unknown>; getFiberRoots(id: number): Set<{ containerInfo?: unknown }> }>)[HOOK]!;
    const lib = loadReact18();
    const { container } = mount(lib);
    // What react-router-devtools does on every navigation: walk the renderers and ask each for its roots.
    const ids = [...hook.renderers.keys()];
    expect(ids).toHaveLength(1);
    const roots = hook.getFiberRoots(ids[0]!);
    expect([...roots].map((root) => root.containerInfo)).toEqual([container]);
    expect(hook.getFiberRoots(ids[0]!)).toBe(roots);
    // The stamper's own work still runs on the same commits.
    expectFirstRender();
    unmount!();
    unmount = undefined;
    expect(roots.size).toBe(0);
    expect(hook.getFiberRoots(99).size).toBe(0);
  });

  it("installed after React: stamps the page as it is, then what React adds, with a MutationObserver", async () => {
    const lib = loadReact18(); // no hook on the page: React will never report a commit
    const { controls } = mount(lib);
    expect($("main")!.hasAttribute("data-inspa-src")).toBe(false);

    stamper = installRuntimeStamper(document, { root: ROOT });
    expect(stamper.mode).toBe("observer");
    expectFirstRender();

    lib.ReactDOM.flushSync(() => controls.setRows!(["a", "b"]));
    await mutationsDelivered();
    expect(stamper.mode).toBe("observer");
    expect(stamps($("li#b"))).toEqual(["src/Row.tsx:2:12", "Row", "src/App.tsx:8:26"]);
  });

  it("never overwrites a stamp React itself renders (the build plugin's)", () => {
    stamper = installRuntimeStamper(document, { root: ROOT });
    const { React, ReactDOM } = loadReact18();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = ReactDOM.createRoot(container);
    unmount = () => ReactDOM.flushSync(() => root.unmount());
    // createElement with __source: the classic runtime; the second element has no columnNumber.
    const element = React.createElement(
      "section",
      { "data-inspa-src": "src/Plugin.tsx:1:1", "data-inspa-component": "Plugin", __source: at("src/Classic.jsx", 3, 5) },
      React.createElement("h1", { __source: at("src/Classic.jsx", 4) }, "Title"),
      React.createElement("em", null, "no source"),
    );
    ReactDOM.flushSync(() => root.render(element));
    expect(stamps($("section"))).toEqual(["src/Plugin.tsx:1:1", "Plugin", null]);
    expect(stamps($("h1"))).toEqual(["src/Classic.jsx:4:1", "Classic", null]);
    expect(stamps($("em"))).toEqual([null, null, null]);
  });
});
