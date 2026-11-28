// Playwright project `runtime-source-webpack` (derived from this file, see e2e/projects.mjs): for each webpack
// app that is not Next, the spec starts its own `inspa` on a temp copy of a compat fixture with no Inspa plugin,
// so the page is served through the local proxy: `webpack-babel-react18` (webpack 5 + babel-loader, eval source
// maps), `webpack-babel-react19`, and `cra5-react18` (react-scripts 5, cheap-module-source-map, one bundle).
//
// E2E for #1614. The proxy adds three statements to the webpack runtime it serves
// (packages/cli/src/proxy/webpack-runtime.ts), which hand `__webpack_require__` to the early script's capture;
// nothing the app's code can see is patched. Per toolchain:
// - webpack's runtime text in the app's own code (a string, a multi-line template literal with webpack's line
//   prefix, a comment, a regex: QA on PR #1653) is left as it is, and the real runtime is still found;
// - nothing observable changes for the app (QA's probe on PR #1653, run as the app's first module): an `i` set
//   on a function is just set, a frozen function still throws in strict code, `Function.prototype` has no `i`;
// - twelve element shapes are stamped at the opening tag of the same element: memo, forwardRef, two rows of a
//   map, a conditional, a fragment child, one component from another file used twice, a HOC's box and inner
//   element, a `React.lazy` chunk rendered 800 ms after load, and the app's <h1>;
// - the selection of ProjectDetail's <h2> carries a token the server accepts; a line added above it moves the
//   stamp one line down after the hot update, the old token is refused (409) and the new one accepted;
// - webpack-babel-react18 again with a second entry that has a runtime of its own on the same page: its element is
//   stamped exactly or not at all, and the first runtime's stamps stay exact.
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { basename, dirname, join } from "node:path";
import { expect, test, type FrameLocator, type Page } from "@playwright/test";
// @ts-expect-error the compat harness is plain .mjs with no declarations
import { acquireLock, prepareLockfileFixture } from "../scripts/compat/lib/prepare.mjs";
import { cliBin, expectInApp, git, killTree, product, reloadFrame, removeDir, seedWorkspace, startInspa } from "./helpers";

interface Case {
  name: string;
  fixture: string;
  entry: string;
  /** Add a second entry bundle (a second webpack runtime on the page). */
  secondRuntime?: boolean;
}
const CASES: Case[] = [
  { name: "webpack-babel-react18", fixture: "webpack-babel-react18", entry: "src/main.tsx" },
  // Two entries with a runtime each share one hot-update global (same `uniqueName`): the last runtime's wins and
  // webpack's own hot updates of the first entry stop, so this case checks the page as it loads, not an update.
  { name: "webpack-babel-react18, two runtimes", fixture: "webpack-babel-react18", entry: "src/main.tsx", secondRuntime: true },
  { name: "webpack-babel-react19", fixture: "webpack-babel-react19", entry: "src/main.tsx" },
  { name: "cra5-react18", fixture: "cra5-react18", entry: "src/index.tsx" },
];

const SHAPES = `import { forwardRef, lazy, memo, Suspense, useEffect, useState, type ComponentType } from "react";
import { Tile } from "./shapes/Tile";
import { Decoys } from "./shapes/Decoys";

const MemoNote = memo(function MemoNote() {
  return <p className="shape-memo">memo text</p>;
});
const Fwd = forwardRef<HTMLParagraphElement>(function Fwd(_props, ref) {
  return <p ref={ref} className="shape-forward">forwardRef</p>;
});
function withBox(Inner: ComponentType) {
  return function Boxed() {
    return <div className="shape-hoc-box"><Inner /></div>;
  };
}
const HocInner = () => <span className="shape-hoc-inner">hoc</span>;
const Hoc = withBox(HocInner);
const LazyPanel = lazy(() => import("./shapes/LazyPanel"));

export function Shapes() {
  const [later, setLater] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLater(true), 800);
    return () => clearTimeout(timer);
  }, []);
  return (
    <section className="shapes">
      <MemoNote />
      <Fwd />
      <ul>{["one", "two"].map((n) => <li key={n} className="shape-item">{n}</li>)}</ul>
      {later ? <p className="shape-cond">shown</p> : null}
      <>
        <em className="shape-fragment">fragment</em>
      </>
      <Tile label="first" />
      <Tile label="second" />
      <Hoc />
      <Decoys />
      {later ? (
        <Suspense fallback={null}>
          <LazyPanel />
        </Suspense>
      ) : null}
    </section>
  );
}
`;
// QA on PR #1653: webpack's runtime text in the app's own code (a string, a template literal reproducing its
// lines, a comment, a regex). The module table comes before the runtime: the proxy must edit neither.
const ANCHOR = "__webpack_require__.m = __webpack_modules__; __webpack_require__.c = __webpack_module_cache__; __webpack_require__.i = [];";
const ANCHOR_LINES = [
  "/******/ \t__webpack_require__.m = __webpack_modules__;",
  "/******/ \t",
  "/******/ \t__webpack_require__.c = __webpack_module_cache__;",
  "/******/ \t__webpack_require__.i = [];",
  '/******/ \t\tself["webpackHotUpdateapp"] = (chunkId, moreModules, runtime) => {',
].join("\n");
const DECOYS = `export const IN_STRING = ${JSON.stringify(ANCHOR)};
export const IN_TEMPLATE = \`
${ANCHOR_LINES.replace(/\t/g, "\\t")}
\`;
// ${ANCHOR}
/* ${ANCHOR} */
const IN_REGEX = /__webpack_require__.m = __webpack_modules__; __webpack_require__.c = __webpack_module_cache__; __webpack_require__.i = \\[\\];/;
export function Decoys() {
  return <pre className="decoys" hidden>{JSON.stringify([IN_STRING, IN_TEMPLATE, String(IN_REGEX)])}</pre>;
}
`;
const TILE = `export function Tile({ label }: { label: string }) {
  return <span className="shape-tile">{label}</span>;
}
`;
const LAZY = `export default function LazyPanel() {
  return <aside className="shape-lazy">lazy</aside>;
}
`;
const SECOND = `import { createRoot } from "react-dom/client";

const host = document.createElement("div");
document.body.append(host);
createRoot(host).render(<p className="second-root">second runtime</p>);
`;
// QA's probe (PR #1653): what the app's own code sees while the page loads. Imported first by the entry.
const PROBE = `const fn = function () {} as unknown as { m?: object; c?: object; i?: unknown[] };
fn.m = {};
fn.c = {};
fn.i = [1];
let frozenThrows = false;
try {
  const frozen = Object.freeze(function () {}) as unknown as { i?: number };
  frozen.i = 1;
} catch {
  frozenThrows = true;
}
(window as unknown as { __e2eEarly?: object }).__e2eEarly = {
  length: fn.i.length,
  frozenThrows,
  inFunction: "i" in function () {},
  onPrototype: Object.getOwnPropertyDescriptor(Function.prototype, "i") !== undefined,
};
export {};
`;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

/** Where the element whose opening tag starts with `needle` is in `text`: `file:line:column`. */
function at(file: string, text: string, needle: string): string {
  const lines = text.split("\n");
  const line = lines.findIndex((l) => l.includes(needle));
  if (line < 0 || lines.slice(line + 1).some((l) => l.includes(needle))) throw new Error(`"${needle}" is not in ${file} exactly once`);
  return `${file}:${line + 1}:${lines[line]!.indexOf(needle) + 1}`;
}

async function setUp(c: Case): Promise<{ tmp: string; child: ChildProcess; url: string }> {
  const fixture = join(product, "scripts", "compat", "test", "fixtures", c.fixture);
  const release = (await acquireLock()) as () => Promise<void> | void;
  let modules: string;
  try {
    modules = join((prepareLockfileFixture(fixture, c.fixture) as { workDir: string }).workDir, "node_modules");
  } finally {
    await release();
  }
  const tmp = mkdtempSync(join(product, "examples", ".e2e-runtime-source-webpack-"));
  cpSync(fixture, tmp, { recursive: true, filter: (src) => !["node_modules", "dist", "build", "compat.json"].includes(basename(src)) });
  symlinkSync(modules, join(tmp, "node_modules"), "dir");
  const write = (file: string, text: string) => {
    mkdirSync(dirname(join(tmp, file)), { recursive: true });
    writeFileSync(join(tmp, file), text);
  };
  write("src/Shapes.tsx", SHAPES);
  write("src/shapes/Tile.tsx", TILE);
  write("src/shapes/LazyPanel.tsx", LAZY);
  write("src/shapes/Decoys.tsx", DECOYS);
  write("src/qaProbe.ts", PROBE);
  const app = readFileSync(join(tmp, "src/App.tsx"), "utf8");
  write("src/App.tsx", `import { Shapes } from "./Shapes";\n${app.replace("      <footer", "      <Shapes />\n      <footer")}`);
  write(c.entry, `import "./qaProbe";\n${readFileSync(join(tmp, c.entry), "utf8")}`);
  // The runner may be busy with other dev servers: webpack-dev-server takes the free port the spec gives (PORT),
  // as CRA's does, instead of its default 8080.
  if (existsSync(join(tmp, "webpack.config.js"))) {
    const config = readFileSync(join(tmp, "webpack.config.js"), "utf8");
    const ported = config.replace("devServer: { hot: true,", "devServer: { port: Number(process.env.PORT) || \"auto\", hot: true,");
    if (ported === config) throw new Error("webpack.config.js no longer has `devServer: { hot: true,`: update this spec");
    write("webpack.config.js", ported);
  }
  if (c.secondRuntime) {
    write("src/second.tsx", SECOND);
    const config = readFileSync(join(tmp, "webpack.config.js"), "utf8");
    const two = config.replace(`entry: "./src/main.tsx",`, `entry: { main: "./src/main.tsx", second: "./src/second.tsx" },`);
    if (two === config) throw new Error("webpack.config.js no longer has `entry: \"./src/main.tsx\",`: update this spec");
    write("webpack.config.js", two);
  }
  writeFileSync(join(tmp, ".gitignore"), "node_modules\ndist\nbuild\n");
  git(tmp, "init", "-q", "-b", "main");
  git(tmp, "add", "-A");
  git(tmp, "commit", "-q", "-m", "baseline", "--no-gpg-sign");
  seedWorkspace(tmp);
  // CRA's dev server takes PORT (3000 may be taken on the runner) and would open a browser without BROWSER=none.
  const started = await startInspa(tmp, { BROWSER: "none", PORT: String(await freePort()) });
  return { tmp, child: started.child, url: new URL("/?view=editor", started.url).toString() };
}

/** The selection the app frame reports for a click on `selector`, once it carries a token. */
async function select(page: Page, app: FrameLocator, selector: string): Promise<{ src: string; token: string }> {
  let found: { src: string; token: string } | null = null;
  const started = Date.now();
  let reloaded = false;
  await expect
    .poll(
      async () => {
        // The first load of a bundle text waits at most a second for the proxy to parse its runtime (on a
        // runner busy with other suites it can take longer): that load is served as the dev server sent it,
        // with no token, and the next load is edited from what the parse found (./webpack-runtime.ts).
        if (!reloaded && Date.now() - started > 15_000) {
          reloaded = true;
          await reloadFrame(page);
          await app.locator(selector).first().waitFor({ timeout: 60_000 });
        }
        await page.evaluate(() => ((window as unknown as { __e2eSelects: unknown[] }).__e2eSelects = []));
        await app.locator(selector).first().click();
        await page.waitForTimeout(300);
        const last = await page.evaluate(() => (window as unknown as { __e2eSelects: { src?: string; tokens?: Record<string, string> }[] }).__e2eSelects.at(-1));
        const token = last?.src && last.tokens?.[last.src];
        found = token ? { src: last!.src!, token } : null;
        return found !== null;
      },
      { timeout: 90_000, message: `a selection of ${selector} with a token` }
    )
    .toBe(true);
  return found!;
}

const textStatus = (page: Page, token: string) => page.evaluate(async (t) => (await fetch(`/api/text?src=${encodeURIComponent(t)}`)).status, token);

test.describe.configure({ mode: "default" });

for (const c of CASES) {
  test.describe(c.name, () => {
    let tmp = "";
    let inspa: ChildProcess | undefined;
    let url = "";

    test.beforeAll(async () => {
      test.setTimeout(900_000);
      ({ tmp, child: inspa, url } = await setUp(c));
    });

    test.afterAll(async () => {
      if (inspa) await killTree(inspa);
      if (tmp) await removeDir(tmp);
      expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
    });

    test(`${c.name}: nothing the app sees changes; twelve shapes exact${c.secondRuntime ? "; a second runtime" : "; tokens across a hot update"}`, async ({ page }) => {
      test.setTimeout(300_000);
      await page.addInitScript(() => {
        if (window.top !== window) return;
        const w = window as unknown as { __e2eSelects: unknown[] };
        w.__e2eSelects = [];
        window.addEventListener("message", (event) => {
          if (event.data && event.data.type === "inspa:select") w.__e2eSelects.push(event.data);
        });
      });
      await page.goto(url);
      const app = page.frameLocator('iframe[title="Your app"]');
      const shapes = readFileSync(join(tmp, "src/Shapes.tsx"), "utf8");
      const expected: [string, string][] = [
        ["h1", at("src/App.tsx", readFileSync(join(tmp, "src/App.tsx"), "utf8"), "<h1>")],
        ["p.shape-memo", at("src/Shapes.tsx", shapes, '<p className="shape-memo"')],
        ["p.shape-forward", at("src/Shapes.tsx", shapes, "<p ref={ref}")],
        ["li.shape-item >> nth=0", at("src/Shapes.tsx", shapes, "<li key={n}")],
        ["li.shape-item >> nth=1", at("src/Shapes.tsx", shapes, "<li key={n}")],
        ["p.shape-cond", at("src/Shapes.tsx", shapes, '<p className="shape-cond"')],
        ["em.shape-fragment", at("src/Shapes.tsx", shapes, "<em")],
        ["span.shape-tile >> nth=0", at("src/shapes/Tile.tsx", TILE, "<span")],
        ["span.shape-tile >> nth=1", at("src/shapes/Tile.tsx", TILE, "<span")],
        ["div.shape-hoc-box", at("src/Shapes.tsx", shapes, '<div className="shape-hoc-box"')],
        ["span.shape-hoc-inner", at("src/Shapes.tsx", shapes, '<span className="shape-hoc-inner"')],
        ["aside.shape-lazy", at("src/shapes/LazyPanel.tsx", LAZY, "<aside")],
      ];

      await test.step("twelve shapes, each at the opening tag of the same element (the lazy chunk came after load)", async () => {
        for (const [selector, src] of expected) {
          await expectInApp(page, () => expect(app.locator(selector), selector).toHaveAttribute("data-inspa-src", src, { timeout: 60_000 }), 180_000);
        }
      });

      await test.step("webpack's runtime text in the app's own code is the app's, unchanged (and the real runtime was found: the stamps above)", async () => {
        const values = JSON.parse((await app.locator("pre.decoys").textContent()) ?? "null") as string[];
        expect(values[0]).toBe(ANCHOR);
        expect(values[1]).toBe(`\n${ANCHOR_LINES}\n`);
        expect(values[2]).toContain("__webpack_require__.i = \\[\\];");
      });

      await test.step("the app's own code saw nothing of Inspa while the page loaded", async () => {
        const early = await app.locator("html").evaluate(() => (window as unknown as { __e2eEarly?: object }).__e2eEarly);
        expect(early).toEqual({ length: 1, frozenThrows: true, inFunction: false, onPrototype: false });
      });

      if (c.secondRuntime) {
        await test.step("a second entry with a runtime of its own: exact or no location, and the first runtime's stamps stay exact", async () => {
          const second = app.locator("p.second-root");
          await expect(second).toBeVisible({ timeout: 30_000 });
          await page.waitForTimeout(2000);
          const src = await second.getAttribute("data-inspa-src");
          expect([null, at("src/second.tsx", SECOND, "<p")]).toContain(src);
          test.info().annotations.push({ type: "second runtime", description: src ? `stamped ${src}` : "no location" });
          for (const [selector, where] of expected) await expect(app.locator(selector), selector).toHaveAttribute("data-inspa-src", where);
        });
      }

      if (c.secondRuntime) return;
      await test.step("a hot update: the heading moves down a line, the old token is refused, the new one accepted", async () => {
        const file = join(tmp, "src/ProjectDetail.tsx");
        const text = readFileSync(file, "utf8");
        const needle = '<h2 className="detail-title"';
        const before = await select(page, app, "h2.detail-title");
        expect(before.src).toBe(at("src/ProjectDetail.tsx", text, needle));
        expect(await textStatus(page, before.token)).toBe(200);
        const lines = text.split("\n");
        lines.splice(lines.findIndex((l) => l.includes(needle)), 0, "      {/* a line above */}");
        const moved = lines.join("\n");
        writeFileSync(file, moved);
        const now = at("src/ProjectDetail.tsx", moved, needle);
        await expect(app.locator("h2.detail-title")).toHaveAttribute("data-inspa-src", now, { timeout: 120_000 });
        const after = await select(page, app, "h2.detail-title");
        expect(after.src).toBe(now);
        expect(await textStatus(page, before.token)).toBe(409);
        expect(await textStatus(page, after.token)).toBe(200);
        // Another file's elements are not touched by it.
        await expect(app.locator("p.shape-memo")).toHaveAttribute("data-inspa-src", at("src/Shapes.tsx", shapes, '<p className="shape-memo"'));
      });
    });
  });
}

// QA on PR #1653: a page that loads its webpack runtime with Subresource Integrity. An edited runtime would not
// match the hash and the browser would refuse it (a blank page). The reviewer's repro: the webpack fixture's dev
// index.html and main bundle, saved, the bundle's sha384 put on its <script>, served statically, `inspa --url
// <it> --proxy`. The proxy must serve the runtime exactly as sent (no location) and say so once in the terminal.
test.describe("a page with Subresource Integrity", () => {
  let tmp = "";
  let site: import("node:http").Server | undefined;
  let inspa: ChildProcess | undefined;
  let dev: ChildProcess | undefined;
  let log = "";

  test.afterEach(async () => {
    if (dev) await killTree(dev);
    if (inspa) await killTree(inspa);
    dev = undefined;
    await new Promise<void>((resolve) => (site ? site.close(() => resolve()) : resolve()));
    if (tmp) await removeDir(tmp);
    inspa = undefined;
    site = undefined;
    tmp = "";
    log = "";
  });

  test("the runtime is served as the dev server sent it: the page works, the terminal says why", async ({ page }) => {
    test.setTimeout(300_000);
    const fixture = join(product, "scripts", "compat", "test", "fixtures", "webpack-babel-react18");
    const release = (await acquireLock()) as () => Promise<void> | void;
    let modules: string;
    try {
      modules = join((prepareLockfileFixture(fixture, "webpack-babel-react18") as { workDir: string }).workDir, "node_modules");
    } finally {
      await release();
    }
    tmp = mkdtempSync(join(product, "examples", ".e2e-runtime-source-webpack-sri-"));
    cpSync(fixture, tmp, { recursive: true, filter: (src) => !["node_modules", "dist", "compat.json"].includes(basename(src)) });
    symlinkSync(modules, join(tmp, "node_modules"), "dir");

    // The dev server's page and bundle, saved.
    const devPort = await freePort();
    dev = spawn(process.execPath, [join(tmp, "node_modules", "webpack-cli", "bin", "cli.js"), "serve", "--mode", "development", "--host", "127.0.0.1", "--port", String(devPort)], {
      cwd: tmp,
      env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    let devLog = "";
    dev!.stdout!.on("data", (b: Buffer) => (devLog += b.toString()));
    dev!.stderr!.on("data", (b: Buffer) => (devLog += b.toString()));
    // eslint-disable-next-line no-control-regex
    await expect.poll(() => /compiled\s+successfully/.test(devLog.replace(/\u001b\[[0-9;]*m/g, "")), { timeout: 120_000, message: "webpack-dev-server compiled" }).toBe(true);
    const html = await (await fetch(`http://127.0.0.1:${devPort}/`)).text();
    const script = /<script defer="defer" src="([^"]+)"|<script defer src="([^"]+)"/.exec(html);
    const scriptPath = script?.[1] ?? script?.[2];
    expect(scriptPath, "the page's bundle").toBeTruthy();
    const bundle = Buffer.from(await (await fetch(`http://127.0.0.1:${devPort}/${scriptPath!.replace(/^\//, "")}`)).arrayBuffer());
    await killTree(dev!);
    dev = undefined;
    const hash = createHash("sha384").update(bundle).digest("base64");
    const sriHtml = html.replace(`src="${scriptPath}"`, `src="${scriptPath}" integrity="sha384-${hash}" crossorigin="anonymous"`);
    expect(sriHtml).toContain("integrity=");

    site = createHttpServer((req, res) => {
      if ((req.url ?? "/").split("?")[0] === "/") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(sriHtml);
      } else if ((req.url ?? "").includes(scriptPath!.replace(/^\//, ""))) {
        res.writeHead(200, { "content-type": "application/javascript; charset=utf-8" });
        res.end(bundle);
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>((resolve) => site!.listen(0, "127.0.0.1", resolve));
    const siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;

    writeFileSync(join(tmp, ".gitignore"), "node_modules\ndist\n");
    git(tmp, "init", "-q", "-b", "main");
    git(tmp, "add", "-A");
    git(tmp, "commit", "-q", "-m", "baseline", "--no-gpg-sign");
    seedWorkspace(tmp);
    inspa = spawn(process.execPath, [cliBin, "--no-open", "--port", "0", "--url", siteUrl, "--proxy"], {
      cwd: tmp,
      env: { ...process.env, INSPA_AGENT: "fake", NO_COLOR: "1", FORCE_COLOR: "0", INSPA_SKIP_BROWSER_CHECK: "1" },
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    inspa.stdout!.on("data", (b: Buffer) => (log += b.toString()));
    inspa.stderr!.on("data", (b: Buffer) => (log += b.toString()));
    await expect.poll(() => /Inspa is running at (http:\/\/\S+)/.exec(log)?.[1] ?? "", { timeout: 90_000, message: log }).not.toBe("");
    const url = /Inspa is running at (http:\/\/\S+)/.exec(log)![1]!;

    const blocked: string[] = [];
    page.on("console", (m) => {
      if (/integrity|blocked/i.test(m.text())) blocked.push(m.text());
    });
    await page.goto(new URL("/?view=editor", url).toString());
    const app = page.frameLocator('iframe[title="Your app"]');
    // The app ran: its bundle was not refused.
    await expect(app.locator("h1")).toHaveText("Studio projects", { timeout: 60_000 });
    expect(blocked).toEqual([]);
    await expect.poll(() => /Subresource Integrity/.test(log), { timeout: 10_000, message: log }).toBe(true);
    expect(log.split("Subresource Integrity").length - 1).toBe(1);
    // The runtime the page got through the proxy is the dev server's, byte for byte (no token: no edit, as on main).
    const frame = page.frames().find((f) => f !== page.mainFrame() && f.url().startsWith("http"))!;
    // Asked as a script is (the browser's request for it): exactly the dev server's bytes.
    const proxied = await fetch(new URL(`/${scriptPath!.replace(/^\//, "")}`, frame.url()), { headers: { "sec-fetch-dest": "script" } });
    expect(Buffer.from(await proxied.arrayBuffer()).equals(bundle)).toBe(true);
  });
});
