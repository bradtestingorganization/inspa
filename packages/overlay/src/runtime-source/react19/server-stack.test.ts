// @vitest-environment jsdom
/**
 * #1372: an element a Server Component made on Next's App Router is located through the stack React
 * replayed from the server and the module map Next's dev server hands out (`/__nextjs_source-map`).
 * The stacks are the ones recorded on e2e/fixtures/next-app-routes (Next 15.5, webpack, React 19.1).
 */
import { afterEach, describe, expect, it } from "vitest";
import { hashSource } from "../hash.js";
import { setSourceVersions, type SourceVersions } from "../versions.js";
import { clearBundlerGlobals } from "../test/page-globals.js";
import type { MapLoader } from "./maps.js";
import { createReact19Reader } from "./reader.js";
import { decodeSourceMap } from "./sourcemap.js";
import { frameOfStack, serverFrameOfStack } from "./stack.js";

const ROOT = "/Users/dev/app";
const CLIENT =
  "webpack-internal:///(app-pages-browser)/../../node_modules/next/dist/compiled/react-server-dom-webpack/cjs/react-server-dom-webpack-client.browser.development.js";
const serverStack = (...frames: string[]) =>
  [
    "Error: react-stack-top-frame",
    `    at fakeJSXCallSite (${CLIENT}:2623:14)`,
    ...frames.map((f) => `    at ${f}`),
    `    at Object.react_stack_bottom_frame (${CLIENT}:3448:12)`,
  ].join("\n");

const H1 = serverStack("InvoicesPage (about://React/Server/webpack-internal:///(rsc)/./app/invoices/page.tsx?11:31:88)");
const TD = serverStack(
  "eval (about://React/Server/webpack-internal:///(rsc)/./app/invoices/page.tsx?17:78:112)",
  "Array.map (<anonymous>:1:18)",
  "InvoicesPage (about://React/Server/webpack-internal:///(rsc)/./app/invoices/page.tsx?18:76:44)",
);

describe("serverFrameOfStack", () => {
  it("reads the server module and position of a Server Component's JSX call", () => {
    expect(frameOfStack(H1)).toBe("server");
    expect(serverFrameOfStack(H1)).toEqual({ url: "webpack-internal:///(rsc)/./app/invoices/page.tsx", line: 31, column: 88 });
    // A row of a `.map()`: the arrow function's frame, not the component's.
    expect(serverFrameOfStack(TD)).toEqual({ url: "webpack-internal:///(rsc)/./app/invoices/page.tsx", line: 78, column: 112 });
    // React before 19.1 named the environment under `rsc://`; Turbopack's server modules are files.
    expect(serverFrameOfStack(serverStack("Page (rsc://React/Server/file:///Users/dev/app/.next/server/chunks/ssr/app_page.js?3:12:7)"))).toEqual({
      url: "file:///Users/dev/app/.next/server/chunks/ssr/app_page.js",
      line: 12,
      column: 7,
    });
  });

  it("is null for a client element's stack, React's placeholder, or a frame that is not a server one", () => {
    expect(
      serverFrameOfStack(["Error: react-stack-top-frame", "    at exports.jsxDEV (http://x/react.js:1:1)", "    at A (http://x/src/A.tsx:2:10)"].join("\n")),
    ).toBeNull();
    expect(serverFrameOfStack(["Error: react-stack-top-frame", "    at UnknownOwner (http://x/react.js:1:1)"].join("\n"))).toBeNull();
    expect(serverFrameOfStack(serverStack("Page (http://x/src/page.tsx:2:10)"))).toBeNull();
    expect(serverFrameOfStack(undefined)).toBeNull();
  });
});

describe("the React 19 reader on a Server Component's element (#1372)", () => {
  const w = window as unknown as Record<string, unknown>;
  afterEach(() => {
    clearBundlerGlobals();
    delete w.__next_f;
    setSourceVersions(window, null);
    document.body.innerHTML = "";
  });

  const PAGE = ["export default function Page() {", "  return (", "    <h1>Invoices</h1>", "  );", "}", ""].join("\n");
  // Generated line 2, column 10 (1-based) → app/page.tsx line 3, column 5: the `<` of `<h1`.
  const MAP = JSON.stringify({ version: 3, sources: [`file://${ROOT}/app/page.tsx`], sourcesContent: [PAGE], mappings: ";SAEI" });
  const STACK = serverStack("Page (about://React/Server/webpack-internal:///(rsc)/./app/page.tsx?3:2:10)");

  function serverFiber(stack = STACK) {
    const el = document.createElement("h1");
    document.body.append(el);
    const props = { children: "Invoices" };
    const fiber: Record<string, unknown> = {
      tag: 5,
      type: "h1",
      stateNode: el,
      memoizedProps: props,
      return: null,
      child: null,
      sibling: null,
      alternate: null,
      _debugOwner: { name: "Page", env: "Server", key: null, owner: null },
      _debugStack: { stack },
    };
    (el as unknown as Record<string, unknown>)["__reactProps$t"] = props;
    (el as unknown as Record<string, unknown>)["__reactFiber$t"] = fiber;
    return fiber;
  }

  function loader() {
    const asked: string[] = [];
    const maps: MapLoader = {
      load: async () => null,
      loadMap: async (url) => {
        asked.push(url);
        return decodeSourceMap(MAP, url);
      },
    };
    return { maps, asked };
  }

  it("is located through the module's map from Next's dev server, named for its Server Component", async () => {
    w.__next_f = [];
    const { maps, asked } = loader();
    const reader = createReact19Reader({ maps });
    const updated = new Promise<void>((resolve) => reader.onUpdate!(resolve));
    const fiber = serverFiber();
    expect(reader.read(fiber, ROOT)).toBeNull();
    expect(reader.miss!(fiber, ROOT)).toBe("pending");
    await updated;
    expect(asked).toHaveLength(1);
    expect(new URL(asked[0]!).pathname).toBe("/__nextjs_source-map");
    expect(new URL(asked[0]!).searchParams.get("filename")).toBe("webpack-internal:///(rsc)/./app/page.tsx");
    expect(reader.read(fiber, ROOT)).toMatchObject({ file: "app/page.tsx", line: 3, column: 5, component: "Page", usage: null });
    expect(reader.miss!(fiber, ROOT)).toBeNull();
  });

  it("only the root of what a Server Component drew has the place another Server Component uses it", async () => {
    w.__next_f = [];
    const page = PAGE.replace("<h1>Invoices</h1>", '<Title text="Invoices" />');
    const mapOf = (file: string, text: string) =>
      JSON.stringify({ version: 3, sources: [`file://${ROOT}/${file}`], sourcesContent: [text], mappings: ";SAEI" });
    const maps: MapLoader = {
      load: async () => null,
      loadMap: async (url) => decodeSourceMap(url.includes("Title") ? mapOf("components/Title.tsx", PAGE) : mapOf("app/page.tsx", page), url),
    };
    const reader = createReact19Reader({ maps });
    const stack = [["Page", "webpack-internal:///(rsc)/./app/page.tsx", 2, 10, 1, 1, false]];
    const title = { name: "Title", env: "Server", key: null, owner: null, stack };
    const own = serverStack("Title (about://React/Server/webpack-internal:///(rsc)/./components/Title.tsx?3:2:10)");
    const root = { ...serverFiber(own), _debugOwner: title };
    // Another part of the same use, whose description came as a copy.
    const inside = { ...serverFiber(own), _debugOwner: { ...title, stack: stack.map((f) => [...f]) }, return: root };
    const updated = new Promise<void>((resolve) => reader.onUpdate!(resolve));
    reader.read(root, ROOT);
    await updated;
    reader.read(root, ROOT); // its own place is known: the page's map is asked for
    await new Promise((r) => setTimeout(r, 0));
    expect(reader.read(root, ROOT)).toMatchObject({ file: "components/Title.tsx", component: "Title", usage: { file: "app/page.tsx", line: 3, column: 5 } });
    expect(reader.read(inside, ROOT)).toMatchObject({ component: "Title", usage: null });
  });

  it("the root of a Client Component that a Server Component uses has its place in the server file as its usage", async () => {
    w.__next_f = [];
    const page = PAGE.replace("<h1>Invoices</h1>", '<List title="Invoices" />');
    const mapOf = (file: string, text: string) =>
      JSON.stringify({ version: 3, sources: [`file://${ROOT}/${file}`], sourcesContent: [text], mappings: ";SAEI" });
    const asked: string[] = [];
    const maps: MapLoader = {
      load: async () => null,
      loadMap: async (url) => (asked.push(url), decodeSourceMap(url.includes("List") ? mapOf("components/List.tsx", PAGE) : mapOf("app/page.tsx", page), url)),
    };
    const reader = createReact19Reader({ maps });
    const h1 = serverFiber(serverStack("List (about://React/Server/webpack-internal:///(rsc)/./components/List.tsx?3:2:10)"));
    const list = { ...serverFiber(), tag: 0, type: function List() {}, stateNode: null, memoizedProps: { title: "Invoices" } };
    // Next 15.5 with React 19.2: the page came before List's code did, so the stack is as the server sent it.
    Object.assign(list, { _debugStack: [["Page", "webpack-internal:///(rsc)/./app/page.tsx", 2, 10, 1, 1, false]] });
    Object.assign(h1, { return: list, _debugOwner: list });
    for (let i = 0; i < 3; i++) {
      reader.read(h1, ROOT);
      await new Promise((r) => setTimeout(r));
    }
    expect(reader.read(h1, ROOT)).toMatchObject({
      file: "components/List.tsx",
      component: "List",
      usage: { file: "app/page.tsx", line: 3, column: 5 },
    });

    // The server sent the page again: the fiber keeps the old stack, and the new element is in what Flight waited for.
    const stack = serverStack("Page (about://React/Server/webpack-internal:///(rsc)/./app/moved.tsx?9:2:10)");
    const props = { title: "Bills" };
    const lazy = (value: unknown) => ({ _payload: { status: "fulfilled", value } });
    const view = { tag: 0, type: function View() {}, memoizedProps: { children: lazy(lazy({ props, _debugStack: { stack } })) }, return: null, child: list };
    Object.assign(list, { memoizedProps: props, return: view });
    reader.read(h1, ROOT);
    await new Promise((r) => setTimeout(r));
    expect(asked.some((url) => url.includes("moved.tsx"))).toBe(true);
    expect(reader.read(h1, ROOT)).toMatchObject({ usage: { file: "app/page.tsx", line: 3, column: 5 } });
  });

  it("an element of a package's Client Component is picked where the Server Component uses it (`<Image>` of next/image)", async () => {
    w.__next_f = [];
    const page = PAGE.replace("<h1>Invoices</h1>", '<Image src="/a.png" />');
    const maps: MapLoader = {
      load: async () => null,
      loadMap: async (url) =>
        decodeSourceMap(JSON.stringify({ version: 3, sources: [`file://${ROOT}/app/page.tsx`], sourcesContent: [page], mappings: ";SAEI" }), url),
    };
    const reader = createReact19Reader({ maps });
    w.__INSPA_R19__ = { lookup: () => undefined };
    const img = serverFiber();
    const image = { ...serverFiber(), tag: 11, type: { render: function Image() {} }, stateNode: null, memoizedProps: { src: "/a.png" } };
    Object.assign(img, {
      type: "img",
      return: image,
      _debugOwner: image,
      _debugStack: { stack: "Error: react-stack-top-frame\n    at exports.jsx (http://x/react.js:1:1)" },
    });
    for (let i = 0; i < 3; i++) {
      reader.usage!(img, ROOT);
      await new Promise((r) => setTimeout(r));
    }
    expect(reader.usage!(img, ROOT)).toMatchObject({ file: "app/page.tsx", line: 3, column: 5 });
    delete w.__INSPA_R19__;
  });

  it("stays `server` off Next's App Router, or when the dev server has no map for the module", async () => {
    const { maps, asked } = loader();
    const reader = createReact19Reader({ maps });
    const fiber = serverFiber();
    expect(reader.read(fiber, ROOT)).toBeNull();
    expect(reader.miss!(fiber, ROOT)).toBe("server");
    expect(asked).toHaveLength(0);

    w.__next_f = [];
    const none = createReact19Reader({ maps: { load: async () => null, loadMap: async () => null } });
    const updated = new Promise<void>((resolve) => none.onUpdate!(resolve));
    const other = serverFiber(serverStack("Page (about://React/Server/webpack-internal:///(rsc)/./app/other.tsx?1:2:10)"));
    expect(none.miss!(other, ROOT)).toBe("pending");
    await updated;
    expect(none.read(other, ROOT)).toBeNull();
    expect(none.miss!(other, ROOT)).toBe("server");
  });

  it("after the page file changes, the module's map is fetched again before an element is placed through it", async () => {
    w.__next_f = [];
    // The file moved its `<h1` a line down; the same map URL then gives the map of the new text.
    const MOVED = ["export default function Page() {", "  return (", "    // a line above", "    <h1>Invoices</h1>", "  );", "}", ""].join("\n");
    const MAP_MOVED = JSON.stringify({ version: 3, sources: [`file://${ROOT}/app/page.tsx`], sourcesContent: [MOVED], mappings: ";SAGI" });
    let text = PAGE;
    const versions: SourceVersions = {
      available: true,
      current: (file) => (file === "app/page.tsx" ? hashSource(text) : null),
      validSince: () => 0,
      clock: () => 0,
      invalidate: () => {},
      onUpdate: () => () => {},
    };
    setSourceVersions(window, versions);
    let served = MAP;
    const asked: string[] = [];
    const reader = createReact19Reader({
      serverWaitMs: 0,
      maps: {
        load: async () => null,
        loadMap: async (url) => {
          asked.push(url);
          return decodeSourceMap(served, url);
        },
      },
    });
    const next = () =>
      new Promise<void>((resolve) => {
        const off = reader.onUpdate!(() => {
          off();
          resolve();
        });
      });

    let updated = next();
    expect(reader.miss!(serverFiber(), ROOT)).toBe("pending");
    await updated;
    expect(reader.read(serverFiber(), ROOT)).toMatchObject({ file: "app/page.tsx", line: 3, column: 5 });

    // The agent edits the page; the server sends the page again, made from the new text.
    text = MOVED;
    served = MAP_MOVED;
    const moved = serverFiber();
    updated = next();
    expect(reader.miss!(moved, ROOT)).toBe("pending");
    await updated;
    expect(asked).toHaveLength(2);
    expect(reader.read(moved, ROOT)).toMatchObject({ file: "app/page.tsx", line: 4, column: 5 });

    // A map that is still the old one is fetched once for that version, never in a loop: no location, `stale`.
    text = `${MOVED}// again\n`;
    const again = serverFiber();
    updated = next();
    expect(reader.miss!(again, ROOT)).toBe("pending");
    await updated;
    expect(reader.read(again, ROOT)).toBe("stale");
    expect(reader.miss!(again, ROOT)).toBe("stale");
    expect(asked).toHaveLength(3);

    // The dev server built the module again and sent the page again: the new render's stack asks once more.
    served = JSON.stringify({ version: 3, sources: [`file://${ROOT}/app/page.tsx`], sourcesContent: [text], mappings: ";SAGI" });
    const rebuilt = serverFiber();
    updated = next();
    expect(reader.miss!(rebuilt, ROOT)).toBe("pending");
    await updated;
    expect(asked).toHaveLength(4);
    expect(reader.read(rebuilt, ROOT)).toMatchObject({ file: "app/page.tsx", line: 4, column: 5 });
    // An element of the earlier render keeps the place it was settled at, of the text it was made from: stale.
    expect(reader.read(moved, ROOT)).toBe("stale");
  });

  it("on Turbopack, reads a new render through a new map of its chunk, and never places an element in another file", async () => {
    w.__next_f = [];
    const DATA = ["export const data = [", "  1,", "  2,", "];", ""].join("\n");
    // One chunk, two files, both with the text they have on disk. The edit moved the page's `<h1` from line 2 to line 3 of the chunk.
    const chunk = (mappings: string) =>
      JSON.stringify({ version: 3, sources: [`file://${ROOT}/app/page.tsx`, `file://${ROOT}/app/data.ts`], sourcesContent: [PAGE, DATA], mappings });
    let served = chunk(";SAEI;SCDF");
    let renders = 0;
    setSourceVersions(window, {
      available: true,
      current: (file) => hashSource(file === "app/page.tsx" ? PAGE : DATA),
      validSince: () => 0,
      clock: () => 0,
      renders: () => renders,
      invalidate: () => {},
      onUpdate: () => () => {},
    });
    const reader = createReact19Reader({ maps: { load: async () => null, loadMap: async (url) => decodeSourceMap(served, url) } });
    const settled = async (fiber: unknown) => {
      if (reader.miss!(fiber, ROOT) === "pending") await new Promise<void>((resolve) => reader.onUpdate!(resolve));
      return reader.read(fiber, ROOT);
    };
    const at = (line: number) => serverFiber(serverStack(`Page (about://React/Server/file://${ROOT}/.next/server/chunks/ssr/app.js?3:${line}:10)`));
    const before = at(2);
    expect(await settled(before)).toMatchObject({ file: "app/page.tsx", line: 3 });
    // Through the old map, line 3 of the chunk is in data.ts.
    expect(await settled(at(3))).toBeNull();
    renders = 1;
    served = chunk(";SCEE;SDAE");
    expect(await settled(at(3))).toMatchObject({ file: "app/page.tsx", line: 3 });
    expect(await settled(before)).toMatchObject({ file: "app/page.tsx", line: 3 });
  });
});
