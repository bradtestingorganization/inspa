// @vitest-environment jsdom
/**
 * #1704: a module version's `jsxDEV` arguments vouched for by its own code (./arguments.ts, parsed by
 * the proxy's packages/cli/src/proxy/react19/runtime-uses.ts), on the
 * recorded modules of Vite 6, 7 and 8 (`packages/cli/test/fixtures/compat/spike-react19/recorded/`)
 * and on a file of one-element components that repeat a tag (a UI kit's `Card.tsx`).
 *
 * Every element is read as JavaScriptCore gives it when its JSX call is in tail position: no frame of
 * the code that wrote it, so only the source argument can place it. What must hold: where the
 * toolchain numbers arguments right (Vite 8) each element is at its own place; where it numbers them
 * wrongly (Vite 7: 19 lines too high; Vite 6: the columns of keyed rows) nothing is placed wrongly.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { sourceMark } from "../hash.js";
import { viteRecordings, engineRecordings } from "../test/recordings.mjs";
import { formatLocation } from "../types.js";
import { checkUses, JSX_USES_HEADER, JSX_USES_PATH, proxyUses, vouches, type ArgumentCheck } from "./arguments.js";
import { hashSource } from "../hash.js";
import type { Capture, CapturedCall } from "./capture.js";
import { createMapLoader, sourceMappingUrlOf, textOfDataUrl } from "./maps.js";
import { createReact19Reader } from "./reader.js";
// The proxy's parse of a module's code (#1704), as the page would get it from `POST /__inspa/jsx-uses`.
import { runtimeUses } from "../../../../cli/src/proxy/react19/runtime-uses.js";
import { decodeSourceMap, originalPosition, type DecodedSourceMap } from "./sourcemap.js";

// The parser loads once; after that an answer takes a few microtasks, as the tests' `settle` allows.
beforeAll(async () => {
  await runtimeUses("");
});

const CAPTURE = "__INSPA_R19__";
const win = window as unknown as Record<string, unknown>;
afterEach(() => {
  delete win[CAPTURE];
  document.body.innerHTML = "";
});
const settle = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

const mapOf = (url: string, text: string): DecodedSourceMap => decodeSourceMap(textOfDataUrl(sourceMappingUrlOf(text)!)!, url)!;
const viteScripts = Object.fromEntries(viteRecordings().map((r) => [r.name, r]));

/** A stack as JavaScriptCore prints it for a JSX call in tail position: React's frame, the wrapper's, then react-dom's. */
const tailStack = (origin: string) =>
  `@${origin}/node_modules/.vite/deps/react_jsx-dev-runtime.js:196:30\n__inspaJsxDEV@${origin}/__inspa/early.js:26:43\nreact_stack_bottom_frame@${origin}/node_modules/.vite/deps/react-dom_client.js:7:112`;

/**
 * Read host elements of one module version as tail calls. `elements`: the element's type, and the
 * source argument its call carries. Returns each element's place, or `none (<reason>)`.
 */
async function readTailCalls(
  root: string,
  url: string,
  script: string,
  elements: { type: string; argument: { file: string; line: number; column: number }; stack?: string }[],
) {
  const calls = new Map<unknown, CapturedCall>();
  const module = { url };
  win[CAPTURE] = { via: "vite", capLifted: true, wrap: (r: unknown) => r, lookup: (p: unknown) => calls.get(p) } as unknown as Capture;
  const reader = createReact19Reader({ uses: runtimeUses, maps: createMapLoader(async (u) => ({ ok: u === url, text: async () => script })) });
  const origin = new URL(url).origin;
  const nodes = elements.map(({ type, argument, stack }, i) => {
    const props = { i };
    calls.set(props, {
      source: { fileName: `${root}/${argument.file}`, lineNumber: argument.line, columnNumber: argument.column },
      element: { type, props, _debugStack: { stack: stack ?? tailStack(origin) } },
      epoch: 0,
      module,
    });
    const el = document.createElement(type);
    const fiber = { tag: 5, type, stateNode: el, memoizedProps: props, return: null, child: null, sibling: null, alternate: null, _debugOwner: null };
    (el as unknown as Record<string, unknown>)["__reactProps$test"] = props;
    (el as unknown as Record<string, unknown>)["__reactFiber$test"] = fiber;
    return fiber;
  });
  for (let pass = 0; pass < 3; pass++) {
    for (const node of nodes) reader.read(node, root);
    await settle();
  }
  return nodes.map((node) => {
    const source = reader.read(node, root);
    return source && source !== "stale" ? formatLocation(source) : `none (${reader.miss!(node, root)})`;
  });
}

/** The check of a module's code against its map, as the page makes it from the proxy's answer. */
const checkOf = async (url: string, text: string): Promise<ArgumentCheck | null> => checkUses(await runtimeUses(text), mapOf(url, text));
const counts = (check: ArgumentCheck | null) => check && { agree: check.agree, disagree: check.disagree, unverifiable: check.unverifiable };
const RUNTIME_IMPORT = 'import __vite__cjsImport0_react_jsxDevRuntime from "/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=1";';

describe("the check of a module version's code against its map", () => {
  it("Vite 8 (oxc and SWC) and the JavaScriptCore page's modules: every call is mapped to exactly its argument", async () => {
    const modules = [
      ...["vite8-oxc", "vite8-swc"].flatMap((name) => Object.entries(viteScripts[name]!.scripts)),
      ...engineRecordings()
        .filter((r) => r.scripts)
        .flatMap((r) => Object.entries(r.scripts)),
    ];
    expect(modules.length).toBeGreaterThanOrEqual(6);
    for (const [url, { text }] of modules) {
      const check = await checkOf(url, text);
      expect([url, check?.disagree, check?.unverifiable]).toEqual([url, 0, 0]);
      expect(check!.agree).toBeGreaterThanOrEqual(2);
      for (const key of check!.sites.keys()) expect([url, key, vouches(check, ...(key.split(":").map(Number) as [number, number]))]).toEqual([url, key, true]);
    }
  });

  it("Vite 7 (every line 19 too high): no call agrees; Vite 6 (the keyed rows' columns): those rows do not, the others do", async () => {
    const [url7, { text: text7 }] = Object.entries(viteScripts["vite7-esbuild"]!.scripts)[0]!;
    const check7 = await checkOf(url7, text7);
    expect(counts(check7)).toEqual({ agree: 0, disagree: 27, unverifiable: 0 });
    for (const key of check7!.sites.keys()) expect(vouches(check7, ...(key.split(":").map(Number) as [number, number]))).toBe(false);
    const [url6, { text: text6 }] = Object.entries(viteScripts["vite6-esbuild"]!.scripts)[0]!;
    const check6 = await checkOf(url6, text6);
    expect(counts(check6)).toEqual({ agree: 24, disagree: 3, unverifiable: 0 });
  });

  it("no answer from the proxy, or an answer that the module is unproven: nothing is vouched for", () => {
    const map: DecodedSourceMap = { lines: [[[0, 0, 0, 0]]], sources: ["http://x/src/A.tsx"], contentHashes: [null], contents: [null] };
    expect(checkUses(null, map)).toBeNull();
    expect(checkUses({ ok: false, reason: "eval" }, map)).toBeNull();
    expect(vouches(null, 1, 1)).toBe(false);
    // One call that writes no argument out, and no argument of the module is used, the agreeing ones included.
    const check = checkUses(
      {
        ok: true,
        calls: [
          { line: 1, column: 1, argument: { line: 1, column: 1 } },
          { line: 1, column: 5, argument: null },
        ],
      },
      map,
    );
    expect(counts(check)).toEqual({ agree: 1, disagree: 1, unverifiable: 1 });
    expect(vouches(check, 1, 1)).toBe(false);
  });
});

describe("asking the proxy (QA on PR #1773)", () => {
  it("sends only the module's path, with the header the proxy requires, and takes the answer only for the text it has", async () => {
    const asked: { url: string; headers: Record<string, string> }[] = [];
    let answer: Record<string, unknown> = {};
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: string, init?: { headers?: Record<string, string> }) => {
      asked.push({ url: String(url), headers: init?.headers ?? {} });
      return { ok: true, json: async () => answer } as Response;
    }) as typeof fetch;
    try {
      const load = proxyUses();
      const code = "export const x = 1;";
      answer = { ok: true, calls: [], hash: hashSource(code) };
      expect(await load(code, `${location.origin}/src/A.tsx?t=1`)).toEqual(answer);
      expect(asked[0]).toEqual({ url: `${location.origin}${JSX_USES_PATH}?url=${encodeURIComponent("/src/A.tsx?t=1")}`, headers: { [JSX_USES_HEADER]: "1" } });
      // An answer about other text (the file changed in between) is no answer.
      answer = { ok: true, calls: [], hash: hashSource("export const x = 2;") };
      expect(await load(code, `${location.origin}/src/A.tsx?t=1`)).toBeNull();
      // A module of another origin is not asked about.
      expect(await load(code, "https://cdn.example/a.js")).toBeNull();
      expect(asked).toHaveLength(2);
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("Vite 6, 7 and 8 recordings, every host element read as a tail call (no frame)", () => {
  const ROOT = "/spike";
  async function run(name: string) {
    const [url, { text }] = Object.entries(viteScripts[name]!.scripts)[0]!;
    const map = mapOf(url, text);
    const file = "src/Marked.jsx";
    const source = map.contents[0]!;
    const uses = await runtimeUses(text);
    const calls = uses.ok ? uses.calls : [];
    const cases: { where: string; type: string; argument: { file: string; line: number; column: number } }[] = [];
    for (const { kind, where } of Object.values(viteScripts[name]!.expected as Record<string, { kind: string; where: string }>)) {
      const [, line, column] = /:(\d+):(\d+)$/.exec(where)!.map(Number);
      const tag = sourceMark(source, line!, column!)?.tag;
      if (kind !== "host" || !where.startsWith(file) || !tag || !/^[a-z]/.test(tag)) continue;
      // The argument this toolchain passed for that call: the literal its code writes.
      const call = calls.find((c) => {
        const at = originalPosition(map, c.line, c.column);
        return at?.line === line && at?.column === column;
      });
      cases.push({ where, type: tag, argument: { file, ...call!.argument! } });
    }
    const located = await readTailCalls(ROOT, url, text, cases);
    const wrong = cases.map((c, i) => [c.where, located[i]!]).filter(([where, at]) => !at!.startsWith("none") && at !== where);
    return { cases, located, wrong };
  }

  it("Vite 8 (oxc, SWC): vouched for by the code, every host element at its own place", async () => {
    for (const name of ["vite8-oxc", "vite8-swc"]) {
      const { cases, located } = await run(name);
      expect(cases.length).toBeGreaterThanOrEqual(10);
      expect(located).toEqual(cases.map((c) => c.where));
    }
  });

  it("Vite 7: nothing placed by its argument; Vite 6: the keyed rows refused, the rest at their own place; nothing wrong", async () => {
    const vite7 = await run("vite7-esbuild");
    expect(vite7.wrong).toEqual([]);
    expect(vite7.located.filter((at) => at.startsWith("none"))).toHaveLength(vite7.cases.length);
    const vite6 = await run("vite6-esbuild");
    expect(vite6.wrong).toEqual([]);
    expect(vite6.cases.length).toBeGreaterThanOrEqual(10);
    expect(vite6.located.filter((at) => !at.startsWith("none")).length).toBeGreaterThanOrEqual(vite6.cases.length - 3);
  });
});

describe("a UI kit's file: three one-element components that each return a <div> (#1704)", () => {
  const ROOT = "/Users/dev/app";
  const URL_ = "http://127.0.0.1:5173/src/ui/Card.tsx";
  const SOURCE = [
    "export function Card({ children }) {",
    '  return <div className="card">{children}</div>;',
    "}",
    "export function CardHeader({ children }) {",
    '  return <div className="card-header">{children}</div>;',
    "}",
    "export function CardTitle({ children }) {",
    '  return <div className="card-title">{children}</div>;',
    "}",
    "",
  ].join("\n");
  const DIVS = [2, 5, 8].map((line) => ({ line, column: 10 }));

  /** The module as a dev server would send it: one call per component, `lineShift`/`columnShift` added to each literal, and a map from each callee to its `<div`. */
  function script(lineShift: number, columnShift: (i: number) => number = () => 0, extra = "") {
    const generated = [
      `${RUNTIME_IMPORT}const _jsxDEV = __vite__cjsImport0_react_jsxDevRuntime["jsxDEV"];const _jsxFileName = '/Users/dev/app/src/ui/Card.tsx';${extra}`,
    ];
    const mappings: string[] = [""];
    DIVS.forEach(({ line, column }, i) => {
      generated.push(`export function C${i}(p) {`);
      mappings.push("");
      generated.push(
        `\treturn _jsxDEV("div", { children: p.children }, void 0, false, { fileName: _jsxFileName, lineNumber: ${line + lineShift}, columnNumber: ${column + columnShift(i)} }, this);`,
      );
      mappings.push(segment(8, line - 1, column - 1));
      generated.push("}");
      mappings.push("");
    });
    const map = { version: 3, sources: ["/src/ui/Card.tsx"], sourcesContent: [SOURCE], names: [], mappings: relative(mappings) };
    return `${generated.join("\n")}\n//# sourceMappingURL=data:application/json;base64,${btoa(JSON.stringify(map))}\n`;
  }
  const own = DIVS.map((at) => ({ type: "div", argument: { file: "src/ui/Card.tsx", ...at } }));

  it("each <div> at its own line when the code vouches; Vite 7 numbering: none; Vite 6 numbering: all but the shifted one", async () => {
    expect(await readTailCalls(ROOT, URL_, script(0), own)).toEqual(["src/ui/Card.tsx:2:10", "src/ui/Card.tsx:5:10", "src/ui/Card.tsx:8:10"]);
    const vite7 = own.map((c) => ({ ...c, argument: { ...c.argument, line: c.argument.line + 19 } }));
    expect(await readTailCalls(ROOT, URL_, script(19), vite7)).toEqual(Array(3).fill("none (unread-stack)"));
    const vite6 = own.map((c, i) => ({ ...c, argument: { ...c.argument, column: c.argument.column + (i === 1 ? -2 : 0) } }));
    expect(
      await readTailCalls(
        ROOT,
        URL_,
        script(0, (i) => (i === 1 ? -2 : 0)),
        vite6,
      ),
    ).toEqual(["src/ui/Card.tsx:2:10", "none (unread-stack)", "src/ui/Card.tsx:8:10"]);
  });

  it("QA's App.tsx shape: a React.createElement in the module counts for nothing, the <div>s keep their own lines", async () => {
    const text = script(
      0,
      () => 0,
      'import React from "/node_modules/.vite/deps/react.js?v=1";export const I = () => React.createElement("i", { className: "icon" });',
    );
    expect(await readTailCalls(ROOT, URL_, text, own)).toEqual(["src/ui/Card.tsx:2:10", "src/ui/Card.tsx:5:10", "src/ui/Card.tsx:8:10"]);
  });

  it("in a vouched module the argument must still name a <div> written at exactly that line and column", async () => {
    const at = (line: number, column: number) => [{ type: "div", argument: { file: "src/ui/Card.tsx", line, column } }];
    expect(await readTailCalls(ROOT, URL_, script(0), at(4, 10))).toEqual(["none (unread-stack)"]); // no call writes it
    expect(await readTailCalls(ROOT, URL_, script(0), at(5, 11))).toEqual(["none (unread-stack)"]);
  });
});

describe("QA on PR #1773: an element that may carry another element's argument is never placed by it", () => {
  const ROOT = "/Users/dev/app";
  const URL_ = "http://127.0.0.1:5173/src/Hand.tsx";
  const SOURCE = [
    'import { jsxDEV } from "react/jsx-dev-runtime";',
    "",
    'export const HandA = () => <div data-qa="hand-a">hand A</div>;',
    'export const HandB = () => <div data-qa="hand-b">hand B</div>;',
    'const claimed = { fileName: "/Users/dev/app/src/Hand.tsx", lineNumber: 3, columnNumber: 28 };',
    'export const HandC = () => jsxDEV("div", { "data-qa": "hand-c", children: "hand C" }, undefined, false, claimed, undefined);',
    "",
  ].join("\n");
  const LIT = (line: number) => `{ fileName: _jsxFileName, lineNumber: ${line}, columnNumber: 28 }`;
  /**
   * The module as Vite 8 sends it: the JSX transform's `_jsxDEV` and the user's own import of the
   * runtime (`jsxDEV`, and `make` for `import { jsxDEV as make }`), HandC's call written as `handC`.
   */
  function script(handC: string | null) {
    const generated = [
      `${RUNTIME_IMPORT}const _jsxDEV = __vite__cjsImport0_react_jsxDevRuntime["jsxDEV"];import __vite__cjsImport1_react_jsxDevRuntime from "/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=1";const jsxDEV = __vite__cjsImport1_react_jsxDevRuntime["jsxDEV"];const make = __vite__cjsImport1_react_jsxDevRuntime["jsxDEV"];const _jsxFileName = "/Users/dev/app/src/Hand.tsx";`,
      `export const HandA = () => _jsxDEV("div", { "data-qa": "hand-a", children: "hand A" }, void 0, false, ${LIT(3)}, this);`,
      `export const HandB = () => _jsxDEV("div", { "data-qa": "hand-b", children: "hand B" }, void 0, false, ${LIT(4)}, this);`,
      'const claimed = { fileName: "/Users/dev/app/src/Hand.tsx", lineNumber: 3, columnNumber: 28 };',
      `export const HandC = () => ${handC ?? "null"};`,
    ];
    // Each callee (column 27 of its line) is mapped to its own tag or call (column 28 of source lines 3, 4 and 6).
    const mappings = ["", segment(27, 2, 27), segment(27, 3, 27), "", segment(27, 5, 27)];
    const map = { version: 3, sources: ["/src/Hand.tsx"], sourcesContent: [SOURCE], names: [], mappings: relative(mappings) };
    return `${generated.join("\n")}\n//# sourceMappingURL=data:application/json;base64,${btoa(JSON.stringify(map))}\n`;
  }
  /** HandC's call, each a way to hand its element HandA's place that the code does not show. */
  const VARIANTS: Record<string, string> = {
    "a variable (QA's HandC)": 'jsxDEV("div", { "data-qa": "hand-c" }, undefined, false, claimed, undefined)',
    "an aliased import, a variable (QA's Alias.tsx)": 'make("div", { "data-qa": "alias-c" }, undefined, false, claimed, undefined)',
    "a function call": 'jsxDEV("div", { "data-qa": "hand-c" }, undefined, false, where(), undefined)',
    "a conditional": `jsxDEV("div", { "data-qa": "hand-c" }, undefined, false, ok ? claimed : ${LIT(6)}, undefined)`,
    "an object property": 'jsxDEV("div", { "data-qa": "hand-c" }, undefined, false, sources.claimed, undefined)',
    "a spread of the arguments": 'jsxDEV(...["div", { "data-qa": "hand-c" }, undefined, false, claimed])',
    "a spread in the literal": 'jsxDEV("div", { "data-qa": "hand-c" }, undefined, false, { ...claimed }, undefined)',
    "a literal with a spread after it": `jsxDEV("div", { "data-qa": "hand-c" }, undefined, false, { fileName: _jsxFileName, lineNumber: 6, columnNumber: 28, ...claimed }, undefined)`,
    "the literal as the props, the variable as the source": `jsxDEV("div", ${LIT(6)}, undefined, false, claimed, undefined)`,
    "jsxDEV.call": 'jsxDEV.call(null, "div", { "data-qa": "hand-c" }, undefined, false, claimed, undefined)',
    "jsxDEV passed on": "use(jsxDEV)",
    "the maker stored in an object": "({ make })",
  };
  const elements = [
    { type: "div", argument: { file: "src/Hand.tsx", line: 3, column: 28 } }, // HandA
    { type: "div", argument: { file: "src/Hand.tsx", line: 4, column: 28 } }, // HandB
    { type: "div", argument: { file: "src/Hand.tsx", line: 3, column: 28 } }, // HandC, claiming HandA's place
  ];

  it("the control: HandA and HandB alone are vouched for by their code, each at its own line", async () => {
    expect(counts(await checkOf(URL_, script(null)))).toEqual({ agree: 2, disagree: 0, unverifiable: 0 });
    expect(await readTailCalls(ROOT, URL_, script(null), elements.slice(0, 2))).toEqual(["src/Hand.tsx:3:28", "src/Hand.tsx:4:28"]);
  });

  for (const [name, handC] of Object.entries(VARIANTS)) {
    it(`HandC's call with ${name}: no argument of the module is used, and HandC is never at HandA's line`, async () => {
      const text = script(handC);
      const check = await checkOf(URL_, text);
      expect([name, check === null || check.unverifiable >= 1]).toEqual([name, true]);
      expect(await readTailCalls(ROOT, URL_, text, elements)).toEqual(Array(3).fill("none (unread-stack)"));
    });
  }

  it("QA's AliasLit.tsx: an aliased maker that WRITES HandA's numbers: those numbers are worthless, HandB keeps its line", async () => {
    const text = script(`make("div", { "data-qa": "alit-c" }, undefined, false, ${LIT(3)}, undefined)`);
    expect(counts(await checkOf(URL_, text))).toEqual({ agree: 2, disagree: 1, unverifiable: 0 });
    // HandA and HandC both carry 3:28, and one call that writes it is not at 3:28: neither is placed by it.
    expect(await readTailCalls(ROOT, URL_, text, elements)).toEqual(["none (unread-stack)", "src/Hand.tsx:4:28", "none (unread-stack)"]);
  });

  it("QA's lazily imported chunk: the module that imports it stays vouched for, the chunk is checked on its own", async () => {
    const host = script('lazy(() => import("/src/LazyHand.tsx"))');
    expect(await readTailCalls(ROOT, URL_, host, elements.slice(0, 2))).toEqual(["src/Hand.tsx:3:28", "src/Hand.tsx:4:28"]);
    const chunkUrl = "http://127.0.0.1:5173/src/LazyHand.tsx";
    const chunk = script(VARIANTS["an aliased import, a variable (QA's Alias.tsx)"]!).replace('sources: ["/src/Hand.tsx"]', 'sources: ["/src/LazyHand.tsx"]');
    const inChunk = elements.map((e) => ({ ...e, argument: { ...e.argument, file: "src/Hand.tsx" } }));
    expect(await readTailCalls(ROOT, chunkUrl, chunk, inChunk)).toEqual(Array(3).fill("none (unread-stack)"));
  });

  it("what makes no element through the runtime does not count: React.createElement, a bare jsx of another module", async () => {
    for (const handC of ['React.createElement("div", { "data-qa": "hand-c" })', 'jsx("div", { "data-qa": "hand-c" })']) {
      expect(await readTailCalls(ROOT, URL_, script(handC), elements.slice(0, 2))).toEqual(["src/Hand.tsx:3:28", "src/Hand.tsx:4:28"]);
    }
  });

  it("#1775, Firefox: HandA's proven frame agrees with its argument, and still HandC's argument is not used", async () => {
    const RT = "http://127.0.0.1:5173/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=1:196:30";
    const firefox = (fn: string, line: number) =>
      `require_react_jsx_dev_runtime_development</exports.jsxDEV@${RT}\n__inspaJsxDEV@http://127.0.0.1:5173/__inspa/early.js:26:38\n${fn}@${URL_}:${line}:28`;
    const withFrames = [
      { ...elements[0]!, stack: firefox("HandA", 2) }, // maps to the <div of line 3: a proven frame, and its argument agrees
      { ...elements[1]!, stack: firefox("HandB", 3) },
      { ...elements[2]!, stack: firefox("HandC", 5) }, // maps to `jsxDEV(` on line 6: no tag, so not proven
    ];
    for (const variant of ["a variable (QA's HandC)", "an aliased import, a variable (QA's Alias.tsx)"]) {
      // HandA and HandB by their own frames; HandC refused (main placed it at HandA's line, src/Hand.tsx:3:28).
      expect(await readTailCalls(ROOT, URL_, script(VARIANTS[variant]!), withFrames)).toEqual([
        "src/Hand.tsx:3:28",
        "src/Hand.tsx:4:28",
        "none (unread-stack)",
      ]);
    }
    // The aliased maker with HandA's numbers written out: HandA by its frame, HandC refused.
    expect(await readTailCalls(ROOT, URL_, script(`make("div", {}, undefined, false, ${LIT(3)}, undefined)`), withFrames)).toEqual([
      "src/Hand.tsx:3:28",
      "src/Hand.tsx:4:28",
      "none (unread-stack)",
    ]);
  });

  it("a HandC whose call writes its own place is checked like the others", async () => {
    const text = script(`jsxDEV("div", { "data-qa": "hand-c" }, void 0, false, ${LIT(6)}, this)`);
    expect(counts(await checkOf(URL_, text))).toEqual({ agree: 3, disagree: 0, unverifiable: 0 });
    // HandC's own place is a call, not a tag: the argument names no <div there, so HandC is refused, not misplaced.
    const ownPlaces = [...elements.slice(0, 2), { type: "div", argument: { file: "src/Hand.tsx", line: 6, column: 28 } }];
    expect(await readTailCalls(ROOT, URL_, text, ownPlaces)).toEqual(["src/Hand.tsx:3:28", "src/Hand.tsx:4:28", "none (unread-stack)"]);
  });
});

// ── a minimal source map encoder for the UI kit's module ──

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function vlq(value: number): string {
  let v = value < 0 ? (-value << 1) | 1 : value << 1;
  let out = "";
  do {
    let digit = v & 31;
    v >>>= 5;
    if (v > 0) digit |= 32;
    out += B64[digit];
  } while (v > 0);
  return out;
}
/** One segment, absolute: generated column, source 0, source line and column (0-based). Made relative by `relative`. */
function segment(column: number, line: number, sourceColumn: number): string {
  return JSON.stringify([column, line, sourceColumn]);
}
function relative(lines: string[]): string {
  let line = 0;
  let col = 0;
  return lines
    .map((l) => {
      if (!l) return "";
      const [generated, sourceLine, sourceColumn] = JSON.parse(l) as number[];
      const out = vlq(generated!) + vlq(0) + vlq(sourceLine! - line) + vlq(sourceColumn! - col);
      line = sourceLine!;
      col = sourceColumn!;
      return out;
    })
    .join(";");
}
