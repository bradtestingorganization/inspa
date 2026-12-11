// @vitest-environment jsdom
/**
 * The React 19 lookup on the stacks of JavaScriptCore and Firefox (#1688), next to Chromium's:
 * `packages/cli/test/fixtures/compat/spike-react19/recorded-engines/` (its README says how each was recorded).
 *
 * JavaScriptCore names no frame for React's `jsxDEV` and keeps no frame of a JSX call in tail
 * position. What these tests hold: every recorded element gets exactly the place it is written at,
 * and where that cannot be proven the answer is `unread-stack`, never the line of a caller or a neighbour.
 * The same holds when React's frame has a name (#1713): a JavaScriptCore build that printed one
 * would still drop the frames of tail calls.
 *
 * Recordings are picked by the engine their name starts with (`jsc-`, `chromium-`, `firefox-`), so a
 * recording added to the folder is checked with the others and breaks nothing that does not concern it.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { whyNoSource } from "../../features/runtime-source.js";
import { browserEngine, browserName } from "../browser.js";
import { notePlacement, whyNotSelectable } from "../placed.js";
import { usageOfElement } from "../../element.js";
import { parseUsageOf } from "../../protocol/core.js";
import { clearBundlerGlobals } from "../test/page-globals.js";
import { engineRecordings } from "../test/recordings.mjs";
import { formatLocation, MISS_REASONS, type UnstampedCounts, type UsageSource } from "../types.js";
import type { Capture, CapturedCall, CapturedModule } from "./capture.js";
import { tagCount } from "../bundled.js";
import { createMapLoader, sourceMappingUrlOf, textOfDataUrl } from "./maps.js";
import { decodeSourceMap } from "./sourcemap.js";
import { createReact19Reader } from "./reader.js";
// The proxy's parse of a module's code (#1704), as the page would get it from `POST /__inspa/jsx-uses`.
import { runtimeUses } from "../../../../cli/src/proxy/react19/runtime-uses.js";
import { frameOfStack, type StackFrame } from "./stack.js";

// The parser loads once; after that an answer takes a few microtasks, as the tests' `settle` allows.
beforeAll(async () => {
  await runtimeUses("");
});

const ROOT = "/Users/dev/app";
const ORIGIN = "http://127.0.0.1:5173";
const CAPTURE = "__INSPA_R19__";
const win = window as unknown as Record<string, unknown>;
const recordings = engineRecordings();
/** The JavaScriptCore recording of a page whose modules (`scripts`) are recorded too: what the reader is run on. */
const jsc = recordings.find((r) => r.name === "jsc-vite8-oxc-data-router")!;
/** Every JavaScriptCore recording of a page's elements (`noCallSiteFrame` says which were tail calls). */
const jscPages = recordings.filter((r) => /^jsc-/.test(r.name) && Array.isArray(r.noCallSiteFrame));
/** JavaScriptCore stacks of React's element makers called directly, with no wrapper (no `expected` places). */
const makerRecordings = recordings.filter((r) => /^jsc-/.test(r.name) && !Array.isArray(r.noCallSiteFrame));
const pages = recordings.filter((r) => /^(chromium|firefox)-/.test(r.name));
const firefoxPages = pages.filter((r) => r.name.startsWith("firefox-"));
/**
 * The recorded modules with every argument literal in their code numbered 1000 lines off (#1704): what a
 * module version whose code proves nothing about its arguments (./arguments.ts) looks like to the reader,
 * every call still checkable, so that the other proofs can be tested alone. The map is left as it is.
 */
const unprovenScripts: Record<string, { text: string }> = Object.fromEntries(
  Object.entries(jsc.scripts).map(([url, { text }]) => [
    url,
    { text: text.replace(/lineNumber: (\d+)/g, (_, line: string) => `lineNumber: ${Number(line) + 1000}`) },
  ]),
);
/** React's frame as a JavaScriptCore build that named it would print it (#1713): `jsxDEV@url:line:column`. */
const named = (stack: string) => stack.replace(/^@/, "jsxDEV@");
const moduleUrlOf = (where: string) => `${ORIGIN}/${where.replace(/:\d+:\d+$/, "")}`;
const settle = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

beforeEach(() => clearBundlerGlobals());
afterEach(() => {
  clearBundlerGlobals();
  delete win[CAPTURE];
  document.body.innerHTML = "";
});

describe("frameOfStack on recorded stacks of three engines", () => {
  it("Chromium and Firefox pages: the frame of the JSX call, in the module that wrote it; Firefox's notation leaves it to prove (#1713)", () => {
    for (const engine of ["chromium", "firefox"]) expect([engine, pages.some((r) => r.name.startsWith(`${engine}-`))]).toEqual([engine, true]);
    for (const recording of pages) {
      const marks = Object.keys(recording.expected);
      expect(marks.length).toBeGreaterThanOrEqual(10);
      // V8's `at name (url)` is the call site as it is; `name@url` may be JavaScriptCore's too, whose tail calls drop that frame.
      const unproven = recording.name.startsWith("firefox-") ? true : undefined;
      for (const mark of marks) {
        const frame = frameOfStack(recording.stacks[mark]) as StackFrame;
        expect([recording.name, mark, frame && frame.url, frame && frame.unproven]).toEqual([
          recording.name,
          mark,
          moduleUrlOf(recording.expected[mark]!.where),
          unproven,
        ]);
      }
    }
  });

  it("JavaScriptCore: React's frame has no name; it is known by the wrapper's frame, and what follows is marked as unproven", () => {
    expect(jscPages.length).toBeGreaterThanOrEqual(1);
    for (const recording of jscPages) {
      const marks = Object.keys(recording.expected);
      expect(marks.length).toBeGreaterThanOrEqual(10);
      const tail = new Set(recording.noCallSiteFrame);
      expect(tail.size).toBeGreaterThanOrEqual(1);
      for (const mark of marks) {
        const stack = recording.stacks[mark]!;
        expect(stack.split("\n")[0]).toMatch(/^@http/); // no name before the @
        // With a name before the @ (#1713) the frame is the same, and just as unproven.
        for (const variant of [stack, named(stack)]) {
          const frame = frameOfStack(variant);
          expect(typeof frame === "string").toBe(false);
          if (frame) expect([recording.name, mark, (frame as StackFrame).unproven]).toEqual([recording.name, mark, true]);
          const inModule = !!frame && (frame as StackFrame).url === moduleUrlOf(recording.expected[mark]!.where);
          // A tail call left no frame of the module: the frame after the wrapper is React's, a native one (null), or a caller's.
          expect([recording.name, mark, inModule]).toEqual([recording.name, mark, !tail.has(mark)]);
        }
      }
      // The rows of a `.map()`: the frame after the wrapper is `map@[native code]`, which is no place at all.
      for (const mark of marks.filter((m) => tail.has(m) && recording.stacks[m]!.split("\n")[2] === "map@[native code]"))
        expect(frameOfStack(recording.stacks[mark])).toBeNull();
    }
    const rows = Object.keys(jsc.expected).filter((mark) => jsc.noCallSiteFrame!.includes(mark) && jsc.expected[mark]!.element === "li");
    expect(rows.length).toBeGreaterThanOrEqual(2);
    for (const mark of rows) expect(frameOfStack(jsc.stacks[mark])).toBeNull();
  });

  it("JavaScriptCore without the wrapper (jsx, jsxs, createElement, jsxDEV, cloneElement called directly): an unnamed first frame is not understood", () => {
    expect(makerRecordings.length).toBeGreaterThanOrEqual(1);
    const makers = makerRecordings.flatMap((r) => Object.keys(r.stacks));
    expect(makers).toEqual(expect.arrayContaining(["createElement", "jsx", "jsxDEV", "jsxs"]));
    for (const recording of makerRecordings)
      for (const [maker, stack] of Object.entries(recording.stacks)) expect([maker, frameOfStack(stack)]).toEqual([maker, null]);
  });

  it("shapes it must not take for a call site: minified names, async and eval frames, blob and webpack-internal URLs", () => {
    const RT = `${ORIGIN}/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=1`;
    const WRAP = `__inspaJsxDEV@${ORIGIN}/__inspa/early.js:26:43`;
    // A production-shaped stack: React's function has a minified name. Not known, in either notation.
    expect(frameOfStack(`Error: x\n    at t (${RT}:1:2345)\n    at App (${ORIGIN}/assets/index-abc.js:1:999)`)).toBeNull();
    expect(frameOfStack(`t@${RT}:1:2345\nApp@${ORIGIN}/assets/index-abc.js:1:999`)).toBeNull();
    // An unnamed first frame followed by anything but the wrapper: an anonymous function of the app, not React.
    expect(frameOfStack(`@${ORIGIN}/src/App.tsx:3:9\nApp@${ORIGIN}/src/App.tsx:8:5`)).toBeNull();
    expect(frameOfStack(`@${RT}:196:30\nwrapped@${ORIGIN}/src/instrument.ts:4:10\nApp@${ORIGIN}/src/App.tsx:8:5`)).toBeNull();
    // With the wrapper, whatever follows is only "the frame after the wrapper" (unproven: true), in every URL notation.
    const after = (line: string) => frameOfStack(`@${RT}:196:30\n${WRAP}\n${line}`);
    expect(after(`App@${ORIGIN}/src/App.tsx?t=1731:8:5`)).toEqual({ url: `${ORIGIN}/src/App.tsx?t=1731`, line: 8, column: 5, unproven: true });
    expect(after(`module code@${ORIGIN}/src/router.tsx:18:35`)).toEqual({ url: `${ORIGIN}/src/router.tsx`, line: 18, column: 35, unproven: true });
    expect(after(`@blob:http://127.0.0.1:5173/0b5c2f6e-1d2a-4f0e-9c3b-7a1d2e3f4a5b:3:4`)).toEqual({
      url: "blob:http://127.0.0.1:5173/0b5c2f6e-1d2a-4f0e-9c3b-7a1d2e3f4a5b",
      line: 3,
      column: 4,
      unproven: true,
    });
    expect(after(`App@webpack-internal:///(app-pages-browser)/./src/App.jsx:38:26`)).toEqual({
      url: "webpack-internal:///(app-pages-browser)/./src/App.jsx",
      line: 38,
      column: 26,
      unproven: true,
    });
    // Frames that are no place: native code, eval code without a position, an async marker.
    expect(after("map@[native code]")).toBeNull();
    expect(after("eval code@")).toBeNull();
    expect(after("asyncFunctionResume@[native code]")).toBeNull();
    // V8's async frame after React's named frame is read as the frame it is; a bare `at async Promise.all (index 0)` is not a place.
    expect(frameOfStack(`Error: x\n    at exports.jsxDEV (${RT}:196:25)\n    at async load (${ORIGIN}/src/App.tsx:9:3)`)).toEqual({
      url: `${ORIGIN}/src/App.tsx`,
      line: 9,
      column: 3,
    });
    expect(frameOfStack(`Error: x\n    at exports.jsxDEV (${RT}:196:25)\n    at async Promise.all (index 0)`)).toBeNull();
    // Firefox's async notation: the `@` notation, so the frame is left to prove (#1713).
    expect(frameOfStack(`exports.jsxDEV@${RT}:196:30\nasync*load@${ORIGIN}/src/App.tsx:9:3`)).toEqual({
      url: `${ORIGIN}/src/App.tsx`,
      line: 9,
      column: 3,
      unproven: true,
    });
    // A NAMED React frame in the `@` notation is no proof of a call site either (#1713): JavaScriptCore with a name.
    expect(frameOfStack(`jsxDEV@${RT}:196:30\n${WRAP}\nApp@${ORIGIN}/src/App.tsx:8:5`)).toEqual({
      url: `${ORIGIN}/src/App.tsx`,
      line: 8,
      column: 5,
      unproven: true,
    });
    expect(
      frameOfStack(
        `Error: x\n    at exports.jsxDEV (${RT}:196:25)\n    at __inspaJsxDEV (${ORIGIN}/__inspa/early.js:26:43)\n    at App (${ORIGIN}/src/App.tsx:8:5)`,
      ),
    ).toEqual({ url: `${ORIGIN}/src/App.tsx`, line: 8, column: 5 });
  });
});

// ── the reader, on fibers built by hand around the recorded JavaScriptCore stacks ──

type Props = Record<string, unknown>;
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

/** A capture whose calls are given: the element with its stack, the `jsxDEV` source argument, and the module that made the call. */
function fakeCapture() {
  const calls = new Map<unknown, CapturedCall>();
  const modules = new Map<string, CapturedModule>();
  const capture = { via: "vite", capLifted: true, wrap: (runtime: unknown) => runtime, lookup: (props: unknown) => calls.get(props) } as unknown as Capture;
  const call = (props: Props, type: unknown, stack: string, argument: string | null, moduleUrl: string | null) => {
    let module = moduleUrl === null ? { url: null } : modules.get(moduleUrl);
    if (!module) modules.set(moduleUrl!, (module = { url: moduleUrl }));
    const at = argument ? /^(.*):(\d+):(\d+)$/.exec(argument)! : null;
    const source = at ? { fileName: `${ROOT}/${at[1]}`, lineNumber: Number(at[2]), columnNumber: Number(at[3]) } : undefined;
    calls.set(props, { source, element: { type, props, _debugStack: { stack } }, epoch: 0, module });
  };
  return { capture, call };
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

const host = (tagName: string, props: Props, parent: FakeFiber | null, owner: FakeFiber | null): FakeFiber => {
  const node = fiber(5, tagName, props, parent, owner);
  const el = document.createElement(tagName);
  (el as unknown as Record<string, unknown>)["__reactProps$test"] = props;
  (el as unknown as Record<string, unknown>)["__reactFiber$test"] = node;
  node.stateNode = el;
  return node;
};

const shift = (where: string, lines: number, columns: number) =>
  where.replace(/:(\d+):(\d+)$/, (_, line, column) => `:${Number(line) + lines}:${Number(column) + columns}`);

/**
 * Every element of the recording as a fiber to read: a host element as itself, a component's
 * element (`<Icon>`) through the root element its instance renders, whose `usage` is what is checked.
 * `argumentFor`: the `jsxDEV` source argument each call carries (default: the recorded, exact one).
 * `stackFor`: the stack each element has (default: the recorded one).
 */
function build(
  argumentFor: (mark: string, where: string) => string | null = (_, where) => where,
  stackFor: (mark: string) => string = (mark) => jsc.stacks[mark]!,
) {
  const { capture, call } = fakeCapture();
  win[CAPTURE] = capture;
  const asked: string[] = [];
  const reader = createReact19Reader({
    uses: runtimeUses,
    maps: createMapLoader(async (url) => (asked.push(url), { ok: url in jsc.scripts, text: async () => jsc.scripts[url]?.text ?? "" })),
  });
  const updates = vi.fn();
  reader.onUpdate!(updates);
  function Page() {}
  const page = fiber(0, Page, {}, null, null);
  const cases: { mark: string; kind: string; where: string; node: FakeFiber }[] = [];
  for (const [mark, { kind, where, element }] of Object.entries(jsc.expected)) {
    const url = moduleUrlOf(where);
    if (kind === "host") {
      const props = { "data-mark": mark };
      call(props, element, stackFor(mark), argumentFor(mark, where), url);
      cases.push({ mark, kind, where, node: host(element, props, page, page) });
    } else {
      const Used = Object.defineProperty(function () {}, "name", { value: element.slice(1, -1) });
      const usedProps = { mark };
      call(usedProps, Used, stackFor(mark), argumentFor(mark, where), url);
      const used = fiber(0, Used, usedProps, page, page);
      // The root the component renders: an element with no stack of its own here, so only `usage` is read.
      const rootProps = { "data-root-of": mark };
      cases.push({ mark, kind, where, node: host("section", rootProps, used, used) });
    }
  }
  const read = () => {
    const located: Record<string, string> = {};
    for (const c of cases) {
      if (c.kind === "host") {
        const source = reader.read(c.node, ROOT);
        located[c.mark] = source && source !== "stale" ? formatLocation(source) : `none (${reader.miss!(c.node, ROOT)})`;
      } else {
        const usage = reader.usage!(c.node, ROOT);
        located[c.mark] =
          usage && typeof usage !== "string" && "instance" in usage
            ? formatLocation(usage)
            : `none (${typeof usage === "string" ? usage : usage && "reason" in usage ? usage.reason : "no usage"})`;
      }
    }
    return located;
  };
  return { reader, cases, read, asked, updates };
}

const expectedOf = () => Object.fromEntries(Object.entries(jsc.expected).map(([mark, { where }]) => [mark, where]));

describe("the reader on JavaScriptCore's stacks (the fixture vite-react19-data-router)", () => {
  const tail = new Set(jsc.noCallSiteFrame);

  it("every element gets exactly the place it is written at: by its proven frame, or (a tail call) by the proven argument", async () => {
    const { read, asked, updates } = build();
    read(); // starts one request per module
    await settle();
    expect(asked.sort()).toEqual(Object.keys(jsc.scripts).sort());
    const first = read();
    // In the first pass a tail call waits for the check of its module's code (#1704): it is not placed from a guess...
    const unplaced = Object.entries(first).filter(([, at]) => at.startsWith("none"));
    for (const [mark, at] of unplaced) expect([mark, tail.has(mark), at]).toEqual([mark, true, "none (pending)"]);
    for (const [mark, at] of Object.entries(first)) if (!at.startsWith("none")) expect([mark, at]).toEqual([mark, jsc.expected[mark]!.where]);
    // ... and the reader says when it can be placed, so the stamper stamps again.
    const before = updates.mock.calls.length;
    await settle();
    if (unplaced.length) expect(updates.mock.calls.length).toBeGreaterThan(before);
    expect(read()).toEqual(expectedOf());
    expect(asked).toHaveLength(Object.keys(jsc.scripts).length); // no second request
  });

  it("a row of a .map() is never placed at the .map( call, which is the next frame of its module", async () => {
    const { read } = build();
    read();
    await settle();
    read();
    await settle();
    const located = read();
    const rows = Object.keys(jsc.expected).filter((mark) => tail.has(mark) && jsc.expected[mark]!.element === "li");
    expect(rows.length).toBeGreaterThanOrEqual(2);
    for (const mark of rows) {
      const mapCall = jsc.stacks[mark]!.split("\n")[3]!; // DashboardPage@.../DashboardPage.tsx:33:26
      expect(mapCall).toMatch(/^DashboardPage@.*DashboardPage\.tsx:\d+:\d+$/);
      expect(located[mark]).toBe("src/pages/DashboardPage.tsx:15:11");
    }
  });

  it("an argument that is off by lines (the ADR: Vite 7 numbers them 19 too high): elements with a frame are still exact, the others get no place", async () => {
    const { read } = build((_, where) => shift(where, 19, 0));
    read();
    await settle();
    read();
    await settle();
    const located = read();
    for (const [mark, { where }] of Object.entries(jsc.expected)) expect([mark, located[mark]]).toEqual([mark, tail.has(mark) ? "none (unread-stack)" : where]);
  });

  it("an argument that is off by columns on some elements (the ADR: Vite 6, keyed elements in a .map()): no tag is written there, so no place", async () => {
    const { read } = build((mark, where) => (tail.has(mark) ? shift(where, 0, -2) : where));
    read();
    await settle();
    read();
    await settle();
    const located = read();
    for (const [mark, { where }] of Object.entries(jsc.expected)) expect([mark, located[mark]]).toEqual([mark, tail.has(mark) ? "none (unread-stack)" : where]);
  });

  it("an argument that points at another tag of the page, one line off: the tag's name does not fit the element, so no place", async () => {
    // e22 is the <li> row (15:11); one line down is the <Icon> of the row (16:13), two lines down its <span>.
    const li = Object.keys(jsc.expected).find((mark) => tail.has(mark) && jsc.expected[mark]!.element === "li")!;
    const { read } = build((mark, where) => (mark === li ? "src/pages/DashboardPage.tsx:17:13" : where));
    read();
    await settle();
    read();
    await settle();
    expect(read()[li]).toBe("none (unread-stack)");
  });

  it("no argument at all: elements with a frame are exact, a tail call has no place", async () => {
    const { read } = build(() => null);
    read();
    await settle();
    read();
    await settle();
    const located = read();
    for (const [mark, { where }] of Object.entries(jsc.expected)) expect([mark, located[mark]]).toEqual([mark, tail.has(mark) ? "none (unread-stack)" : where]);
  });
});

/** Read every element over a few stamper passes, as the stamper does while maps come in and proofs are made. */
async function readAll(argumentFor?: (mark: string, where: string) => string | null, stackFor?: (mark: string) => string) {
  const { read } = build(argumentFor, stackFor);
  read();
  await settle();
  read();
  await settle();
  return read();
}

/** What a reading is against the place each element is written: exact, refused (`none (...)`), or wrong. */
function score(located: Record<string, string>) {
  const wrong = Object.entries(located).filter(([mark, at]) => !at.startsWith("none") && at !== jsc.expected[mark]!.where);
  return {
    exact: Object.entries(located).filter(([mark, at]) => at === jsc.expected[mark]!.where).length,
    refused: Object.values(located).filter((at) => at.startsWith("none")).length,
    wrong,
  };
}

describe("a NAMED React frame with tail calls (#1713): JavaScriptCore if a build ever prints `jsxDEV@`", () => {
  const tail = new Set(jsc.noCallSiteFrame);
  /** The frame (line 3) of another recorded element: a caller of the app's code in place of the frame that was dropped. */
  const frameOf = (mark: string) => jsc.stacks[mark]!.split("\n")[2]!;
  /**
   * Each tail call's stack as it would be if the function that wrote the JSX had been called by the
   * app's own code, with the frame after the wrapper that code's frame:
   * - a row of a `.map()` called by a user-land loop of the same module (no `map@[native code]`):
   *   the frame after the wrapper is the `.map(` call, `DashboardPage.tsx:33:26`;
   * - a component's root (`return <svg>`, `return <div>`) of a component called by the module that
   *   uses it: the frame of that usage, which maps to a JSX tag of ANOTHER module (`<Icon` in
   *   AppShell.tsx, `<Outlet` in AppShell.tsx, `<AppShell` in router.tsx).
   */
  const callerOf: Record<string, (stack: string[]) => string[]> = {
    li: (lines) => lines.filter((line) => line !== "map@[native code]"),
  };
  const usageOf: Record<string, string> = { "src/ui/Icon.tsx:10:5": "e06", "src/layouts/AppShell.tsx:6:5": "e41", "src/pages/DashboardPage.tsx:8:5": "e16" };
  const withCaller = (mark: string): string => {
    const lines = named(jsc.stacks[mark]!).split("\n");
    if (!tail.has(mark)) return lines.join("\n");
    const { element, where } = jsc.expected[mark]!;
    if (callerOf[element]) return callerOf[element]!(lines).join("\n");
    const user = usageOf[where];
    expect([mark, user]).not.toEqual([mark, undefined]);
    return [...lines.slice(0, 2), frameOf(user!), ...lines.slice(2)].join("\n");
  };

  it("the recorded stacks with a name on the first line: every element exact, as without the name", async () => {
    expect(await readAll(undefined, (mark) => named(jsc.stacks[mark]!))).toEqual(expectedOf());
  });

  it("tail calls whose caller is the app's code: no element gets a caller's line, with the exact argument, an argument off by 19 lines, or none", async () => {
    // The stacks really put a caller of the app's code right after the wrapper: a frame the old reader took as it was.
    for (const mark of tail) {
      const frame = frameOfStack(withCaller(mark)) as StackFrame;
      expect([mark, frame && frame.url.startsWith(`${ORIGIN}/src/`)]).toEqual([mark, true]);
    }
    const exact = score(await readAll(undefined, withCaller));
    expect(exact.wrong).toEqual([]);
    // The argument, proven by the module's other elements, places them all.
    expect(exact).toEqual({ exact: Object.keys(jsc.expected).length, refused: 0, wrong: [] });
    for (const argumentFor of [(_: string, where: string) => shift(where, 19, 0), () => null]) {
      const located = await readAll(argumentFor, withCaller);
      const { wrong, refused } = score(located);
      expect(wrong).toEqual([]);
      // Refused: exactly the tail calls (the elements with a frame of their own are exact).
      expect(refused).toBe(tail.size);
      for (const mark of tail) expect([mark, located[mark]]).toEqual([mark, "none (unread-stack)"]);
    }
  });
});

describe("Firefox's frames, left to prove since #1713, pass the proof", () => {
  it("every recorded Firefox element whose module is recorded is exact by its frame alone, with no argument to fall back on", async () => {
    let checked = 0;
    for (const recording of firefoxPages) {
      for (const [mark, { where, element }] of Object.entries(recording.expected)) {
        const url = moduleUrlOf(where);
        if (!(url in jsc.scripts)) continue; // the JavaScriptCore recording carries four of the fixture's modules
        const { capture, call } = fakeCapture();
        win[CAPTURE] = capture;
        const reader = createReact19Reader({
          uses: runtimeUses,
          maps: createMapLoader(async (u) => ({ ok: u in jsc.scripts, text: async () => jsc.scripts[u]?.text ?? "" })),
        });
        const type = element.split(".")[0]!;
        const props = { mark };
        call(props, type, recording.stacks[mark]!.replace(/\?v=\w+&inspa-raw/, ""), null, url);
        const node = host(type, props, null, null);
        reader.read(node, ROOT);
        await settle();
        const source = reader.read(node, ROOT);
        expect([recording.name, mark, source && source !== "stale" ? formatLocation(source) : `none (${reader.miss!(node, ROOT)})`]).toEqual([
          recording.name,
          mark,
          where,
        ]);
        checked++;
        delete win[CAPTURE];
      }
    }
    expect(checked).toBeGreaterThanOrEqual(5);
  });
});

describe("a refusal is remembered while nothing can change it (#1713)", () => {
  it("a refused row is settled: not read again on any later pass, whatever else its module proves by frames", async () => {
    const { capture, call } = fakeCapture();
    win[CAPTURE] = capture;
    // A module version whose code does not vouch for its arguments (#1704: every literal numbered 1000 lines off).
    const reader = createReact19Reader({
      uses: runtimeUses,
      maps: createMapLoader(async (url) => ({ ok: url in unprovenScripts, text: async () => unprovenScripts[url]?.text ?? "" })),
    });
    const shell = moduleUrlOf("src/layouts/AppShell.tsx:1:1");
    const tailStack = jsc.stacks[jsc.noCallSiteFrame!.find((mark) => jsc.expected[mark]!.element === "li")!]!;
    const props = { id: "row" };
    call(props, "span", tailStack, "src/layouts/AppShell.tsx:12:13", shell);
    const element = capture.lookup(props)!.element as { _debugStack?: unknown };
    let reads = 0;
    const holder = element._debugStack;
    Object.defineProperty(element, "_debugStack", { get: () => (reads++, holder) });
    const node = host("span", props, null, null);
    const pass = () => (reader.read(node, ROOT), reader.miss!(node, ROOT));
    pass();
    await settle();
    pass();
    await settle();
    expect(pass()).toBe("unread-stack");
    const once = reads;
    for (let i = 0; i < 5; i++) expect(pass()).toBe("unread-stack");
    expect(reads).toBe(once); // not parsed, mapped or checked again
    // An element of the same module version whose frame is proven and whose argument agrees: placed by its frame, and the row stays refused.
    const p = Object.keys(jsc.expected).find((mark) => jsc.expected[mark]!.element === "p" && jsc.expected[mark]!.where === "src/layouts/AppShell.tsx:8:9")!;
    const proofProps = { id: "proof" };
    call(proofProps, "p", jsc.stacks[p]!, "src/layouts/AppShell.tsx:8:9", shell);
    expect(formatLocation(reader.read(host("p", proofProps, null, null), ROOT) as never)).toBe("src/layouts/AppShell.tsx:8:9");
    expect(pass()).toBe("unread-stack");
    expect(reads).toBe(once);
  });
});

describe("one element at a time: what is not proven is not used", () => {
  const WHERE = "src/pages/DashboardPage.tsx";
  const URL_ = moduleUrlOf(`${WHERE}:1:1`);
  const stackOf = (element: string, where: string) => {
    const mark = Object.keys(jsc.expected).find(
      (m) => jsc.expected[m]!.element === element && jsc.expected[m]!.where === where && !jsc.noCallSiteFrame!.includes(m),
    )!;
    return jsc.stacks[mark]!;
  };
  /** Read one host element made by one call. */
  async function one(
    type: string,
    stack: string,
    argument: string | null,
    moduleUrl: string | null = URL_,
    prove = false,
    disprove = false,
    scripts: Record<string, { text: string }> = jsc.scripts,
  ) {
    const { capture, call } = fakeCapture();
    win[CAPTURE] = capture;
    const reader = createReact19Reader({
      uses: runtimeUses,
      maps: createMapLoader(async (url) => ({ ok: url in scripts, text: async () => scripts[url]?.text ?? "" })),
    });
    const props = { id: "x" };
    call(props, type, stack, argument, moduleUrl);
    const node = host(type, props, null, null);
    let proof: FakeFiber | null = null;
    if (prove) {
      // Another element of the same module version whose frame is proven and whose argument agrees: the <h1> at 10:9.
      const proofProps = { id: "proof" };
      call(proofProps, "h1", stackOf("h1", `${WHERE}:10:9`), `${WHERE}:10:9`, moduleUrl);
      proof = host("h1", proofProps, null, null);
    }
    let disproof: FakeFiber | null = null;
    if (disprove) {
      // And one whose frame is proven and whose argument is NOT where the frame maps to: the <p> at 11:9, numbered 19 lines too high.
      const disproofProps = { id: "disproof" };
      call(disproofProps, "p", stackOf("p", `${WHERE}:11:9`), `${WHERE}:30:9`, moduleUrl);
      disproof = host("p", disproofProps, null, null);
    }
    for (let i = 0; i < 3; i++) {
      if (proof) reader.read(proof, ROOT);
      if (disproof) reader.read(disproof, ROOT);
      reader.read(node, ROOT);
      await settle();
    }
    const source = reader.read(node, ROOT);
    return source && source !== "stale" ? formatLocation(source) : `none (${reader.miss!(node, ROOT)})`;
  }
  const li = jsc.stacks[jsc.noCallSiteFrame!.find((mark) => jsc.expected[mark]!.element === "li")!]!;
  const afterWrapper = (line: string) => [...li.split("\n").slice(0, 2), line].join("\n");
  const mapCall = li.split("\n")[3]!; // the frame of the `.map(` call in the same module: a caller, not the JSX

  it("the control: a proven frame, and a tail call whose argument the module has proven", async () => {
    expect(await one("h1", stackOf("h1", `${WHERE}:10:9`), `${WHERE}:10:9`)).toBe(`${WHERE}:10:9`);
    expect(await one("li", li, `${WHERE}:15:11`, URL_, true)).toBe(`${WHERE}:15:11`);
  });

  it("a caller's frame right after the wrapper, in the same module: no JSX tag is written there, so it is not used", async () => {
    expect(await one("li", afterWrapper(mapCall), null)).toBe("none (unread-stack)");
    // #1713: the same with a NAMED React frame, which used to be taken as the call site (DashboardPage.tsx, at the `.map(`).
    expect(await one("li", named(afterWrapper(mapCall)), null)).toBe("none (unread-stack)");
    expect(await one("li", named(afterWrapper(mapCall)), `${WHERE}:15:11`, URL_, true)).toBe(`${WHERE}:15:11`);
    // ... and with a proven argument the element is placed by the argument, not by that frame.
    expect(await one("li", afterWrapper(mapCall), `${WHERE}:15:11`, URL_, true)).toBe(`${WHERE}:15:11`);
  });

  it("a frame that maps to a tag of another name (the <ul> around the row): not used", async () => {
    const ul = stackOf("ul", `${WHERE}:13:7`).split("\n")[2]!;
    expect(await one("ul", afterWrapper(ul), null)).toBe(`${WHERE}:13:7`);
    expect(await one("li", afterWrapper(ul), null)).toBe("none (unread-stack)");
    expect(await one("li", named(afterWrapper(ul)), null)).toBe("none (unread-stack)"); // #1713
  });

  it("a frame in another module than the one that made the call: not used", async () => {
    const h1 = stackOf("h1", `${WHERE}:10:9`);
    expect(await one("h1", h1, null, moduleUrlOf("src/layouts/AppShell.tsx:1:1"))).toBe("none (unread-stack)");
    expect(await one("h1", h1, null, null)).toBe("none (unread-stack)");
    expect(await one("h1", named(h1), null, moduleUrlOf("src/layouts/AppShell.tsx:1:1"))).toBe("none (unread-stack)"); // #1713
  });

  it("a frame with the line and column of a JSX call of this module, but of another script: not used", async () => {
    // The numbers of the <h1> call in DashboardPage.tsx, in a frame of src/other.tsx: only the URL tells them apart.
    const h1 = stackOf("h1", `${WHERE}:10:9`);
    const elsewhere = h1
      .split("\n")
      .map((line, i) => (i === 2 ? line.replace("/src/pages/DashboardPage.tsx", "/src/other.tsx") : line))
      .join("\n");
    expect(elsewhere).not.toBe(h1);
    expect(await one("h1", elsewhere, null)).toBe("none (unread-stack)");
  });

  it("a tail call in a module whose code does not vouch for its arguments: never placed by its argument, not even a tag written once", async () => {
    const u = unprovenScripts; // every literal numbered 1000 lines off: each call disagrees with the map (#1704)
    // DashboardPage.tsx has one <li; before #1704 that alone placed it. The code no longer vouches, so it is not placed.
    expect(await one("li", li, `${WHERE}:15:11`, URL_, false, false, u)).toBe("none (unread-stack)");
    // ... nor with a frame of the module that agrees with its argument (the old proof (a)).
    expect(await one("li", li, `${WHERE}:15:11`, URL_, true, false, u)).toBe("none (unread-stack)");
    const shell = moduleUrlOf("src/layouts/AppShell.tsx:1:1");
    expect(await one("span", li, "src/layouts/AppShell.tsx:12:13", shell, false, false, u)).toBe("none (unread-stack)");
    // With the recorded code, which vouches: the <li is placed, and an argument off by a line is not.
    expect(await one("li", li, `${WHERE}:15:11`)).toBe(`${WHERE}:15:11`);
    expect(await one("li", li, `${WHERE}:16:11`)).toBe("none (unread-stack)");
  });

  it("#1704: a module version whose code maps every call to exactly its argument: the argument places a repeated tag, and still nothing else", async () => {
    const shell = moduleUrlOf("src/layouts/AppShell.tsx:1:1");
    // The two <span of AppShell.tsx, each at its own line, with no frame and no other element of the module.
    expect(await one("span", li, "src/layouts/AppShell.tsx:12:13", shell)).toBe("src/layouts/AppShell.tsx:12:13");
    expect(await one("span", li, "src/layouts/AppShell.tsx:16:13", shell)).toBe("src/layouts/AppShell.tsx:16:13");
    // The argument must still name a tag of the element's own name, at exactly its line and column.
    expect(await one("li", li, `${WHERE}:16:11`)).toBe("none (unread-stack)");
    expect(await one("svg", li, "src/layouts/AppShell.tsx:12:13", shell)).toBe("none (unread-stack)"); // a <span is no svg
    // A frame proven to disagree with the argument in that module still outweighs the code.
    expect(await one("li", li, `${WHERE}:15:11`, URL_, true, true)).toBe("none (unread-stack)");
  });

  it("a tail call in a module where the argument has been seen wrong once: no place from the argument, even where a tag of that name is written", async () => {
    expect(await one("li", li, `${WHERE}:15:11`, URL_, true, true)).toBe("none (unread-stack)");
  });

  it("a module with no source map: no-map", async () => {
    expect(await one("h1", stackOf("h1", `${WHERE}:10:9`).replaceAll("DashboardPage.tsx", "Gone.tsx"), null, `${ORIGIN}/src/pages/Gone.tsx`)).toBe(
      "none (no-map)",
    );
  });
});

const SAFARI_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Safari/605.1.15";
const FIREFOX_UA = "Mozilla/5.0 (X11; Linux x86_64; rv:155.0) Gecko/20100101 Firefox/155.0";

describe("#1704: an element placed through its usage for want of a stack frame says so", () => {
  it("the usage of a refused tail call carries `unread-stack`, and the selection and the UI get it", async () => {
    const { capture, call } = fakeCapture();
    win[CAPTURE] = capture;
    // Module versions whose code proves nothing (#1704), so that the <svg> root of Icon (a tail call) is refused.
    const reader = createReact19Reader({
      uses: runtimeUses,
      maps: createMapLoader(async (url) => ({ ok: url in unprovenScripts, text: async () => unprovenScripts[url]?.text ?? "" })),
    });
    const svgMark = jsc.noCallSiteFrame!.find((mark) => jsc.expected[mark]!.element === "svg")!;
    const iconMark = Object.keys(jsc.expected).find(
      (mark) => jsc.expected[mark]!.element === "<Icon>" && jsc.expected[mark]!.where === "src/layouts/AppShell.tsx:11:13",
    )!;
    function Icon() {}
    function AppShell() {}
    const page = fiber(0, AppShell, {}, null, null);
    const iconProps = { name: "gear" };
    call(iconProps, Icon, jsc.stacks[iconMark]!, "src/layouts/AppShell.tsx:11:13", moduleUrlOf("src/layouts/AppShell.tsx:1:1"));
    const instance = fiber(0, Icon, iconProps, page, page);
    const svgProps = { viewBox: "0 0 1 1" };
    // No argument (a toolchain that passes none, or one that cannot be proven): only the usage is left.
    call(svgProps, "svg", jsc.stacks[svgMark]!, null, moduleUrlOf("src/ui/Icon.tsx:1:1"));
    const svg = host("svg", svgProps, instance, instance);
    for (let i = 0; i < 3; i++) {
      reader.read(svg, ROOT);
      reader.usage!(svg, ROOT);
      await settle();
    }
    expect(reader.miss!(svg, ROOT)).toBe("unread-stack");
    const usage = reader.usage!(svg, ROOT) as UsageSource;
    expect([formatLocation(usage), usage.component, usage.ownMiss]).toEqual(["src/layouts/AppShell.tsx:11:13", "Icon", "unread-stack"]);
    // What the selection carries (protocol), as the stamper notes it, and as the UI receives it.
    const el = svg.stateNode as Element;
    el.setAttribute("data-inspa-usage-of", "Icon");
    notePlacement(el, { usageOf: { component: "Icon", defined: usage.defined, instance, reason: usage.ownMiss } });
    expect(usageOfElement(el, SAFARI_UA)).toEqual({ component: "Icon", from: "unknown", reason: "unread-stack", engine: "webkit" });
    expect(usageOfElement(el, FIREFOX_UA)).toEqual({ component: "Icon", from: "unknown", reason: "unread-stack", engine: "firefox" });
    expect(parseUsageOf({ component: "Icon", from: "unknown", reason: "unread-stack", engine: "webkit" })).toEqual({
      component: "Icon",
      from: "unknown",
      reason: "unread-stack",
      engine: "webkit",
    });
    expect(parseUsageOf({ component: "Icon", from: "unknown", reason: "unread-stack", engine: "opera" })).toEqual({
      component: "Icon",
      from: "unknown",
      reason: "unread-stack",
    });
    expect(parseUsageOf({ component: "Icon", from: "unknown", reason: "no-capture" })).toEqual({ component: "Icon", from: "unknown" });
    expect(parseUsageOf({ component: "Icon", from: "package", package: "x", reason: "unread-stack" })).toEqual({
      component: "Icon",
      from: "package",
      package: "x",
    });
    // Any other reason is not carried: "made in code or by a library" stays true for those.
    notePlacement(el, { usageOf: { component: "Icon", defined: { from: "unknown" }, instance, reason: "no-capture" } });
    expect(usageOfElement(el, SAFARI_UA)).toEqual({ component: "Icon", from: "unknown" });
  });
});

describe("tagCount: how many times a tag is written in a module's file", () => {
  const url = moduleUrlOf("src/pages/DashboardPage.tsx:1:1");
  /** The recorded module's own map, with lines added at the END of the text it carries (so that no mapping moves). */
  const mapWith = (...added: string[]) => {
    const text = jsc.scripts[url]!.text;
    const json = JSON.parse(textOfDataUrl(sourceMappingUrlOf(text)!)!) as { sourcesContent: string[] };
    json.sourcesContent[0] += added.map((line) => `${line}\n`).join("");
    return decodeSourceMap(JSON.stringify(json), url)!;
  };
  const count = (map: ReturnType<typeof mapWith>, tag: string) => tagCount(map, "src/pages/DashboardPage.tsx", ROOT, tag);

  it("counts the JSX elements of a tag, and not a longer tag that starts the same", () => {
    const map = mapWith();
    expect(count(map, "li")).toBe(1);
    expect(count(map, "span")).toBe(1);
    expect(count(map, "Icon")).toBe(1);
    expect(count(map, "Link")).toBe(1);
    expect(count(map, "l")).toBe(0);
    expect(count(map, "table")).toBe(0);
    expect(tagCount(map, "src/other.tsx", ROOT, "li")).toBe(1); // a Vite module's map is of its one file
  });

  it("leaves out a tag named in a comment, and nothing else: a tag in a string still counts", () => {
    expect(count(mapWith("/** Each row is an <li> with a <span> for the name. */", "// see the <li> above", " * and the <li> again"), "li")).toBe(1);
    expect(count(mapWith('const html = "<li>";'), "li")).toBe(2);
    expect(count(mapWith("  return <li />;"), "li")).toBe(2); // not a comment's line: it counts, mapping or not
  });

  it("an element on a line that looks like a comment is still counted when a mapping points at it", () => {
    // In the recorded text the <li is at 15:11 and has a mapping. Make its line look like a comment's: it must still count.
    const text = jsc.scripts[url]!.text;
    const json = JSON.parse(textOfDataUrl(sourceMappingUrlOf(text)!)!) as { sourcesContent: string[] };
    const lines = json.sourcesContent[0]!.split("\n");
    expect(lines[14]!.slice(10, 13)).toBe("<li");
    lines[14] = `        //${lines[14]!.slice(10)}`; // same column for the <li
    json.sourcesContent[0] = lines.join("\n");
    const map = decodeSourceMap(JSON.stringify(json), url)!;
    expect(count(map, "li")).toBe(1);
  });
});

describe("what the page says (#1688)", () => {
  const SAFARI = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Safari/605.1.15";
  const WKWEBVIEW = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
  const FIREFOX = "Mozilla/5.0 (X11; Linux x86_64; rv:155.0) Gecko/20100101 Firefox/155.0";
  const CHROME = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36";
  // Playwright's Chromium without a window (the compat harness, CI): `HeadlessChrome/`, and AppleWebKit/ like every Chromium.
  const HEADLESS = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/153.0.7680.0 Safari/537.36";
  const EDGE = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36 Edg/153.0.0.0";
  // Chrome and Firefox on iOS run on WebKit, as every iOS browser does.
  const CHROME_IOS =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/153.0.7680.0 Mobile/15E148 Safari/604.1";
  const FIREFOX_IOS =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/155.0 Mobile/15E148 Safari/605.1.15";
  const counts = (reason: string) => Object.fromEntries([...MISS_REASONS.map((r) => [r, r === reason ? 12 : 0]), ["pending", 0]]) as UnstampedCounts;

  it("names the browser and its engine as far as the user agent tells (#1713: headless Chrome is Chrome, Chrome on iOS is WebKit)", () => {
    expect(browserName(SAFARI)).toMatch(/Safari/);
    expect(browserName(WKWEBVIEW)).toMatch(/WebKit.*desktop app/);
    expect(browserName(FIREFOX)).toMatch(/Firefox/);
    expect(browserName(CHROME)).toMatch(/Chrom/);
    expect(browserName(HEADLESS)).toBe("This browser (headless Chrome)");
    expect(browserName(EDGE)).toMatch(/Chromium/);
    expect(browserName(CHROME_IOS)).toBe("This browser (Chrome on iOS, which runs on WebKit, the engine of Safari)");
    expect(browserName(FIREFOX_IOS)).toBe("This browser (Firefox on iOS, which runs on WebKit, the engine of Safari)");
    expect(browserName("")).toBe("This browser");
    const engines = [SAFARI, WKWEBVIEW, FIREFOX, CHROME, HEADLESS, EDGE, CHROME_IOS, FIREFOX_IOS, ""].map(browserEngine);
    expect(engines).toEqual(["webkit", "webkit", "firefox", "chromium", "chromium", "chromium", "webkit", "webkit", "unknown"]);
  });

  it("a stack that cannot be read: says so, names the browser, and never says to update React", () => {
    for (const ua of [SAFARI, WKWEBVIEW, FIREFOX, CHROME, HEADLESS, CHROME_IOS, ""]) {
      const element = whyNotSelectable({ reason: "unread-stack", defined: { from: "unknown" } }, ua);
      const page = whyNoSource(19, ROOT, counts("unread-stack"), ua);
      for (const text of [element, page]) {
        expect(text.startsWith(browserName(ua))).toBe(true);
        expect(text).toMatch(/does not give Inspa a stack it can read/);
        expect(text).not.toMatch(/update react|version of react/i);
        expect(text).toMatch(/npx inspa init/);
      }
    }
  });

  it("only in WebKit (or a browser it cannot name) does it say to open the session in Chrome or Firefox; in Chrome and Firefox it says what helps there (#1713)", () => {
    for (const ua of [SAFARI, WKWEBVIEW, CHROME_IOS, FIREFOX_IOS, ""]) {
      for (const text of [whyNotSelectable({ reason: "unread-stack", defined: { from: "unknown" } }, ua), whyNoSource(19, ROOT, counts("unread-stack"), ua)]) {
        expect([ua, text]).toEqual([ua, expect.stringMatching(/Open this session in Chrome or Firefox/)]);
      }
    }
    for (const ua of [CHROME, HEADLESS, EDGE, FIREFOX]) {
      for (const text of [whyNotSelectable({ reason: "unread-stack", defined: { from: "unknown" } }, ua), whyNoSource(19, ROOT, counts("unread-stack"), ua)]) {
        expect([ua, text]).toEqual([ua, expect.not.stringMatching(/Chrome or Firefox/)]);
        expect([ua, text]).toEqual([
          ua,
          expect.stringMatching(/build plugin \(npx inspa init\), which finds where elements are written without reading stacks/),
        ]);
      }
    }
  });

  it("no stack at all is React 19.0's doing, and only that sentence mentions updating React", () => {
    const element = whyNotSelectable({ reason: "no-stack", defined: { from: "unknown" } }, SAFARI);
    expect(element).toMatch(/React 19\.0 records none \(React 19\.1 and later do\)/);
    const counts = Object.fromEntries([...MISS_REASONS.map((reason) => [reason, reason === "no-stack" ? 12 : 0]), ["pending", 0]]) as UnstampedCounts;
    expect(whyNoSource(19, ROOT, counts, SAFARI)).toMatch(/React 19\.0 records none \(React 19\.1 and later do\)/);
  });
});
