// @vitest-environment jsdom
/**
 * Runtime source (#1419) against hand-built fiber trees shaped like React 18.3.1's.
 * The same module against a real React 18.3.1 development build: ./react18-real.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stampJsx } from "@inspa/vite-plugin/transform";
import { findStamped } from "../element.js";
import { formatLocation, installRuntimeStamper, relativeToRoot, sourceOfFiber, type RuntimeStamper, type SourceReader } from "./index.js";
import { clearBundlerGlobals } from "./test/page-globals.js";

const ROOT = "/Users/dev/app";
const SRC = "data-inspa-src";
const COMPONENT = "data-inspa-component";
const USAGE = "data-inspa-usage";
const HOOK = "__REACT_DEVTOOLS_GLOBAL_HOOK__";
const FIBER_KEY = "__reactFiber$fake18";

/** ReactWorkTags (React 18.3.1). */
const FunctionComponent = 0;
const HostRoot = 3;
const HostComponent = 5;
const Fragment = 7;
const ForwardRef = 11;
const MemoComponent = 14;

interface Source {
  fileName: string;
  lineNumber: number;
  columnNumber?: number;
}

/** The fields React 18.3.1 puts on a fiber that matter here (FiberNode in ReactFiber.new.js). */
interface Fiber {
  tag: number;
  key: null;
  elementType: unknown;
  type: unknown;
  stateNode: unknown;
  return: Fiber | null;
  child: Fiber | null;
  sibling: Fiber | null;
  index: number;
  memoizedProps: unknown;
  alternate: Fiber | null;
  _debugSource: Source | null;
  _debugOwner: Fiber | null;
}

const at = (file: string, lineNumber: number, columnNumber?: number): Source => ({
  fileName: `${ROOT}/${file}`,
  lineNumber,
  ...(columnNumber === undefined ? {} : { columnNumber }),
});

function fiber(tag: number, type: unknown, source: Source | null = null, owner: Fiber | null = null): Fiber {
  return {
    tag,
    key: null,
    elementType: type,
    type,
    stateNode: null,
    return: null,
    child: null,
    sibling: null,
    index: 0,
    memoizedProps: {},
    alternate: null,
    _debugSource: source,
    _debugOwner: owner,
  };
}

/** A host fiber with its DOM node, which points back at it as React's does. */
function host(tagName: string, source: Source | null, owner: Fiber | null = null): Fiber {
  const f = fiber(HostComponent, tagName, source, owner);
  const el = document.createElement(tagName);
  (el as unknown as Record<string, unknown>)[FIBER_KEY] = f;
  f.stateNode = el;
  return f;
}

const component = (type: unknown, source: Source | null = null, owner: Fiber | null = null, tag = FunctionComponent) => fiber(tag, type, source, owner);

/** Make `children` the children of `parent`, in the fiber tree and (under the nearest element) in the DOM. */
function add(parent: Fiber, ...children: Fiber[]): Fiber {
  let last = parent.child;
  while (last?.sibling) last = last.sibling;
  for (const child of children) {
    child.return = parent;
    if (last) last.sibling = child;
    else parent.child = child;
    last = child;
  }
  let up: Fiber | null = parent;
  while (up && !(up.stateNode instanceof Element)) up = up.return;
  if (up) for (const child of children) for (const el of topElements(child)) (up.stateNode as Element).appendChild(el);
  return parent;
}

function topElements(f: Fiber): Element[] {
  if (f.stateNode instanceof Element) return [f.stateNode];
  const out: Element[] = [];
  for (let c = f.child; c; c = c.sibling) out.push(...topElements(c));
  return out;
}

const elementOf = (f: Fiber) => f.stateNode as HTMLElement;
const stamps = (f: Fiber) => [elementOf(f).getAttribute(SRC), elementOf(f).getAttribute(COMPONENT), elementOf(f).getAttribute(USAGE)];

/** A FiberRoot on a container in the page, with its HostRoot fiber. */
function fiberRoot() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const current = fiber(HostRoot, null);
  const root = { current, containerInfo: container };
  current.stateNode = container; // only so add() finds a DOM parent; the walk never stamps a HostRoot (type null)
  return root;
}

/** What ReactDOM does with the DevTools hook: inject once, then report every commit. */
function fakeRenderer() {
  const hook = (
    window as unknown as Record<
      string,
      { inject(r: unknown): number; onCommitFiberRoot(id: number, root: unknown, priority?: number, didError?: boolean): void } | undefined
    >
  )[HOOK];
  if (!hook) return { commit: () => {} }; // React found no hook when it loaded: it never reports
  const id = hook.inject({ version: "18.3.1" });
  return { commit: (root: unknown) => hook.onCommitFiberRoot(id, root, 16, false) };
}

const mutationsDelivered = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 *   function Page() { return <main><Button>Save</Button></main> }       src/Page.tsx
 *   function Button(props) { return <button {...props}><span/></button> } src/ui/Button.tsx
 */
function page() {
  function Page() {}
  function Button() {}
  const root = fiberRoot();
  const pageFiber = component(Page, at("src/main.tsx", 7, 3));
  const main = host("main", at("src/Page.tsx", 12, 10), pageFiber);
  const buttonFiber = component(Button, at("src/Page.tsx", 13, 7), pageFiber);
  const button = host("button", at("src/ui/Button.tsx", 4, 10), buttonFiber);
  const span = host("span", at("src/ui/Button.tsx", 5, 5), buttonFiber);
  add(root.current, add(pageFiber, add(main, add(buttonFiber, add(button, span)))));
  return { root, pageFiber, main, buttonFiber, button, span, Page, Button };
}

let stamper: RuntimeStamper | undefined;
const install = (options?: Parameters<typeof installRuntimeStamper>[1]) => (stamper = installRuntimeStamper(document, options));

// A capture of another file's test must not be replayed here, nor this one's there (`isolate: false`).
beforeEach(() => clearBundlerGlobals());

afterEach(() => {
  clearBundlerGlobals();
  stamper?.dispose();
  stamper = undefined;
  delete (window as unknown as Record<string, unknown>)[HOOK];
  delete (window as unknown as Record<string, unknown>).__INSPA__;
  document.body.innerHTML = "";
});

describe("relativeToRoot", () => {
  it("gives a POSIX path relative to the root", () => {
    expect(relativeToRoot("/Users/dev/app/src/A.tsx", "/Users/dev/app")).toBe("src/A.tsx");
    expect(relativeToRoot("/Users/dev/app/src/A.tsx?v=3", "/Users/dev/app/")).toBe("src/A.tsx");
    expect(relativeToRoot("C:\\Users\\dev\\app\\src\\ui\\A.tsx", "c:/Users/dev/app")).toBe("src/ui/A.tsx");
    expect(relativeToRoot("file:///Users/dev/app/src/My%20Page.tsx", "/Users/dev/app")).toBe("src/My Page.tsx");
    expect(relativeToRoot("./src/A.tsx", "/Users/dev/app")).toBe("src/A.tsx");
  });

  it("is null outside the root and under node_modules", () => {
    expect(relativeToRoot("/Users/dev/other/src/A.tsx", "/Users/dev/app")).toBeNull();
    expect(relativeToRoot("/Users/dev/app-two/src/A.tsx", "/Users/dev/app")).toBeNull();
    expect(relativeToRoot("/Users/dev/app/node_modules/ui-kit/Button.tsx", "/Users/dev/app")).toBeNull();
    expect(relativeToRoot("../shared/A.tsx", "/Users/dev/app")).toBeNull();
    expect(relativeToRoot("/Users/dev/app", "/Users/dev/app")).toBeNull();
    expect(relativeToRoot("", "/Users/dev/app")).toBeNull();
    expect(relativeToRoot("/Users/dev/app/src/A.tsx", "")).toBeNull();
  });
});

describe("sourceOfFiber", () => {
  it("reads a host element's file, line, column and component", () => {
    const { main, span } = page();
    expect(sourceOfFiber(span, ROOT)).toEqual({ file: "src/ui/Button.tsx", line: 5, column: 5, component: "Button", usage: null });
    expect(sourceOfFiber(main, ROOT)).toMatchObject({ file: "src/Page.tsx", line: 12, column: 10, component: "Page" });
  });

  it("gives the root element of a component instance the instance's call site", () => {
    const { button, span, main } = page();
    expect(sourceOfFiber(button, ROOT)?.usage).toEqual({ file: "src/Page.tsx", line: 13, column: 7 });
    expect(sourceOfFiber(span, ROOT)?.usage).toBeNull(); // nested inside <button>
    expect(sourceOfFiber(main, ROOT)?.usage).toEqual({ file: "src/main.tsx", line: 7, column: 3 });
  });

  it("finds the instance root through a fragment and through the owner's other fiber, not through another component", () => {
    function List() {}
    function Card() {}
    const root = fiberRoot();
    const list = component(List, at("src/App.tsx", 3, 5));
    const frag = fiber(Fragment, null);
    const li = host("li", at("src/List.tsx", 8, 9), list);
    // <Card><p/></Card> written in List: <p>'s owner is List, but it sits inside Card.
    const card = component(Card, at("src/List.tsx", 9, 9), list);
    const p = host("p", at("src/List.tsx", 9, 15), list);
    add(root.current, add(list, add(frag, li, add(card, p))));
    expect(sourceOfFiber(li, ROOT)?.usage).toEqual({ file: "src/App.tsx", line: 3, column: 5 });
    expect(sourceOfFiber(p, ROOT)).toMatchObject({ component: "List", usage: null });

    // After an update the element's parent can be the owner's alternate.
    const alternate = { ...list };
    list.alternate = alternate;
    alternate.alternate = list;
    frag.return = alternate;
    expect(sourceOfFiber(li, ROOT)?.usage).toEqual({ file: "src/App.tsx", line: 3, column: 5 });
  });

  it("names memo and forwardRef components, and falls back to the file's name", () => {
    const REACT_MEMO = Symbol.for("react.memo");
    const REACT_FORWARD_REF = Symbol.for("react.forward_ref");
    const fancy = { $$typeof: REACT_FORWARD_REF, render: function FancyInput() {} };
    const memoed = { $$typeof: REACT_MEMO, type: fancy };
    const anonymous = (() => () => {})(); // forwardRef(() => ...): a function with no name
    expect(anonymous.name).toBe("");
    const named = { $$typeof: REACT_MEMO, type: anonymous, displayName: "Named" };
    expect(sourceOfFiber(host("input", at("src/F.tsx", 2, 3), component(fancy, null, null, ForwardRef)), ROOT)?.component).toBe("FancyInput");
    expect(sourceOfFiber(host("input", at("src/F.tsx", 2, 3), component(memoed, null, null, MemoComponent)), ROOT)?.component).toBe("FancyInput");
    expect(sourceOfFiber(host("input", at("src/F.tsx", 2, 3), component(named, null, null, MemoComponent)), ROOT)?.component).toBe("Named");
    // An anonymous component, and an element with no owner (root.render(<div/>)): stampJsx's fallback, the file's basename.
    expect(
      sourceOfFiber(
        host("div", at("src/pages/Home.tsx", 2, 3), component({ $$typeof: REACT_MEMO, type: { $$typeof: REACT_FORWARD_REF, render: anonymous } })),
        ROOT,
      )?.component,
    ).toBe("Home");
    expect(sourceOfFiber(host("div", at("src/main.tsx", 9, 3)), ROOT)).toEqual({ file: "src/main.tsx", line: 9, column: 3, component: "main", usage: null });
  });

  it("uses column 1 for a source with no columnNumber", () => {
    function Old() {}
    const owner = component(Old, at("src/App.tsx", 20));
    const div = host("div", at("src/Old.jsx", 6), owner);
    add(owner, div);
    expect(sourceOfFiber(div, ROOT)).toEqual({
      file: "src/Old.jsx",
      line: 6,
      column: 1,
      component: "Old",
      usage: { file: "src/App.tsx", line: 20, column: 1 },
    });
  });

  it("is null without a source, outside the root, under node_modules, and for a fiber that is not a host element", () => {
    const { pageFiber, root } = page();
    expect(sourceOfFiber(host("div", null), ROOT)).toBeNull();
    expect(sourceOfFiber(host("div", { fileName: "/elsewhere/src/A.tsx", lineNumber: 1, columnNumber: 1 }), ROOT)).toBeNull();
    expect(sourceOfFiber(host("div", at("node_modules/ui-kit/dist/Button.jsx", 3, 3)), ROOT)).toBeNull();
    expect(sourceOfFiber(host("div", { fileName: `${ROOT}/src/A.tsx`, lineNumber: 0 }), ROOT)).toBeNull();
    expect(sourceOfFiber(pageFiber, ROOT)).toBeNull();
    expect(sourceOfFiber(root.current, ROOT)).toBeNull();
    expect(sourceOfFiber(null, ROOT)).toBeNull();
    expect(sourceOfFiber(document.createElement("div"), ROOT)).toBeNull();
  });

  it("drops a usage outside the project but keeps the element's own source", () => {
    function Button() {}
    const owner = component(Button, { fileName: `${ROOT}/node_modules/kit/Form.jsx`, lineNumber: 4, columnNumber: 4 });
    const button = host("button", at("src/ui/Button.tsx", 4, 10), owner);
    add(owner, button);
    expect(sourceOfFiber(button, ROOT)).toEqual({ file: "src/ui/Button.tsx", line: 4, column: 10, component: "Button", usage: null });
  });
});

describe("installRuntimeStamper: DevTools hook (installed before React)", () => {
  it("stamps host elements after a commit, in the format of stampJsx", () => {
    install({ root: ROOT });
    const react = fakeRenderer();
    const { root, main, button, span } = page();
    expect(stamps(main)).toEqual([null, null, null]);
    react.commit(root);

    expect(stamper!.mode).toBe("hook");
    expect(stamps(main)).toEqual(["src/Page.tsx:12:10", "Page", "src/main.tsx:7:3"]);
    expect(stamps(button)).toEqual(["src/ui/Button.tsx:4:10", "Button", "src/Page.tsx:13:7"]);
    expect(stamps(span)).toEqual(["src/ui/Button.tsx:5:5", "Button", null]);
    // The overlay's own lookup finds them like build-plugin stamps.
    expect(findStamped(elementOf(span))).toBe(elementOf(span));
  });

  it("writes exactly the attributes stampJsx writes for the same source", () => {
    const files: Record<string, string> = {
      "src/Page.tsx": `export function Page() {\n  return (\n    <main className="page">\n      <Button kind="primary">Save</Button>\n    </main>\n  );\n}\n`,
      "src/ui/Button.tsx": `export function Button(props: Props) {\n  return (\n    <button {...props}>\n      <span className="label">{props.children}</span>\n    </button>\n  );\n}\n`,
    };
    /** What the JSX dev transform records for the element opening at `needle`: 1-based line and column. */
    const where = (file: string, needle: string): Source => {
      const before = files[file]!.slice(0, files[file]!.indexOf(needle));
      const lines = before.split("\n");
      return at(file, lines.length, lines[lines.length - 1]!.length + 1);
    };
    /** The attributes the build plugin puts on the tag opening at `needle`. */
    const plugin = (file: string, needle: string) => {
      const out = stampJsx(files[file]!, file, "fallback")!.code;
      const tag = out.slice(out.indexOf(needle));
      const attr = (name: string) => new RegExp(`^[^>]*? ${name}="([^"]*)"`).exec(tag)?.[1] ?? null;
      return { src: attr(SRC), component: attr(COMPONENT), usage: attr(USAGE) };
    };

    function Page() {}
    function Button() {}
    const root = fiberRoot();
    const pageFiber = component(Page);
    const main = host("main", where("src/Page.tsx", "<main"), pageFiber);
    const buttonFiber = component(Button, where("src/Page.tsx", "<Button"), pageFiber);
    const button = host("button", where("src/ui/Button.tsx", "<button"), buttonFiber);
    const span = host("span", where("src/ui/Button.tsx", "<span"), buttonFiber);
    add(root.current, add(pageFiber, add(main, add(buttonFiber, add(button, span)))));
    install({ root: ROOT });
    fakeRenderer().commit(root);

    expect(stamps(main).slice(0, 2)).toEqual([plugin("src/Page.tsx", "<main").src, plugin("src/Page.tsx", "<main").component]);
    expect(stamps(main)).toEqual(["src/Page.tsx:3:5", "Page", null]);
    // <button {...props}>: the plugin's usage stamp arrives through the spread, from the <Button> call site.
    expect(stamps(button)).toEqual([
      plugin("src/ui/Button.tsx", "<button").src,
      plugin("src/ui/Button.tsx", "<button").component,
      plugin("src/Page.tsx", "<Button").usage,
    ]);
    expect(stamps(button)).toEqual(["src/ui/Button.tsx:3:5", "Button", "src/Page.tsx:4:7"]);
    expect(stamps(span)).toEqual([plugin("src/ui/Button.tsx", "<span").src, plugin("src/ui/Button.tsx", "<span").component, null]);
  });

  it("stamps the nodes a re-render adds, and leaves the others as they are", () => {
    install({ root: ROOT });
    const react = fakeRenderer();
    const { root, main, pageFiber, button } = page();
    react.commit(root);
    const before = elementOf(button).outerHTML;

    const row1 = host("li", at("src/Page.tsx", 20, 9), pageFiber);
    const row2 = host("li", at("src/Page.tsx", 20, 9), pageFiber);
    add(main, row1, row2);
    expect(stamps(row1)).toEqual([null, null, null]);
    react.commit(root);
    expect(stamps(row1)).toEqual(["src/Page.tsx:20:9", "Page", null]);
    expect(stamps(row2)).toEqual(["src/Page.tsx:20:9", "Page", null]);
    expect(elementOf(button).outerHTML).toBe(before);
  });

  it("leaves the elements of a boundary React has not finished hydrating until the commit that finishes it", () => {
    install({ root: ROOT });
    const react = fakeRenderer();
    const { root, main, pageFiber } = page();
    const waiting = Object.assign(fiber(13, null), { memoizedState: { dehydrated: {} } });
    add(main, waiting);
    react.commit(root);
    // React's attempt: a second copy of the boundary, whose elements already point at their fibers.
    const attempt = Object.assign(fiber(13, null), { memoizedState: null, alternate: waiting, return: main });
    const card = host("section", at("src/Page.tsx", 30, 5), pageFiber);
    add(attempt, card);
    stamper!.stamp();
    expect(stamps(card)).toEqual([null, null, null]);

    main.child!.sibling = attempt;
    react.commit(root);
    expect(stamps(card)).toEqual(["src/Page.tsx:30:5", "Page", null]);
  });

  it("walks child and sibling only: a stale return pointer (the other tree) does not cut the walk short", () => {
    install({ root: ROOT });
    const react = fakeRenderer();
    const { root, main, pageFiber, buttonFiber, button } = page();
    react.commit(root);
    // As after an update in React 18.3.1: a subtree that bailed out still points up into the previous tree,
    // where the new sibling does not exist.
    const staleMain = { ...main, sibling: null, return: null };
    const staleButton = { ...buttonFiber, sibling: null, return: staleMain };
    buttonFiber.alternate = staleButton as Fiber;
    button.return = staleButton as Fiber;
    const row = host("li", at("src/Page.tsx", 20, 9), pageFiber);
    add(main, row);
    react.commit(root);
    expect(stamps(row)).toEqual(["src/Page.tsx:20:9", "Page", null]);
    expect(stamps(button)).toEqual(["src/ui/Button.tsx:4:10", "Button", "src/Page.tsx:13:7"]); // still its owner's root, through the alternate
  });

  it("rewrites its own stamp when React reuses a DOM node for another JSX element", () => {
    install({ root: ROOT });
    const react = fakeRenderer();
    const { root, span, button } = page();
    react.commit(root);
    span._debugSource = at("src/ui/Button.tsx", 9, 7); // cond ? <span/> : <span/>
    react.commit(root);
    expect(stamps(span)).toEqual(["src/ui/Button.tsx:9:7", "Button", null]);
    // ... and when the node no longer has a source in the project, its stamp is the usage that rendered it (#1611):
    // where <Button> is written, with no call site of its own.
    button._debugSource = null;
    react.commit(root);
    expect(stamps(button)).toEqual(["src/Page.tsx:13:7", "Button", null]);
    expect(elementOf(button).getAttribute("data-inspa-usage-of")).toBe("Button");
  });

  it("never overwrites a build-plugin stamp", () => {
    install({ root: ROOT });
    const react = fakeRenderer();
    const { root, main, button, span } = page();
    elementOf(main).setAttribute(SRC, "src/Page.tsx:99:1");
    elementOf(main).setAttribute(COMPONENT, "FromPlugin");
    // Stamped by the plugin, no usage: the runtime adds none either.
    elementOf(button).setAttribute(SRC, "src/ui/Button.tsx:77:3");
    // Only a call-site stamp from elsewhere: kept, the missing ones are added.
    elementOf(span).setAttribute(USAGE, "src/Other.tsx:1:1");
    react.commit(root);
    react.commit(root);
    expect(stamps(main)).toEqual(["src/Page.tsx:99:1", "FromPlugin", null]);
    expect(stamps(button)).toEqual(["src/ui/Button.tsx:77:3", null, null]);
    expect(stamps(span)).toEqual(["src/ui/Button.tsx:5:5", "Button", "src/Other.tsx:1:1"]);

    // A stamp the app changes after ours is the app's from then on.
    const row = host("li", at("src/Page.tsx", 20, 9));
    add(main, row);
    react.commit(root);
    elementOf(row).setAttribute(SRC, "src/Page.tsx:1:1");
    react.commit(root);
    expect(elementOf(row).getAttribute(SRC)).toBe("src/Page.tsx:1:1");
  });

  it("skips the overlay's own nodes", () => {
    install({ root: ROOT });
    const react = fakeRenderer();
    const { root, main } = page();
    const layer = host("div", at("src/Layer.tsx", 1, 1));
    elementOf(layer).setAttribute("data-inspa-overlay", "root");
    const inside = host("span", at("src/Layer.tsx", 2, 3));
    add(main, add(layer, inside));
    react.commit(root);
    expect(stamps(layer)).toEqual([null, null, null]);
    expect(stamps(inside)).toEqual([null, null, null]);
    expect(stamper!.stamp()).toBe(0);
    expect(stamps(inside)).toEqual([null, null, null]);
  });

  it("reads the root from window.__INSPA__ at each commit, and does nothing without one", () => {
    install();
    const react = fakeRenderer();
    const { root, main } = page();
    react.commit(root);
    expect(stamps(main)).toEqual([null, null, null]);
    (window as unknown as Record<string, unknown>).__INSPA__ = { version: 1, root: ROOT };
    react.commit(root);
    expect(stamps(main)).toEqual(["src/Page.tsx:12:10", "Page", "src/main.tsx:7:3"]);
  });

  it("wraps a hook that is already there, keeps calling it, and steps aside on dispose", () => {
    const calls: unknown[][] = [];
    const original = function (...args: unknown[]) {
      calls.push(args);
    };
    const existing = { renderers: new Map(), supportsFiber: true, inject: () => 1, onCommitFiberRoot: original };
    (window as unknown as Record<string, unknown>)[HOOK] = existing;
    install({ root: ROOT });
    expect((window as unknown as Record<string, unknown>)[HOOK]).toBe(existing);
    const react = fakeRenderer();
    const { root, main, pageFiber } = page();
    react.commit(root);
    expect(calls).toEqual([[1, root, 16, false]]);
    expect(stamps(main)[0]).toBe("src/Page.tsx:12:10");

    stamper!.dispose();
    expect(existing.onCommitFiberRoot).toBe(original);
    const late = host("p", at("src/Page.tsx", 30, 5), pageFiber);
    add(main, late);
    react.commit(root);
    expect(stamps(late)).toEqual([null, null, null]);
    expect(stamps(main)[0]).toBe("src/Page.tsx:12:10"); // stamps already written stay
  });

  it("does not break the commit when a reader throws, and ignores a root in another document", () => {
    const broken: SourceReader = {
      name: "broken",
      read() {
        throw new Error("boom");
      },
    };
    install({ root: ROOT, readers: [broken] });
    const react = fakeRenderer();
    const { root, main } = page();
    expect(() => react.commit(root)).not.toThrow();
    expect(stamps(main)).toEqual([null, null, null]);

    stamper!.dispose();
    delete (window as unknown as Record<string, unknown>)[HOOK];
    install({ root: ROOT });
    const other = document.implementation.createHTMLDocument("other");
    const foreign = { current: root.current, containerInfo: other.body };
    main._debugSource = at("src/Page.tsx", 50, 1);
    fakeRenderer().commit(foreign);
    expect(stamper!.mode).toBe("observer");
    expect(stamps(main)[0]).toBe("src/Page.tsx:12:10"); // from the pass at install; the foreign commit changed nothing
  });

  it("asks the readers in order and takes the first answer", () => {
    const seen: string[] = [];
    const none: SourceReader = { name: "none", read: () => (seen.push("none"), null) };
    const fixed: SourceReader = {
      name: "fixed",
      read: () => (seen.push("fixed"), { file: "src/X.tsx", line: 1, column: 2, component: "X", usage: null }),
    };
    install({ root: ROOT, readers: [none, fixed] });
    const { root, span } = page();
    fakeRenderer().commit(root);
    expect(stamps(span)).toEqual(["src/X.tsx:1:2", "X", null]);
    expect(seen.slice(0, 2)).toEqual(["none", "fixed"]);
    expect(formatLocation({ file: "src/X.tsx", line: 1, column: 2 })).toBe("src/X.tsx:1:2");
  });
});

describe("installRuntimeStamper: MutationObserver (React loaded first)", () => {
  it("stamps what is already on the page when it is installed", () => {
    const { main, button, span } = page(); // rendered before the stamper, and no hook: React never reports
    install({ root: ROOT });
    expect(stamper!.mode).toBe("observer");
    expect(stamps(main)).toEqual(["src/Page.tsx:12:10", "Page", "src/main.tsx:7:3"]);
    expect(stamps(button)).toEqual(["src/ui/Button.tsx:4:10", "Button", "src/Page.tsx:13:7"]);
    expect(stamps(span)).toEqual(["src/ui/Button.tsx:5:5", "Button", null]);
  });

  it("stamps the nodes a re-render adds, without a commit from the hook", async () => {
    const { main, pageFiber } = page();
    install({ root: ROOT });
    const row = host("li", at("src/Page.tsx", 20, 9), pageFiber);
    const cell = host("b", at("src/Page.tsx", 21, 11), pageFiber);
    const plain = document.createElement("i"); // not React's: no fiber
    const overlay = document.createElement("div");
    overlay.setAttribute("data-inspa-overlay", "root");
    document.body.append(plain, overlay);
    add(main, add(row, cell));
    expect(stamps(row)).toEqual([null, null, null]);
    await mutationsDelivered();
    expect(stamps(row)).toEqual(["src/Page.tsx:20:9", "Page", null]);
    expect(stamps(cell)).toEqual(["src/Page.tsx:21:11", "Page", null]);
    expect(plain.attributes.length).toBe(0);

    stamper!.dispose();
    const late = host("li", at("src/Page.tsx", 20, 9), pageFiber);
    add(main, late);
    await mutationsDelivered();
    expect(stamps(late)).toEqual([null, null, null]);
  });
});

describe("installRuntimeStamper: speed", () => {
  /** 5,000 host elements: 100 sections of a 49-row list, each row the root of a <Row> instance. */
  function bigPage() {
    function App() {}
    function Row() {}
    const root = fiberRoot();
    const app = component(App);
    const sections: Fiber[] = [];
    let count = 0;
    for (let s = 0; s < 100; s++) {
      const section = host("section", at(`src/sections/Section${s % 20}.tsx`, 10, 5), app);
      count++;
      const rows: Fiber[] = [];
      for (let r = 0; r < 49; r++) {
        const row = component(Row, at(`src/sections/Section${s % 20}.tsx`, 12, 9), app);
        rows.push(add(row, host("div", at("src/Row.tsx", 3, 10), row)));
        count++;
      }
      sections.push(add(section, ...rows));
    }
    add(root.current, add(app, ...sections));
    return { root, count };
  }

  // Budget: 5,000 elements (about 15,000 attributes) stamped in under 1,000 ms of CPU time in jsdom, and a commit
  // that changes nothing re-checked in under 300 ms. Measured on the M1 CI machine while it was busy with other
  // jobs (load average 47): 276 ms and 64 ms of wall time. The best of three runs is compared.
  //
  // CPU time, not wall time (#322): this guards against the stamper doing more work (an O(n²) walk, a stamp per
  // render), and wall time on a loaded machine measures the scheduler instead. With 32 busy loops on 4 cores the
  // wall-time check failed 2 runs of 3 (best unchanged commit 342 and 606 ms) while the CPU time stayed what it is
  // on an idle machine (about 100 ms and 40 ms). process.cpuUsage() is the whole process's, which is this file's
  // alone under vitest's default `forks` pool (one process per worker, one file at a time); under `pool: threads`
  // it would also count the other workers. It includes V8's GC helper threads, so it reads above wall time when idle.
  const STAMP_BUDGET_MS = 1000;
  const IDLE_BUDGET_MS = 300;

  /** Runs `work` and returns the CPU time (user + system) and the wall time it took, in ms. */
  function timed(work: () => void): { cpu: number; wall: number } {
    const wall = performance.now();
    const cpu = process.cpuUsage();
    work();
    const used = process.cpuUsage(cpu);
    return { cpu: (used.user + used.system) / 1000, wall: performance.now() - wall };
  }
  const ms = (runs: { cpu: number; wall: number }[], key: "cpu" | "wall") => Math.min(...runs.map((r) => r[key]));

  it(`stamps 5,000 elements within ${STAMP_BUDGET_MS} ms, and re-checks them within ${IDLE_BUDGET_MS} ms`, () => {
    const first: { cpu: number; wall: number }[] = [];
    const again: { cpu: number; wall: number }[] = [];
    for (let run = 0; run < 3; run++) {
      document.body.innerHTML = "";
      delete (window as unknown as Record<string, unknown>)[HOOK];
      const s = installRuntimeStamper(document, { root: ROOT });
      const react = fakeRenderer();
      const { root, count } = bigPage();
      expect(count).toBe(5000);

      first.push(timed(() => react.commit(root)));
      expect(document.querySelectorAll(`[${SRC}]`).length).toBe(5000);
      expect(document.querySelectorAll(`[${USAGE}]`).length).toBe(4900);

      again.push(timed(() => react.commit(root)));
      s.dispose();
    }
    expect(document.querySelector("section > div")!.outerHTML).toBe(
      '<div data-inspa-src="src/Row.tsx:3:10" data-inspa-component="Row" data-inspa-usage="src/sections/Section0.tsx:12:9"></div>',
    );
    console.log(
      `runtime stamper: 5,000 elements in ${ms(first, "cpu").toFixed(1)} ms CPU (${ms(first, "wall").toFixed(1)} ms wall); ` +
        `unchanged commit ${ms(again, "cpu").toFixed(1)} ms CPU (${ms(again, "wall").toFixed(1)} ms wall)`,
    );
    expect(ms(first, "cpu")).toBeLessThan(STAMP_BUDGET_MS);
    expect(ms(again, "cpu")).toBeLessThan(IDLE_BUDGET_MS);
  });
});
