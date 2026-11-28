import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TraceMap, originalPositionFor } from "@jridgewell/trace-mapping";
import { describe, expect, it } from "vitest";
import { pluginRevStatement, stampJsx } from "@inspa/vite-plugin/transform";
import inspaLoader, { fragmentAliases, GUARD_FN, guardFragments, guardName, keyAttributeEnd, mayContainJsx, readAttributes, relativeSourcePath, shiftColumns, shouldStamp, type LoaderContext } from "../src/loader.js";

const FIXTURE = fileURLToPath(new URL("./fixtures/page.tsx", import.meta.url));
const source = readFileSync(FIXTURE, "utf8");
// Pretend the Next project root is a directory whose app/page.tsx is the fixture.
const ROOT = "/projects/shop";
const PAGE = path.join(ROOT, "app/page.tsx");

function run(resourcePath: string, src: string, opts: Partial<LoaderContext> = {}) {
  let out: { err: Error | null; code?: string; map?: unknown } | undefined;
  const ctx: LoaderContext = {
    resourcePath,
    rootContext: ROOT,
    getOptions: () => ({}),
    cacheable: () => {},
    callback: (err, code, map) => {
      out = { err, code, map };
    },
    ...opts,
  };
  inspaLoader.call(ctx, src);
  if (!out) throw new Error("loader did not call back");
  return out;
}

describe("inspa Next loader", () => {
  it("#1754: a stamped module ends with the statement that records its text and its stamps' marks, as the Vite plugin's do", () => {
    const { code } = run(PAGE, source);
    const last = code!.trimEnd().split("\n").at(-1)!;
    expect(last).toBe(pluginRevStatement("app/page.tsx", source, stampJsx(source, "app/page.tsx", "page")!.stamped).trim());
    const win: Record<string, Record<string, unknown>> = {};
    new Function("window", last)(win);
    expect(Object.keys(win.__INSPA_REVS__!)).toEqual(["app/page.tsx"]);
    const rev = (win.__INSPA_REVS__ as Record<string, string>)["app/page.tsx"];
    expect(win.__INSPA_MARKS__!["app/page.tsx"]).toMatchObject({ [`r${rev}`]: { "6:7": ["h1", expect.stringMatching(/^[0-9a-f]{16}$/)] } });
  });

  it("stamps a .tsx file with root-relative path:line:column", () => {
    const { err, code } = run(PAGE, source);
    expect(err).toBeNull();
    expect(code).toContain(`<main data-inspa-src="app/page.tsx:5:5" data-inspa-component="Page" className="home">`);
    expect(code).toContain(`<h1 data-inspa-src="app/page.tsx:6:7" data-inspa-component="Page">`);
    expect(code).toContain(`<Link data-inspa-usage="app/page.tsx:7:7" href="/new">`);
  });

  it("returns a source map back to the original file", () => {
    const { code, map } = run(PAGE, source);
    expect(map).toBeTruthy();
    const m = map as { sources: string[]; mappings: string };
    expect(m.sources).toEqual([PAGE]);
    // The stamped <h1> on line 6 still maps to line 6 of the original.
    const lines = code!.split("\n");
    const line = lines.findIndex((l) => l.includes("<h1 ")) + 1;
    const pos = originalPositionFor(new TraceMap(m as never), { line, column: lines[line - 1]!.indexOf("<h1") });
    expect(pos.line).toBe(6);
    expect(pos.column).toBe(6);
  });

  it("passes node_modules and non-JSX files through untouched", () => {
    const dep = path.join(ROOT, "node_modules/some-lib/dist/Button.tsx");
    const inputMap = { version: 3 };
    let seen: unknown[] = [];
    const ctx: LoaderContext = {
      resourcePath: dep,
      rootContext: ROOT,
      callback: (...args) => {
        seen = args;
      },
    };
    inspaLoader.call(ctx, source, inputMap);
    expect(seen).toEqual([null, source, inputMap]);
    expect(run(path.join(ROOT, "lib/util.ts"), "const a = 1 < 2;").code).toBe("const a = 1 < 2;");
    expect(shouldStamp("C:\\shop\\node_modules\\x\\a.jsx")).toBe(false);
    expect(shouldStamp("/shop/components/A.jsx")).toBe(true);
  });

  it("honours loader options (root, stampComposites) and Turbopack-style relative resource paths", () => {
    const { code } = run("app/page.tsx", source, { rootContext: undefined, getOptions: () => ({ root: ROOT, stampComposites: false }) });
    expect(code).toContain(`data-inspa-src="app/page.tsx:5:5"`);
    expect(code).not.toContain("data-inspa-usage");
    expect(relativeSourcePath("C:\\shop\\app\\page.tsx", "C:\\shop", )).toMatch(/page\.tsx$/);
  });

  it("returns the source unchanged when there is nothing to stamp", () => {
    const plain = "export const x = 1;\n";
    expect(run(path.join(ROOT, "app/x.tsx"), plain).code).toBe(plain);
  });

  describe(".js/.mjs files and real Next layouts", () => {
    const fixture = (rel: string) => readFileSync(fileURLToPath(new URL(`./fixtures/${rel}`, import.meta.url)), "utf8");

    it("stamps a Pages Router pages/_app.js", () => {
      const { err, code } = run(path.join(ROOT, "pages/_app.js"), fixture("pages-router/pages/_app.js"));
      expect(err).toBeNull();
      expect(code).toContain(`<div data-inspa-src="pages/_app.js:5:5" data-inspa-component="App" className="shell">`);
      expect(code).toContain(`<Component data-inspa-usage="pages/_app.js:6:7" {...pageProps} />`);
    });

    it("stamps a Pages Router pages/index.js (fragments are not stamped)", () => {
      const { code, map } = run(path.join(ROOT, "pages/index.js"), fixture("pages-router/pages/index.js"));
      expect(code).toContain(`<Head data-inspa-usage="pages/index.js:7:7">`);
      expect(code).toContain(`<title data-inspa-src="pages/index.js:8:9" data-inspa-component="Home">`);
      expect(code).toContain(`<main data-inspa-src="pages/index.js:10:7" data-inspa-component="Home" className="home">`);
      expect(code).toContain(`<h1 data-inspa-src="pages/index.js:11:9" data-inspa-component="Home">`);
      expect(code).toContain("    <>\n");
      expect((map as { sources: string[] }).sources).toEqual([path.join(ROOT, "pages/index.js")]);
    });

    it("stamps an App Router src/app/page.jsx keeping src/ in the path", () => {
      const { code } = run(path.join(ROOT, "src/app/page.jsx"), fixture("src-app/src/app/page.jsx"));
      expect(code).toContain(`<section data-inspa-src="src/app/page.jsx:5:5" data-inspa-component="Page" className="hero">`);
      expect(code).toContain(`<p data-inspa-src="src/app/page.jsx:6:7" data-inspa-component="Page">`);
      expect(code).toContain(`<Link data-inspa-usage="src/app/page.jsx:7:7" href="/pricing">`);
    });

    it("stamps .mjs and src/pages layouts too", () => {
      const src = fixture("pages-router/pages/_app.js");
      expect(run(path.join(ROOT, "src/pages/_app.mjs"), src).code).toContain(`data-inspa-src="src/pages/_app.mjs:5:5"`);
      expect(shouldStamp("/shop/src/pages/index.js")).toBe(true);
      expect(shouldStamp("/shop/lib/a.mjs")).toBe(true);
      expect(shouldStamp("/shop/node_modules/react/index.js")).toBe(false);
      expect(shouldStamp("/shop/lib/a.cjs")).toBe(false);
    });

    it("returns a plain .js utility byte-identical, with its incoming source map", () => {
      const src = fixture("pages-router/lib/format.js");
      const inputMap = { version: 3, sources: ["format.js"], mappings: "" };
      let seen: unknown[] = [];
      inspaLoader.call(
        { resourcePath: path.join(ROOT, "lib/format.js"), rootContext: ROOT, callback: (...args) => (seen = args) },
        src,
        inputMap,
      );
      expect(seen[0]).toBeNull();
      expect(seen[1]).toBe(src);
      expect(seen[2]).toBe(inputMap);
      // `a < b` is not JSX: the cheap pre-check skips parsing entirely.
      expect(mayContainJsx("/shop/lib/format.js", src)).toBe(false);
      expect(mayContainJsx("/shop/lib/x.js", "const el = <div/>;")).toBe(true);
      expect(mayContainJsx("/shop/lib/x.js", "return <>\n</>")).toBe(true);
      // .tsx/.jsx always go to the parser.
      expect(mayContainJsx("/shop/app/x.tsx", "export const a = 1;")).toBe(true);
      // Generics-looking comparisons that pass the pre-check still come back unchanged.
      const tricky = "export const f = (a, b) => a <b && b > a;\n";
      expect(run(path.join(ROOT, "lib/tricky.js"), tricky).code).toBe(tricky);
    });

    it("passes a .js file with a JSX syntax error through for Next's compiler to report", () => {
      const src = fixture("pages-router/pages/broken.js");
      let out: ReturnType<typeof run> | undefined;
      expect(() => {
        out = run(path.join(ROOT, "pages/broken.js"), src);
      }).not.toThrow();
      expect(out!.err).toBeNull();
      expect(out!.code).toBe(src);
    });
  });
  // Found by the Server Components audit (#1432, test/rsc-audit.mjs): the one thing the stamps broke in a real
  // App Router app. React takes only `key` and `children` on a Fragment, and in a Client Component it logs
  // "Invalid prop `data-inspa-usage` supplied to `React.Fragment`" for any other.
  describe("a Fragment under another name gets its usage stamp only when it is not a Fragment (#1432)", () => {
    const CLIENT = path.join(ROOT, "components/KeyedList.tsx");
    const keyed = [
      `"use client";`,
      ``,
      `import { Fragment as Group, useState } from "react";`,
      `import Link from "next/link";`,
      ``,
      `export function KeyedList({ rows }: { rows: string[] }) {`,
      `  const [open] = useState(true);`,
      `  return (`,
      `    <dl hidden={!open}>`,
      `      {rows.map((row) => (`,
      `        <Group key={row}><dt>{row}</dt><dd><Link href="/">{row}</Link></dd></Group>`,
      `      ))}`,
      `    </dl>`,
      `  );`,
      `}`,
      ``,
    ].join("\n");

    /**
     * Run what the loader emitted for one tag: the props spread onto `<Name …>` when `Name` is `value`.
     * The guard is a plain function the loader appends, so its text is evaluated as it is in the app.
     */
    const propsAt = (code: string, name: string, value: unknown, at = "\\d+:\\d+"): Record<string, unknown> | null => {
      const fn = [...code.matchAll(new RegExp(`^function (${GUARD_FN}\\d*)\\(`, "gm"))].at(-1)?.[1] ?? GUARD_FN;
      const call = new RegExp(`<${name}\\b[^>]*? \\{\\.\\.\\.${fn}\\(${name},("${at}")\\)\\}`).exec(code);
      if (!call) {
        const plain = new RegExp(`<${name} data-inspa-usage="([^"]+)"`).exec(code);
        return plain ? { "data-inspa-usage": plain[1] } : null;
      }
      const helper = code.slice(code.lastIndexOf(`function ${fn}(`));
      return new Function("t", "p", `${helper}\nreturn ${fn}(t, p);`)(value, JSON.parse(call[1]!)) as Record<string, unknown> | null;
    };
    const FRAGMENT = Symbol.for("react.fragment");
    const Link = function Link() {};
    const read = (rel: string) => readFileSync(fileURLToPath(new URL(`./fixtures/compat/app-rsc/${rel}`, import.meta.url)), "utf8");

    it("a Fragment alias gets no stamp, and everything else in the file keeps its own", () => {
      const { err, code } = run(CLIENT, keyed);
      expect(err).toBeNull();
      expect(code).not.toMatch(/<Group data-inspa/);
      // A spread before `key` would make the compiler use createElement (React then asks for keys on the children): after it.
      expect(code).toMatch(new RegExp(`<Group +key=\\{row\\} \\{\\.\\.\\.${GUARD_FN}\\(Group,"11:9"\\)\\}>`));
      expect(propsAt(code!, "Group", FRAGMENT)).toBeNull();
      expect(propsAt(code!, "Group", Link)).toEqual({ "data-inspa-usage": "components/KeyedList.tsx:11:9" });
      expect(code).toContain(`<dl data-inspa-src="components/KeyedList.tsx:9:5" data-inspa-component="KeyedList" hidden={!open}>`);
      const column = (tag: string) => keyed.split("\n")[10]!.indexOf(tag) + 1;
      expect(code).toContain(`<dt data-inspa-src="components/KeyedList.tsx:11:${column("<dt")}" data-inspa-component="KeyedList">`);
      expect(code).toContain(`<Link data-inspa-usage="components/KeyedList.tsx:11:${column("<Link")}" href="/">`);
      expect(code!.startsWith(`"use client";`)).toBe(true);
    });

    // QA's three repros on PR #1723 (head 9da6c799): a name that is a Fragment somewhere is not a Fragment everywhere.
    it("one name, a Fragment in one function and next/link in another: the link keeps its usage stamp (QA repro 1)", () => {
      const file = path.join(ROOT, "components/OverMatch.tsx");
      const src = [
        `"use client";`,
        `import Link from "next/link";`,
        `import { Fragment } from "react";`,
        `function A() { const Wrap = Fragment; return <Wrap><b>a</b></Wrap>; }`,
        `function B() {`,
        `  const Wrap = Link;`,
        `  return <Wrap href="/qa">link</Wrap>;`,
        `}`,
        `export function OverMatch() { return <div><A /><B /></div>; }`,
        ``,
      ].join("\n");
      const { code } = run(file, src);
      const at = (line: number, tag: string) => `${line}:${src.split("\n")[line - 1]!.indexOf(tag) + 1}`;
      expect(propsAt(code!, "Wrap", Link, at(7, "<Wrap"))).toEqual({ "data-inspa-usage": `components/OverMatch.tsx:${at(7, "<Wrap")}` });
      expect(propsAt(code!, "Wrap", FRAGMENT, at(4, "<Wrap"))).toBeNull();
      expect(propsAt(code!, "Wrap", FRAGMENT, at(7, "<Wrap"))).toBeNull(); // the same call, were it a Fragment
      // The <a> next/link renders is selected at its own usage (line 7), never at <B /> (line 9).
      expect(code).toContain(`<B data-inspa-usage="components/OverMatch.tsx:${at(9, "<B")}" />`);
    });

    it("a default `as: Tag = Fragment` given another component keeps the stamp (QA repro 2)", () => {
      const src = `import { Fragment } from "react";\nexport function List({ as: Tag = Fragment, children }) {\n  return <Tag className="list">{children}</Tag>;\n}\n`;
      const { code } = run(path.join(ROOT, "components/List.tsx"), src);
      expect(propsAt(code!, "Tag", Link)).toEqual({ "data-inspa-usage": "components/List.tsx:3:10" });
      expect(propsAt(code!, "Tag", "ul")).toEqual({ "data-inspa-usage": "components/List.tsx:3:10" });
      expect(propsAt(code!, "Tag", FRAGMENT)).toBeNull();
    });

    it("a ternary wrapper keeps the stamp when it is a <section> (QA repro 3: the fixture's KeyedList with bare false)", () => {
      const src = read("components/KeyedList.tsx");
      const { code } = run(path.join(ROOT, "components/KeyedList.tsx"), src);
      const line = src.split("\n").findIndex((l) => l.includes("<Wrapper>")) + 1;
      expect(propsAt(code!, "Wrapper", "section")).toEqual({ "data-inspa-usage": `components/KeyedList.tsx:${line}:5` });
      expect(propsAt(code!, "Wrapper", FRAGMENT)).toBeNull();
      expect(propsAt(code!, "Row", FRAGMENT)).toBeNull();
    });

    it("a user component named Fragment, and a name set to it, keep their stamps", () => {
      const src = `import { Fragment } from "./ui";\nconst Wrap = Fragment;\nexport const A = () => <Wrap><b>x</b></Wrap>;\n`;
      const { code } = run(path.join(ROOT, "components/A.tsx"), src);
      expect(propsAt(code!, "Wrap", function Fragment() {})).toEqual({ "data-inspa-usage": "components/A.tsx:3:24" });
      expect(code).toContain(`<b data-inspa-src="components/A.tsx:3:30" data-inspa-component="A">`);
    });

    it("never takes a name the module uses itself: its helper gets the next free one (QA, second pass)", () => {
      for (const own of [`const ${GUARD_FN} = 1;`, `let ${GUARD_FN};`, `var ${GUARD_FN} = 0;`, `import { ${GUARD_FN} } from "./x";`, `class ${GUARD_FN} {}`, `function f(${GUARD_FN}) { return ${GUARD_FN}; }`]) {
        const src = `import { Fragment as Row } from "react";\n${own}\nexport const A = ({ k }) => <Row key={k}><b>x</b></Row>;\n`;
        const { err, code } = run(path.join(ROOT, "components/Own.tsx"), src);
        expect(err, own).toBeNull();
        expect(code, own).toContain(own); // the module's own name is left alone
        expect(code, own).toMatch(new RegExp(`^function ${GUARD_FN}1\\(t,p\\)`, "m"));
        expect(code, own).not.toMatch(new RegExp(`^function ${GUARD_FN}\\(`, "m"));
        const col = (tag: string) => src.split("\n")[2]!.indexOf(tag) + 1;
        expect(code, own).toContain(`<b data-inspa-src="components/Own.tsx:3:${col("<b")}"`);
        expect(propsAt(code!, "Row", FRAGMENT), own).toBeNull();
        expect(propsAt(code!, "Row", Link), own).toEqual({ "data-inspa-usage": `components/Own.tsx:3:${col("<Row")}` });
      }
      expect(guardName("const a = 1;")).toBe(GUARD_FN);
      expect(guardName(`const ${GUARD_FN} = 1, ${GUARD_FN}1 = 2;`)).toBe(`${GUARD_FN}2`);
      // A longer name that merely starts the same is not a collision.
      expect(guardName(`const ${GUARD_FN}Extra = 1;`)).toBe(GUARD_FN);
    });

    it("keeps every column where the transform put it, so the source map is still right", () => {
      const { code, map } = run(CLIENT, keyed);
      // Line for line the same length as what the transform alone returns, but the keyed tag's line, which gains the
      // spread after its key; the guard's own line is added at the end.
      const lines = code!.split("\n");
      const transformed = stampJsx(keyed, "components/KeyedList.tsx", "KeyedList")!.code.split("\n");
      const body = transformed.length - 1; // the transform's last line is the empty one after the final newline
      const call = ` {...${GUARD_FN}(Group,"11:9")}`;
      expect(lines.slice(0, body).map((l) => l.length)).toEqual(transformed.slice(0, body).map((l, i) => l.length + (i === 10 ? call.length : 0)));
      expect(lines.slice(0, body).filter((l, i) => l !== transformed[i])).toEqual([lines[10]]);
      expect(lines[body]).toMatch(new RegExp(`^function ${GUARD_FN}\\(`));
      // An element after the alias on the same line still maps back to its own column in the file.
      const line = lines.findIndex((l) => l.includes("<Group")) + 1;
      const pos = originalPositionFor(new TraceMap(map as never), { line, column: lines[line - 1]!.indexOf("<dd") });
      expect(pos.line).toBe(11);
      expect(pos.column).toBe(keyed.split("\n")[10]!.indexOf("<dd"));
    });

    it("finds each way a module can be rendering a Fragment under another name", () => {
      const tags = (...names: string[]) => names.map((n) => `<${n}>x</${n}>;`).join("\n");
      const found = (code: string, ...used: string[]) => fragmentAliases(`${code}\n${tags(...used)}`).sort();
      expect(found(`import { Fragment as Group } from "react";`, "Group")).toEqual(["Group"]);
      expect(found(`import React, { useState, Fragment as F } from 'react';`, "F")).toEqual(["F"]);
      expect(found(`import {\n  type ReactNode,\n  Fragment as Rows,\n} from "react";`, "Rows")).toEqual(["Rows"]);
      expect(found(`import * as React from "react";\nconst Group = React.Fragment;`, "Group")).toEqual(["Group"]);
      expect(found(`import React from "react";\nconst { Fragment: Rows, useState } = React;`, "Rows")).toEqual(["Rows"]);
      expect(found(`const { Fragment: Rows } = require("react");`, "Rows")).toEqual(["Rows"]);
      expect(found(`import { Fragment } from "react";\nconst Group = Fragment;`, "Group")).toEqual(["Group"]);
      // A tag chosen at run time that is sometimes a Fragment: a ternary, a default value, a typed variable, the value on the next line.
      expect(found(`const Wrapper = inline ? Fragment : "div";`, "Wrapper")).toEqual(["Wrapper"]);
      expect(found(`const Wrapper = count === 1 ? "div" : React.Fragment;`, "Wrapper")).toEqual(["Wrapper"]);
      expect(found(`const Wrapper: React.ElementType = wrap ? "section" : Fragment;`, "Wrapper")).toEqual(["Wrapper"]);
      expect(found(`function List({ as: Tag = Fragment, rows }) {`, "Tag")).toEqual(["Tag"]);
      expect(found(`const List = ({ as: Tag = Fragment }) => null;`, "Tag")).toEqual(["Tag"]);
      expect(found(`const Wrapper =\n  inline ? Fragment : "div";`, "Wrapper")).toEqual(["Wrapper"]);
      // A name given the value of a name already found, however long the chain.
      expect(found(`import { Fragment as A } from "react";\nconst B = A;\nconst C = wide ? "div" : B;\nconst D = C;`, "A", "B", "C", "D")).toEqual(["A", "B", "C", "D"]);
    });

    it("leaves alone what is not rendered as a tag, and what does not mention a Fragment", () => {
      // Found by name but never written as a JSX tag: nothing to take back, so not listed.
      expect(fragmentAliases(`import { Fragment as Group } from "react";\nexport const x = Group;`)).toEqual([]);
      // The name itself and a namespace are fragments the transform already knows.
      expect(fragmentAliases(`import { Fragment } from "react";\n<Fragment>x</Fragment>;`)).toEqual([]);
      expect(fragmentAliases(`import * as R from "react";\n<R.Fragment>x</R.Fragment>;`)).toEqual([]);
      // A longer name, a lower-case tag, a type annotation, an attribute, a comparison.
      expect(fragmentAliases(`import { FragmentList as Group } from "ui";\nconst Rows = FragmentList;\n<Group /> ; <Rows />;`)).toEqual([]);
      expect(fragmentAliases(`const frag = Fragment;\n<frag />;`)).toEqual([]);
      expect(fragmentAliases(`const W: ElementType = Fragment;\n<W />;`)).toEqual(["W"]);
      expect(fragmentAliases(`if (Tag === Fragment) skip();\n<Tag />;`)).toEqual([]);
      expect(fragmentAliases(`export const x = 1;\n<Group />;`)).toEqual([]);
    });

    it("guards only a stamp of this file on the alias itself, and keeps a plain stamp when the call does not fit", () => {
      const rel = "app/(shop)/a&b.tsx";
      const stamp = (name: string, file = "app/(shop)/a&amp;b.tsx") => `<${name} data-inspa-usage="${file}:3:5">`;
      const guarded = guardFragments(stamp("Group"), null, ["Group"], rel).code;
      expect(guarded.split("\n")[0]).toBe(`<Group {...${GUARD_FN}(Group,"3:5")}`.padEnd(stamp("Group").length - 1) + ">");
      // The guard gives back the path as the attribute meant it: `&amp;` in JSX text is `&`.
      expect(propsAt(guarded, "Group", Link)).toEqual({ "data-inspa-usage": "app/(shop)/a&b.tsx:3:5" });
      // A longer name, a member of the alias, another file's stamp (text the user wrote), a stamp further along the tag.
      for (const kept of [stamp("Groups"), stamp("Group.Item"), stamp("Group", "other.tsx"), `<Group key="a" data-inspa-usage="app/(shop)/a&amp;b.tsx:3:5">`])
        expect(guardFragments(kept, null, ["Group"], rel).code).toBe(kept);
      expect(guardFragments(stamp("Group"), null, [], rel).code).toBe(stamp("Group"));
      // A name too long for the call to fit in the attribute's place keeps the plain stamp (the place is right; React warns, as before).
      const long = "AVeryLongWrapperNameIndeed";
      expect(guardFragments(stamp(long, "a.tsx"), null, [long], "a.tsx").code).toBe(stamp(long, "a.tsx"));
      // A keyed tag has room after its key whatever the name's length.
      expect(guardFragments(`<${long} data-inspa-usage="a.tsx:1:1" key="k">`, null, [long], "a.tsx").code).toContain(`key="k" {...${GUARD_FN}(${long},"1:1")}>`);
      // A tag it cannot read with confidence keeps its plain stamp.
      expect(guardFragments(`<Group data-inspa-usage="a.tsx:1:1" key={\`\${a}\`}>`, null, ["Group"], "a.tsx").code).toBe(`<Group data-inspa-usage="a.tsx:1:1" key={\`\${a}\`}>`);
    });

    it("finds the end of a tag's key attribute, whatever comes before it", () => {
      const end = (tag: string) => {
        const at = keyAttributeEnd(tag, "<Row".length);
        return typeof at === "number" && at > 0 ? tag.slice(0, at) : at;
      };
      expect(end(`<Row key={row.id}>`)).toBe(`<Row key={row.id}`);
      expect(end(`<Row\n  className="a b"\n  data-x='1'\n  {...rest}\n  on={() => f({ a: "}" })}\n  key="k"\n  other>`)).toMatch(/key="k"$/);
      expect(end(`<Row key={\`a\`}>`)).toBe(`<Row key={\`a\`}`);
      expect(end(`<Row a={1} />`)).toBeNull();
      expect(end(`<Row>`)).toBeNull();
      expect(end(`<Row disabled key={k}>`)).toBe(`<Row disabled key={k}`);
      // What it does not read: a template with an expression, a comment, an element as a value, an unfinished tag.
      for (const tag of ["<Row key={`${a}`}>", "<Row key={a /* c */}>", "<Row icon=<b/> key={k}>", "<Row key={a"]) expect(keyAttributeEnd(tag, 4), tag).toBe(-1);
    });

    it("moves the mappings after a column of one line, and nothing else", () => {
      // Two lines; the first has segments at columns 0, 4 and 10, all pointing at source 0 line 0, columns 0, 4, 10.
      const encode = (cols: number[]) => cols.map((c, i) => [c - (cols[i - 1] ?? 0), 0, 0, c - (cols[i - 1] ?? 0)]);
      const vlq = (n: number) => {
        let v = n < 0 ? (-n << 1) | 1 : n << 1;
        let out = "";
        do {
          let d = v & 31;
          v >>>= 5;
          if (v) d |= 32;
          out += "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"[d];
        } while (v);
        return out;
      };
      const line = (cols: number[]) => encode(cols).map((seg) => seg.map(vlq).join("")).join(",");
      const mappings = `${line([0, 4, 10])};AACA`;
      const shifted = shiftColumns(mappings, 0, 4, 30);
      const decoded = new TraceMap({ version: 3, sources: ["a.tsx"], names: [], mappings: shifted } as never);
      expect([0, 34, 40].map((column) => originalPositionFor(decoded, { line: 1, column }).column)).toEqual([0, 4, 10]);
      expect(shifted.split(";")[1]).toBe("AACA");
      expect(shiftColumns(mappings, 5, 0, 3)).toBe(mappings);
    });

    it("stamps the alias like any component when the module does not rename Fragment (a component of that name)", () => {
      const own = `import { Group } from "./Group";\nexport const A = () => <Group><b>x</b></Group>;\n`;
      expect(run(path.join(ROOT, "components/A.tsx"), own).code).toContain(`<Group data-inspa-usage="components/A.tsx:2:24">`);
    });

    it("has nothing to guard when composites are not stamped", () => {
      const { code } = run(CLIENT, keyed, { getOptions: () => ({ stampComposites: false }) });
      expect(code).not.toContain("data-inspa-usage");
      expect(code).not.toContain(GUARD_FN);
      expect(code).toContain("<Group key={row}>");
    });

    // #1733: a component that hands all its props on to a Fragment alias. Its own usage stamp is among them.
    describe("a usage stamp that arrives in props never reaches a Fragment (#1733)", () => {
      const LIST = path.join(ROOT, "components/List.tsx");
      const list = [
        `"use client";`,
        `import { Fragment } from "react";`,
        `export function List({ as: Tag = Fragment, children, ...rest }) {`,
        `  return <Tag {...rest}><b>{children}</b></Tag>;`,
        `}`,
        ``,
      ].join("\n");
      /** The helper the loader appended to `code`, as the app runs it. */
      const helperOf = (code: string) => {
        const fn = [...code.matchAll(new RegExp(`^function (${GUARD_FN}\\d*)\\(`, "gm"))].at(-1)![1]!;
        return new Function(`${code.slice(code.lastIndexOf(`function ${fn}(`))}\nreturn ${fn};`)() as (t: unknown, p: unknown) => unknown;
      };
      const usage = "app/page.tsx:9:7";

      it("wraps the tag's spread so a Fragment gets the props without the stamp, and anything else gets them as they are", () => {
        const { err, code } = run(LIST, list);
        expect(err).toBeNull();
        expect(code).toMatch(new RegExp(`<Tag \\{\\.\\.\\.${GUARD_FN}\\(Tag,"4:10"\\)\\} +\\{\\.\\.\\.${GUARD_FN}\\(Tag,rest\\)\\}><b `));
        const guard = helperOf(code!);
        const rest = { "data-inspa-usage": usage, id: "kept" };
        // A Fragment: the stamp is left out, the rest is handed on (React then complains about `id`, as it does without Inspa).
        expect(guard(FRAGMENT, rest)).toEqual({ id: "kept" });
        expect(rest).toEqual({ "data-inspa-usage": usage, id: "kept" }); // the component's props are not touched
        expect(guard(FRAGMENT, { "data-inspa-usage": usage })).toEqual({});
        // `<List as={Link}>`, `<List as="ul">`: the very same props, stamp and all, so the <a> keeps its usage.
        expect(guard(Link, rest)).toBe(rest);
        expect(guard("ul", rest)).toBe(rest);
        // Nothing to leave out: the same object; and what a spread may be given.
        const plain = { id: "x" };
        expect(guard(FRAGMENT, plain)).toBe(plain);
        expect(guard(FRAGMENT, null)).toBeNull();
        expect(guard(FRAGMENT, undefined)).toBeUndefined();
        // The tag's own stamp, as before.
        expect(guard(FRAGMENT, "4:10")).toBeNull();
        expect(guard(Link, "4:10")).toEqual({ "data-inspa-usage": "components/List.tsx:4:10" });
      });

      it("keeps the source map exact around each spread it wraps", () => {
        const { code, map } = run(LIST, list);
        const lines = code!.split("\n");
        const at = (text: string) => {
          const line = lines.findIndex((l) => l.includes(text));
          return originalPositionFor(new TraceMap(map as never), { line: line + 1, column: lines[line]!.indexOf(text) });
        };
        expect(at("rest)}")).toMatchObject({ line: 4, column: list.split("\n")[3]!.indexOf("rest}") });
        expect(at("<b ")).toMatchObject({ line: 4, column: list.split("\n")[3]!.indexOf("<b>") });
        expect(lines.find((l) => l.includes("<b "))).toContain(`<b data-inspa-src="components/List.tsx:4:${list.split("\n")[3]!.indexOf("<b>") + 1}"`);
      });

      it("wraps every spread of a keyed tag too, on any line, and leaves a tag it cannot read alone", () => {
        const src = [
          `import { Fragment as Row } from "react";`,
          `export const Rows = ({ items, a, b }) => items.map((k) => (`,
          `  <Row {...a} key={k}`,
          `    {...b}><i>{k}</i></Row>`,
          `));`,
          ``,
        ].join("\n");
        const { code, map } = run(path.join(ROOT, "components/Rows.tsx"), src);
        expect(code).toMatch(new RegExp(`<Row +\\{\\.\\.\\.${GUARD_FN}\\(Row,a\\)\\} key=\\{k\\} \\{\\.\\.\\.${GUARD_FN}\\(Row,"3:3"\\)\\}\\n    \\{\\.\\.\\.${GUARD_FN}\\(Row,b\\)\\}><i `));
        const lines = code!.split("\n");
        const pos = originalPositionFor(new TraceMap(map as never), { line: 4, column: lines[3]!.indexOf("<i ") });
        expect(pos).toMatchObject({ line: 4, column: src.split("\n")[3]!.indexOf("<i>") });
        // A template with an expression after the spread: not read, so neither the stamp nor the spread is touched.
        const unread = `import { Fragment as Row } from "react";\nexport const A = (p) => <Row {...p} title={\`\${p.t}\`}>x</Row>;\n`;
        expect(run(path.join(ROOT, "components/A.tsx"), unread).code).toContain(`<Row data-inspa-usage="components/A.tsx:2:25" {...p} title=`);
      });

      it("reads the spreads and the key of an opening tag", () => {
        const tag = `<Row {...a}  key={k} {... b.c } x="{...no}" y={{ ...notSpread }}>`;
        const found = readAttributes(tag, "<Row".length);
        expect(found.read).toBe(true);
        expect(found.spreads.map(([s, e]) => tag.slice(s, e))).toEqual(["a", "b.c"]);
        expect(tag.slice(0, found.key!)).toBe(`<Row {...a}  key={k}`);
        expect(readAttributes(`<Row {...a} key={\`\${x}\`}>`, 4)).toMatchObject({ read: false, key: null });
        expect(readAttributes(`<Row key={k} {...a} on={\`\${x}\`}>`, 4)).toMatchObject({ read: false, key: 12 });
      });
    });
  });
});
