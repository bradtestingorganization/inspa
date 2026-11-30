// @vitest-environment jsdom
// #851: a deployed preview's locations are read against the folder it was built in, once the proxy has said which.
import { afterEach, describe, expect, it, vi } from "vitest";
import { findBuildRoot, forgetNotedOutside, noteOutside, recordedOutside, sourceRoot } from "./build-root.js";

/** An element with a React 18 fiber whose parent fiber's `_debugSource` names `fileName`. */
function rendered(fileName: string): HTMLElement {
  const el = document.createElement("h1");
  (el as unknown as Record<string, unknown>)["__reactFiber$abc"] = {
    _debugSource: null,
    return: { _debugSource: { fileName, lineNumber: 3, columnNumber: 7 } },
  };
  document.body.appendChild(el);
  return el;
}

const setMeta = (meta: Record<string, unknown> | undefined) => {
  (window as unknown as { __INSPA__?: unknown }).__INSPA__ = meta;
};

afterEach(() => {
  document.body.innerHTML = "";
  setMeta(undefined);
  vi.restoreAllMocks();
});

describe("sourceRoot", () => {
  it("is the build's folder when known, else the project root", () => {
    expect(sourceRoot({ root: "/clone", buildRoot: "/vercel/path0" })).toBe("/vercel/path0");
    expect(sourceRoot({ root: "/clone" })).toBe("/clone");
    expect(sourceRoot(undefined)).toBeUndefined();
  });
});

describe("recordedOutside", () => {
  it("finds a name React recorded outside the root, skipping the root itself and node_modules", () => {
    rendered("/clone/src/Inside.tsx");
    rendered("/vercel/path0/node_modules/lib/x.js");
    expect(recordedOutside(document, "/clone")).toBeNull();
    rendered("/vercel/path0/src/App.tsx");
    expect(recordedOutside(document, "/clone")).toBe("/vercel/path0/src/App.tsx");
  });
});

describe("noteOutside (React 19: names the reader read)", () => {
  it("keeps the first absolute name outside the root per root; skips the root, node_modules and names that are not absolute", () => {
    forgetNotedOutside();
    noteOutside("/clone/src/Inside.tsx", "/clone");
    noteOutside("/vercel/path0/node_modules/lib/x.js", "/clone");
    noteOutside("[project]/src/A.tsx", "/clone");
    noteOutside("http://127.0.0.1:3000/src/A.tsx", "/clone");
    noteOutside("src/A.tsx", "/clone");
    expect(recordedOutside(document, "/clone")).toBeNull();
    noteOutside("file:///vercel/path0/src/App.tsx?v=1", "/clone");
    noteOutside("/vercel/path0/src/Other.tsx", "/clone");
    expect(recordedOutside(document, "/clone")).toBe("/vercel/path0/src/App.tsx");
    expect(recordedOutside(document, "/elsewhere")).toBeNull();
    // A React 18 fiber's name comes first.
    rendered("/build/src/Old.tsx");
    expect(recordedOutside(document, "/clone")).toBe("/build/src/Old.tsx");
    forgetNotedOutside();
  });

  it("findBuildRoot asks the proxy with a noted name when no fiber records one", async () => {
    forgetNotedOutside();
    noteOutside("/vercel/path0/src/app/page.tsx", "/clone");
    const meta: Record<string, unknown> = { root: "/clone", sourceRev: "/__inspa/rev", buildRootPath: "/__inspa/build-root" };
    setMeta(meta);
    const fetch = vi.spyOn(window, "fetch").mockImplementation(async () => new Response(JSON.stringify({ buildRoot: "/vercel/path0" })));
    expect(await findBuildRoot(window, document)).toBe(true);
    expect(fetch.mock.calls[0]![0]).toBe(`/__inspa/build-root?f=${encodeURIComponent("/vercel/path0/src/app/page.tsx")}`);
    expect(meta.buildRoot).toBe("/vercel/path0");
    forgetNotedOutside();
  });
});

describe("findBuildRoot", () => {
  it("asks the proxy once with that name and sets window.__INSPA__.buildRoot", async () => {
    rendered("/vercel/path0/src/App.tsx");
    const meta: Record<string, unknown> = { root: "/clone", sourceRev: "/__inspa/rev", buildRootPath: "/__inspa/build-root" };
    setMeta(meta);
    const fetch = vi.spyOn(window, "fetch").mockImplementation(async () => new Response(JSON.stringify({ buildRoot: "/vercel/path0" })));
    expect(await findBuildRoot(window, document)).toBe(true);
    expect(fetch.mock.calls[0]![0]).toBe(`/__inspa/build-root?f=${encodeURIComponent("/vercel/path0/src/App.tsx")}`);
    expect(meta.buildRoot).toBe("/vercel/path0");
    // Known now: not asked again.
    expect(await findBuildRoot(window, document)).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("does nothing on a page the proxy does not serve, and sets nothing when the proxy finds no folder", async () => {
    rendered("/vercel/path0/src/App.tsx");
    const fetch = vi.spyOn(window, "fetch").mockImplementation(async () => new Response(JSON.stringify({ buildRoot: null })));
    setMeta({ root: "/clone" });
    expect(await findBuildRoot(window, document)).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
    const meta: Record<string, unknown> = { root: "/clone", sourceRev: "/__inspa/rev", buildRootPath: "/__inspa/build-root" };
    setMeta(meta);
    expect(await findBuildRoot(window, document)).toBe(false);
    expect(meta.buildRoot).toBeUndefined();
  });
});
