/**
 * #1704, QA on PR #1773: every use a module's code makes of React's JSX runtime, by data flow from
 * its import. The shapes are what Vite 8 sends for each source (an `import { jsxDEV as make }` comes
 * out as `const make = __vite__cjsImport1_react_jsxDevRuntime["jsxDEV"]`).
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { JSX_USES_HEADER, JSX_USES_PATH, MAX_JSX_USES_MODULE, startProxy } from "../index.js";
import { createUsesPool } from "./runtime-uses-pool.js";
import { runtimeUses, type RuntimeUses } from "./runtime-uses.js";

const RT = "/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=1a2b3c4d";
/** A module as Vite 8 (oxc) sends it: the JSX transform's own runtime binding, then `body`. */
const vite = (...body: string[]) =>
  [
    `import __vite__cjsImport0_react_jsxDevRuntime from "${RT}"; const _jsxDEV = __vite__cjsImport0_react_jsxDevRuntime["jsxDEV"];`,
    `var _jsxFileName = "/app/src/Hand.tsx";`,
    `export const HandA = () => /* @__PURE__ */ _jsxDEV("div", { "data-qa": "hand-a", children: "hand A" }, void 0, false, { fileName: _jsxFileName, lineNumber: 3, columnNumber: 28 }, this);`,
    ...body,
  ].join("\n");
/** The user's own import of the runtime, as Vite rewrites it. */
const userImport = (local: string) =>
  `import __vite__cjsImport1_react_jsxDevRuntime from "${RT}"; const ${local} = __vite__cjsImport1_react_jsxDevRuntime["jsxDEV"];`;
const claimed = `const claimed = { fileName: "/app/src/Hand.tsx", lineNumber: 3, columnNumber: 28 };`;
const unproven = (uses: RuntimeUses) => uses.ok === false || uses.calls.some((call) => call.argument === null);

describe("the module's element-maker calls, followed from the runtime's import", () => {
  it("Vite's own JSX calls: every one, with its callee's place and its literal", async () => {
    const uses = await runtimeUses(vite());
    expect(uses).toEqual({ ok: true, calls: [{ line: 3, column: 44, argument: { line: 3, column: 28 } }] });
  });

  it("the recorded Vite 6, 7 and 8 modules (esbuild, oxc, SWC) and the JavaScriptCore page's: every call written out", async () => {
    const base = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "test", "fixtures", "compat", "spike-react19");
    let modules = 0;
    for (const dir of ["recorded", "recorded-engines"]) {
      for (const file of readdirSync(path.join(base, dir)).filter((f) => /^(vite|jsc-vite)/.test(f) && f.endsWith(".json"))) {
        const recording = JSON.parse(readFileSync(path.join(base, dir, file), "utf8")) as { scripts?: Record<string, { text: string }> };
        for (const [url, { text }] of Object.entries(recording.scripts ?? {})) {
          const uses = await runtimeUses(text);
          expect([file, url, uses.ok, uses.ok && uses.calls.every((c) => c.argument)]).toEqual([file, url, true, true]);
          expect(uses.ok && uses.calls.length).toBeGreaterThanOrEqual(2);
          modules++;
        }
      }
    }
    expect(modules).toBeGreaterThanOrEqual(8);
  });

  it("an aliased import of the maker (QA's Alias.tsx): followed, and its call without a literal makes the module unproven", async () => {
    const uses = await runtimeUses(
      vite(userImport("make"), claimed, `export const AliasC = () => make("div", { "data-qa": "alias-c" }, undefined, false, claimed, undefined);`),
    );
    expect(uses.ok && uses.calls.map((c) => c.argument)).toEqual([{ line: 3, column: 28 }, null]);
    expect(unproven(uses)).toBe(true);
  });

  it("an aliased maker called with a LITERAL that names another element (QA's AliasLit.tsx): reported with that literal, for the map to refuse", async () => {
    const uses = await runtimeUses(
      vite(
        userImport("make"),
        `export const LitC = () => make("div", {}, undefined, false, { fileName: "/app/src/Hand.tsx", lineNumber: 3, columnNumber: 28 }, undefined);`,
      ),
    );
    // The call's callee is at line 5; its literal says 3:28. The page's map says where line 5 is written: not there.
    expect(uses).toEqual({
      ok: true,
      calls: [
        { line: 3, column: 44, argument: { line: 3, column: 28 } },
        { line: 5, column: 27, argument: { line: 3, column: 28 } },
      ],
    });
  });

  it("aliases of aliases, destructuring and member reads with a literal key are followed", async () => {
    for (const body of [
      [userImport("make"), "const again = make;", `export const C = () => again("div", {}, undefined, false, claimed);`],
      [`import rt from "${RT}";`, `const { jsxDEV: make } = rt;`, `export const C = () => make("div", {}, undefined, false, claimed);`],
      [`import * as RT from "react/jsx-dev-runtime";`, `export const C = () => RT.jsxDEV("div", {}, undefined, false, claimed);`],
      [`import rt from "${RT}";`, `const inner = rt["default"];`, `export const C = () => inner.jsxDEV("div", {}, undefined, false, claimed);`],
    ]) {
      const uses = await runtimeUses(vite(claimed, ...body));
      expect([body.join(" "), unproven(uses)]).toEqual([body.join(" "), true]);
    }
  });
});

describe("QA's HandC and its variants: any use that cannot be checked makes the module unproven", () => {
  const VARIANTS: Record<string, string[]> = {
    "a variable (QA's HandC)": [userImport("jsxDEV"), claimed, `export const HandC = () => jsxDEV("div", {}, undefined, false, claimed, undefined);`],
    "a function call": [userImport("jsxDEV"), `export const HandC = () => jsxDEV("div", {}, undefined, false, where(), undefined);`],
    "a conditional": [
      userImport("jsxDEV"),
      claimed,
      `export const HandC = () => jsxDEV("div", {}, undefined, false, ok ? claimed : { fileName: "x", lineNumber: 6, columnNumber: 28 }, undefined);`,
    ],
    "an object property": [userImport("jsxDEV"), `export const HandC = () => jsxDEV("div", {}, undefined, false, sources.claimed, undefined);`],
    "a spread of the arguments": [userImport("jsxDEV"), `export const HandC = () => jsxDEV(...args);`],
    "a spread in the literal": [userImport("jsxDEV"), claimed, `export const HandC = () => jsxDEV("div", {}, undefined, false, { ...claimed }, undefined);`],
    "a literal with a spread after it": [
      userImport("jsxDEV"),
      claimed,
      `export const HandC = () => jsxDEV("div", {}, undefined, false, { fileName: "x", lineNumber: 6, columnNumber: 28, ...claimed }, undefined);`,
    ],
    "a computed line": [
      userImport("jsxDEV"),
      `export const HandC = () => jsxDEV("div", {}, undefined, false, { fileName: "x", lineNumber: 2 + 1, columnNumber: 28 }, undefined);`,
    ],
    ".call": [userImport("jsxDEV"), `export const HandC = () => jsxDEV.call(null, "div", {}, undefined, false, claimed);`],
    ".apply": [userImport("jsxDEV"), `export const HandC = () => jsxDEV.apply(null, ["div", {}]);`],
    "passed on": [userImport("jsxDEV"), `export const HandC = () => make(jsxDEV);`],
    "stored in an object": [userImport("jsxDEV"), `export const kit = { jsxDEV };`],
    "a let": [`import rt from "${RT}";`, `let m = rt.jsxDEV;`],
    "re-assigned": [userImport("m"), `m = other;`],
    exported: [`import rt from "${RT}";`, `export const make = rt.jsxDEV;`],
    "a computed key": [`import rt from "${RT}";`, `const key = "jsxDEV";`, `export const C = () => rt[key]("div", {}, undefined, false, claimed);`],
    "the runtime passed on": [`import rt from "${RT}";`, `use(rt);`],
    "an optional call": [
      userImport("jsxDEV"),
      `export const C = () => jsxDEV?.("div", {}, undefined, false, { fileName: "x", lineNumber: 6, columnNumber: 28 });`,
    ],
    "a dynamic import of the runtime": [`export const load = () => import("react/jsx-dev-runtime");`],
    "a dynamic import of a computed specifier": [`export const load = (name) => import(name);`],
    eval: [`eval("1");`],
    "new Function": [`const f = new Function("return 1");`],
    "a parse error": [`export const = ;`],
  };
  for (const [name, body] of Object.entries(VARIANTS)) {
    it(name, async () => {
      expect([name, unproven(await runtimeUses(vite(...body)))]).toEqual([name, true]);
    });
  }

  it("what does not make an element through the runtime does not count: React.createElement, a lazy chunk's import, Fragment", async () => {
    const uses = await runtimeUses(
      vite(
        `import React from "/node_modules/.vite/deps/react.js?v=1"; const Fragment = __vite__cjsImport0_react_jsxDevRuntime["Fragment"];`,
        `export const I = () => React.createElement("i", { className: "icon" });`,
        `const Lazy = React.lazy(() => import("/src/LazyHand.tsx"));`,
        `export const F = () => Fragment;`,
      ),
    );
    expect(uses).toEqual({ ok: true, calls: [{ line: 3, column: 44, argument: { line: 3, column: 28 } }] });
  });

  it("a look-alike module is not the runtime: its makers are its own module's business", async () => {
    const uses = await runtimeUses(
      vite(`import fake from "/src/my-jsx-dev-runtime.js";`, `export const C = () => fake.jsxDEV("div", {}, undefined, false, claimed);`),
    );
    expect(uses.ok && uses.calls).toHaveLength(1);
  });
});

/** QA on PR #1773: a chain of `const` aliases declared in reverse order (`const a20000 = a19999; ... const a0 = _jsxDEV;`). */
const reverseChain = (n: number) => {
  const lines = [`import R from "${RT}"; const _jsxDEV = R["jsxDEV"];`];
  for (let i = n; i >= 1; i--) lines.push(`const a${i} = a${i - 1};`);
  lines.push("const a0 = _jsxDEV;");
  return lines.join("\n");
};

describe("cost (QA on PR #1773)", () => {
  it("a reverse-ordered chain of 20,000 aliases is read in well under a second (it took 67 s)", async () => {
    await runtimeUses(""); // the parser loads once
    const code = reverseChain(20_000);
    const started = performance.now();
    const uses = await runtimeUses(code);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(uses).toEqual({ ok: true, calls: [] }); // every alias is a const that is never used: nothing to check
  });

  it("the pool: one answer per module text, a time limit, and a bounded queue", async () => {
    const pool = createUsesPool({ timeoutMs: 20_000, maxQueue: 1 });
    try {
      const code = vite();
      const first = await pool.run(code);
      expect(first).toEqual({ ok: true, calls: [{ line: 3, column: 44, argument: { line: 3, column: 28 } }] });
      expect(await pool.run(code)).toBe(first); // from the cache, not parsed again
      // One parsing, one waiting: a third is answered at once.
      const big = (i: number) => `${reverseChain(30_000)}\n// ${i}`;
      const running = [pool.run(big(1)), pool.run(big(2))];
      expect(await pool.run(big(3))).toEqual({ ok: false, reason: "too many modules waiting" });
      for (const uses of await Promise.all(running)) expect(uses.ok).toBe(true);
    } finally {
      await pool.close();
    }
    const slow = createUsesPool({ timeoutMs: 1 });
    try {
      expect(await slow.run(reverseChain(30_000))).toEqual({ ok: false, reason: "too slow to read" });
      // The worker was replaced: the next module is read.
      const fast = createUsesPool({ timeoutMs: 20_000 });
      expect((await fast.run(vite())).ok).toBe(true);
      await fast.close();
    } finally {
      await slow.close();
    }
  }, 60_000);
});

describe("GET /__inspa/jsx-uses on the proxy", () => {
  let upstream: Server;
  let target: string;
  let slowModule = "";
  beforeAll(async () => {
    slowModule = `${reverseChain(40_000)}\n${"// padding\n".repeat(1)}`;
    upstream = http.createServer((req, res) => {
      const body =
        req.url === "/src/Hand.tsx?t=1"
          ? vite(userImport("make"), claimed, `export const C = () => make("div", {}, undefined, false, claimed);`)
          : req.url === "/src/Big.tsx"
            ? "x".repeat(MAX_JSX_USES_MODULE + 1)
            : req.url === "/src/Slow.tsx"
              ? slowModule
              : req.url === "/"
                ? "<!doctype html><title>app</title>"
                : null;
      if (body === null) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { "content-type": req.url === "/" ? "text/html" : "text/javascript" }).end(body);
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", () => resolve()));
    target = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    upstream.closeAllConnections();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  });
  const ask = (proxy: { url: string }, url: string, headers: Record<string, string> = { [JSX_USES_HEADER]: "1" }, method = "GET") =>
    fetch(`${proxy.url}${JSX_USES_PATH}?url=${encodeURIComponent(url)}`, { method, headers });

  it("reads the module from the dev server itself, and answers its uses with the hash of the text it read", async () => {
    const proxy = await startProxy({ target, root: process.cwd() });
    try {
      // A same-origin fetch of the page sends no Origin on a GET: answered.
      const response = await ask(proxy, "/src/Hand.tsx?t=1");
      expect(response.status).toBe(200);
      const body = (await response.json()) as { ok: boolean; calls: unknown[]; hash: string };
      expect(body).toMatchObject({
        ok: true,
        calls: [
          { line: 3, column: 44, argument: { line: 3, column: 28 } },
          { line: 6, column: 24, argument: null },
        ],
      });
      expect(body.hash).toMatch(/^[0-9a-f]{16}$/);
      // Same origin, said so.
      expect((await ask(proxy, "/src/Hand.tsx?t=1", { [JSX_USES_HEADER]: "1", Origin: proxy.url, "Sec-Fetch-Site": "same-origin" })).status).toBe(200);
    } finally {
      await proxy.close();
    }
  });

  it("refuses another site, a request without the header, a post, and a module URL that is not a path of the dev server", async () => {
    const proxy = await startProxy({ target, root: process.cwd() });
    try {
      expect((await ask(proxy, "/src/Hand.tsx?t=1", { [JSX_USES_HEADER]: "1", Origin: "https://evil.example" })).status).toBe(403);
      expect((await ask(proxy, "/src/Hand.tsx?t=1", { [JSX_USES_HEADER]: "1", "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
      expect((await ask(proxy, "/src/Hand.tsx?t=1", {})).status).toBe(403); // a simple request (form, <img>, text/plain post) carries no such header
      expect((await ask(proxy, "/src/Hand.tsx?t=1", { "Content-Type": "text/plain" }, "POST")).status).toBe(405);
      for (const url of ["http://evil.example/x.js", "//evil.example/x.js", "src/Hand.tsx", `${JSX_USES_PATH}?url=/`])
        expect([url, (await ask(proxy, url)).status]).toEqual([url, 400]);
    } finally {
      await proxy.close();
    }
  });

  it("a rebound DNS name (Host: evil.example:<port>, with the matching Origin) gets 403, here and on every /__inspa/ URL (QA on PR #1773)", async () => {
    const proxy = await startProxy({ target, root: process.cwd() });
    /** A raw request, so that `Host` is what a rebound page sends. */
    const raw = (path: string, host: string, extra = "") =>
      new Promise<number>((resolve, reject) => {
        const req = http.request(
          {
            host: "127.0.0.1",
            port: proxy.port,
            path,
            headers: { Host: host, ...(extra ? { [JSX_USES_HEADER]: "1", Origin: `http://${host}`, "Sec-Fetch-Site": "same-origin" } : {}) },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on("error", reject);
        req.end();
      });
    try {
      const evil = `evil.example:${proxy.port}`;
      const usesPath = `${JSX_USES_PATH}?url=${encodeURIComponent("/src/Hand.tsx?t=1")}`;
      expect(await raw(usesPath, evil, "with the page's headers")).toBe(403);
      for (const path of ["/__inspa/client.js", "/__inspa/rev?f=src/App.tsx", "/__inspa/early.js", "/__inspa/overlay/client.js"])
        expect([path, await raw(path, evil)]).toEqual([path, 403]);
      // Another port on a loopback name is not the proxy either.
      expect(await raw(usesPath, `127.0.0.1:${proxy.port + 1}`, "with the page's headers")).toBe(403);
      // The proxy's own names pass.
      expect(await raw(usesPath, `127.0.0.1:${proxy.port}`, "with the page's headers")).toBe(200);
      expect(await raw(usesPath, `localhost:${proxy.port}`, "with the page's headers")).toBe(200);
    } finally {
      await proxy.close();
    }
  });

  it("a module larger than the limit, or one the dev server does not have, is unproven", async () => {
    const proxy = await startProxy({ target, root: process.cwd() });
    try {
      expect(await (await ask(proxy, "/src/Big.tsx")).json()).toEqual({ ok: false, reason: "the module could not be read" });
      expect(await (await ask(proxy, "/src/Gone.tsx")).json()).toEqual({ ok: false, reason: "the module could not be read" });
    } finally {
      await proxy.close();
    }
  });

  it("while a module is being read, the app's own requests through the proxy are not held up", async () => {
    const proxy = await startProxy({ target, root: process.cwd() });
    try {
      const reading = ask(proxy, "/src/Slow.tsx").then(() => performance.now());
      await new Promise((resolve) => setTimeout(resolve, 30)); // the module is fetched and handed to the worker
      const started = performance.now();
      const page = await fetch(`${proxy.url}/`);
      const pageMs = performance.now() - started;
      expect(page.status).toBe(200);
      const readAt = await reading;
      // The page came back long before the read did (on the event loop it waited for the whole parse).
      expect(pageMs).toBeLessThan(250);
      expect(readAt - started).toBeGreaterThan(pageMs);
    } finally {
      await proxy.close();
    }
  }, 30_000);
});
