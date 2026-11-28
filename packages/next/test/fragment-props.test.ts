// @vitest-environment jsdom
// #1733: what the loader emits for a component that hands its props on to a Fragment, rendered by React itself.
// React checks a Fragment's props in its client renderer (react-dom/client), so that is what runs here.
import * as React from "react";
import { act } from "react";
import * as jsxDevRuntime from "react/jsx-dev-runtime";
import * as jsxRuntime from "react/jsx-runtime";
import { createRoot } from "react-dom/client";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import inspaLoader, { type LoaderContext } from "../src/loader.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROOT = "/projects/shop";

/** The loader's output for `rel`, compiled as Next compiles it in dev (the automatic JSX runtime), and run. */
function load(rel: string, source: string, modules: Record<string, unknown>): Record<string, unknown> {
  let out = "";
  const ctx: LoaderContext = {
    resourcePath: `${ROOT}/${rel}`,
    rootContext: ROOT,
    getOptions: () => ({}),
    callback: (err, code) => {
      if (err) throw err;
      out = code!;
    },
  };
  inspaLoader.call(ctx, source);
  const js = ts.transpileModule(out, { compilerOptions: { jsx: ts.JsxEmit.ReactJSXDev, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }, fileName: rel }).outputText;
  const all: Record<string, unknown> = { react: React, "react/jsx-runtime": jsxRuntime, "react/jsx-dev-runtime": jsxDevRuntime, ...modules };
  const exports: Record<string, unknown> = {};
  new Function("require", "exports", "module", js)((id: string) => all[id], exports, { exports });
  return exports;
}

/** next/link, as far as this needs: an <a> with every prop it is given. */
function Link(props: Record<string, unknown>) {
  return React.createElement("a", props);
}

const LIST = [
  `"use client";`,
  `import { Fragment } from "react";`,
  `export function List({ as: Tag = Fragment, children, ...rest }) {`,
  `  return <Tag {...rest}>{children}</Tag>;`,
  `}`,
  ``,
].join("\n");

const PAGE = [
  `import { List } from "./List";`,
  `import Link from "next/link";`,
  `export function Page() {`,
  `  return (`,
  `    <main>`,
  `      <List><span className="bare">x</span></List>`,
  `      <List as={Link} href="/x" className="as-link">y</List>`,
  `    </main>`,
  `  );`,
  `}`,
  ``,
].join("\n");

describe("a component that hands its props on to a Fragment, with the loader (#1733)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("logs no React error, and the <a> of `as={Link}` keeps its usage stamp", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const list = load("components/List.tsx", LIST, {});
    const page = load("app/page.tsx", PAGE, { "./List": list, "next/link": { default: Link, __esModule: true } });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(React.createElement(page.Page as () => React.ReactElement)));
    expect(errors.mock.calls.map((args) => args.join(" "))).toEqual([]);
    const col = (line: number, text: string) => PAGE.split("\n")[line - 1]!.indexOf(text) + 1;
    expect(host.querySelector("span.bare")?.getAttribute("data-inspa-src")).toBe(`app/page.tsx:6:${col(6, "<span")}`);
    // The usage of `<List as={Link}>` in the page, handed on through List's props and Link's.
    expect(host.querySelector("a.as-link")?.getAttribute("data-inspa-usage")).toBe(`app/page.tsx:7:${col(7, "<List")}`);
    await act(async () => root.unmount());
  });
});
