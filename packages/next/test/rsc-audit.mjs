#!/usr/bin/env node
// Server Components audit (#1432): does `withInspa()` stamp EVERY host element a Next App Router app
// renders, with the right place, and does it leave the app alone otherwise?
//
//   cd product && npm run build
//   node packages/next/test/rsc-audit.mjs [--turbopack] [--providers] [--routes /,/classes] [--json <file>]
//
// `--providers` measures the app the usual App Router way: the root layout's children wrapped in a
// pass-through Client Component, `<Providers>{children}</Providers>` (#1729).
//
// The compat harness (scripts/compat/run.mjs) clicks the 20 elements of the fixture's compat.json
// through Inspa. This script looks at the whole page instead, without Inspa running: it starts the
// fixture's own `next dev` twice in the harness's working copy, first as the app's owner wrote it and
// then with the plugin files and `@inspa/next` applied, and opens each route in a headless browser
// twice: with JavaScript off, which shows the HTML exactly as the server rendered it (what the loader
// stamped, before the overlay or React touch the page), and with JavaScript on (hydration, the client
// island, and whether the page is still the page).
//
// For each element of the server-rendered page with the plugin it says one of:
//   exact       `data-inspa-src` names a place where the file has the opening tag of that element
//   wrong       it carries a `data-inspa-src` that is not such a place
//   usage only  no `data-inspa-src`, but a `data-inspa-usage` a component passed down (the element
//               is written inside a package, e.g. the <a> of next/link)
//   unstamped   neither: an element React, Next or the browser wrote, or one of the two kinds of the app's
//               own elements that no JSX wrote (`createElement()` and HTML from a string; the fixture's
//               /classes page has one of each, and of everything else the Next.js docs page lists)
// split by who rendered it: a Server Component, a Client Component, or a Server Component shown inside
// a Client Component (`children`). It fails (exit 1) on any `wrong`, on an unstamped element it cannot
// explain, on an absolute path in a stamp, on a hydration or page error, and when the page with the
// plugin differs from the page without it in anything but the stamps.
//
// It takes the harness's machine-wide lock, so it never runs next to a compat run.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveMode } from "../../../scripts/compat/lib/manifest.mjs";
import { HYDRATION_RE, loadPlaywright, stopInspa } from "../../../scripts/compat/lib/measure.mjs";
import { acquireLock, applyMode, cleanEnv, prepareLockfileFixture, unlinkMode } from "../../../scripts/compat/lib/prepare.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const FIXTURE = join(HERE, "fixtures", "compat", "app-rsc");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Elements no JSX of the app wrote, by tag, with the reason they carry no stamp. Anything else that
 * is unstamped is a finding.
 */
export const NOT_FROM_APP_JSX = {
  head: "Next writes <head> itself",
  meta: "written by Next (the viewport, the charset) or from the app's `metadata` export, which is an object, not JSX",
  title: "from the app's `metadata` export, which is an object, not JSX",
  link: "written by Next (stylesheets, preloads)",
  style: "written by Next or a CSS runtime",
  script: "written by Next (its runtime and the RSC payload) or by <InspaScript />",
  noscript: "written by Next",
  template: "a marker React puts in the HTML while it streams a Suspense boundary",
  "next-route-announcer": "Next's accessibility announcer",
  "nextjs-portal": "Next's dev overlay",
};

/**
 * The app's own elements that no JSX element wrote, so nothing can stamp them (the Next.js docs page). The fixture's
 * /classes page marks its two: `class="created"` is made with `createElement()`, and `.html-host` holds HTML from a string.
 */
export function notWrittenAsJsx(el) {
  if (el.fromHtml) return "HTML from a string (dangerouslySetInnerHTML): there is no JSX element to point at";
  if (/(^| )class="created"/.test(el.attrs)) return "made with createElement(), not written as JSX";
  return null;
}

/** Why an unstamped element that no tag name explains is still not the app's JSX; null when it has no such reason. */
export function writtenByTheFramework(el) {
  if (el.tag === "div" && /(^| )hidden=""/.test(el.attrs) && el.parentTag === "body" && (/(^| )id="S:[0-9a-f]+"/.test(el.attrs) || el.attrs === 'hidden=""'))
    return "a hidden holder React and Next put under <body> for what they stream in (a Suspense boundary's content, the metadata)";
  if (el.tag === "input" && /(^| )type="hidden"/.test(el.attrs) && /(^| )name="\$ACTION_/.test(el.attrs)) return "the hidden field React adds to a <form> whose action is a Server Action";
  return null;
}

export function parseArgs(argv) {
  const opts = { turbopack: false, providers: false, routes: ["/", "/orders/1043", "/classes"], json: null, timeoutMs: 180_000 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--turbopack") opts.turbopack = true;
    else if (arg === "--providers") opts.providers = true;
    else if (arg === "--routes") opts.routes = String(argv[++i] ?? "").split(",").filter(Boolean);
    else if (arg === "--json") opts.json = argv[++i];
    else throw new Error(`unknown option ${arg} (usage: rsc-audit.mjs [--turbopack] [--providers] [--routes /,/classes] [--json <file>])`);
  }
  if (opts.routes.length === 0 || opts.routes.some((r) => !r.startsWith("/"))) throw new Error('--routes takes paths that start with "/", separated by commas');
  return opts;
}

/** The pass-through Client Component most App Router apps put around the root layout's children (#1729). */
export const PROVIDERS = `"use client";

import type { ReactNode } from "react";

// A pass-through Client Component around every page, as most App Router apps have one (#1729):
// the pages' Server Component elements reach the client as its \`children\`.
export function Providers({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
`;

/**
 * The fixture's working copy with \`<Providers>{children}</Providers>\` in both root layouts (the app's and the
 * plugin mode's). Throws when a layout is not the shape this expects, so the variant never silently measures the plain app.
 */
export function wrapInProviders(workDir) {
  writeFileSync(join(workDir, "components", "Providers.tsx"), PROVIDERS);
  for (const [file, from, to] of [
    ["app/layout.tsx", "<body>{children}</body>", "<body>\n        <Providers>{children}</Providers>\n      </body>"],
    ["plugin/layout.tsx", "        {children}\n", "        <Providers>{children}</Providers>\n"],
  ]) {
    const text = readFileSync(join(workDir, file), "utf8");
    if (!text.includes(from)) throw new Error(`--providers: ${file} has no ${JSON.stringify(from)}`);
    const importAt = text.indexOf('import "./styles.css";');
    if (importAt < 0) throw new Error(`--providers: ${file} has no styles import to put the Providers import after`);
    writeFileSync(join(workDir, file), text.slice(0, importAt) + 'import { Providers } from "../components/Providers";\n' + text.slice(importAt).replace(from, to));
  }
}

/** True when the module's first statement is the directive `"use client"`. */
export function isClientModule(source) {
  const code = source.replace(/^\uFEFF/, "").replace(/^(?:\s+|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*/, "");
  return /^(?:"use client"|'use client')/.test(code);
}

/**
 * Is `file:line:column` (1-based) the opening `<` of a `<tag` in `source`? `tag` is the DOM element's
 * tag for a host element; for a usage stamp pass null and any component tag (`<Link`, `<UI.Button`) counts.
 */
export function pointsAtTag(source, line, column, tag) {
  const text = source.split("\n")[line - 1];
  if (text === undefined) return false;
  const rest = text.slice(column - 1);
  if (!rest.startsWith("<")) return false;
  const name = /^<([A-Za-z_$][\w$.:-]*)/.exec(rest)?.[1];
  if (!name) return false;
  return tag === null ? /^[A-Z_$]/.test(name) || name.includes(".") : name === tag;
}

/** Split a stamp `file:line:column`. Null when it is not one. */
export function parseStamp(stamp) {
  const m = /^(.+):([1-9]\d*):([1-9]\d*)$/.exec(stamp ?? "");
  return m ? { file: m[1], line: Number(m[2]), column: Number(m[3]) } : null;
}

/**
 * Judge every element of a page snapshot (`elements` from `snapshotPage`) against the files in `root`.
 * Returns the rows with `verdict`, `kind` and `why`, plus the counts by kind.
 */
export function judge(elements, root, read = (file) => (existsSync(join(root, file)) ? readFileSync(join(root, file), "utf8") : null)) {
  const sources = new Map();
  const source = (file) => {
    if (!sources.has(file)) sources.set(file, read(file));
    return sources.get(file);
  };
  const kindOfFile = (file) => (isClientModule(source(file) ?? "") ? "client" : "server");
  const rows = elements.map((el) => {
    const row = { ...el, verdict: "unstamped", kind: "none", why: null };
    const src = parseStamp(el.src);
    const usage = parseStamp(el.usage);
    const absolute = [el.src, el.usage].some((s) => typeof s === "string" && (s.startsWith("/") || /^[A-Za-z]:[\\/]/.test(s) || s.includes("\\") || s.split("/").includes("..")));
    if (el.src !== null) {
      const text = src ? source(src.file) : null;
      if (absolute) Object.assign(row, { verdict: "wrong", why: "the stamp is not a path inside the project" });
      else if (!src || text === null) Object.assign(row, { verdict: "wrong", why: `no such file in the app: ${el.src}` });
      else if (!pointsAtTag(text, src.line, src.column, el.tag)) Object.assign(row, { verdict: "wrong", why: `${el.src} is not the opening tag of a <${el.tag}>` });
      else row.verdict = "exact";
      if (src && text !== null) {
        row.kind = kindOfFile(src.file);
        // A Server Component's element below a Client Component's element reached the page as that component's `children`.
        if (row.kind === "server" && el.ancestors.some((a) => parseStamp(a) && source(parseStamp(a).file) !== null && kindOfFile(parseStamp(a).file) === "client")) row.kind = "boundary";
      }
    } else if (el.usage !== null) {
      const text = usage ? source(usage.file) : null;
      if (absolute || !usage || text === null || !pointsAtTag(text, usage.line, usage.column, null)) Object.assign(row, { verdict: "wrong", why: `its data-inspa-usage (${el.usage}) is not a component's opening tag in the app` });
      else Object.assign(row, { verdict: "usage only", kind: kindOfFile(usage.file), why: "written inside a package; the component that renders it passed the usage stamp down" });
    } else {
      row.cannot = notWrittenAsJsx(el);
      row.why = row.cannot ?? NOT_FROM_APP_JSX[el.tag] ?? writtenByTheFramework(el);
    }
    // With JavaScript on, the overlay gives an element that only has a usage stamp that place as its source (#1612).
    if (row.verdict === "wrong" && el.src !== null && el.src === el.usage && usage && source(usage.file) !== null && pointsAtTag(source(usage.file), usage.line, usage.column, null))
      Object.assign(row, { verdict: "usage only", why: "written inside a package; the overlay selects it at the place it is used" });
    return row;
  });
  const counts = {};
  for (const row of rows) {
    if (row.kind === "none") continue;
    counts[row.kind] ??= { total: 0, exact: 0, wrong: 0, usageOnly: 0 };
    counts[row.kind].total++;
    if (row.verdict === "exact") counts[row.kind].exact++;
    else if (row.verdict === "wrong") counts[row.kind].wrong++;
    else if (row.verdict === "usage only") counts[row.kind].usageOnly++;
  }
  return { rows, counts, wrong: rows.filter((r) => r.verdict === "wrong"), unexplained: rows.filter((r) => r.verdict === "unstamped" && !r.why) };
}

/** What the plugin must not change: the page's elements, attributes and text, without the stamps and without what is not the app's. */
export function shape(elements) {
  return elements
    .filter((el) => !["script", "style", "link", "meta", "template", "next-route-announcer", "nextjs-portal"].includes(el.tag) && !el.inspa)
    .map((el) => `${"  ".repeat(el.depth)}<${el.tag}${el.attrs ? ` ${el.attrs.replace(/\$ACTION_ID_[0-9a-f]+/g, "$ACTION_ID_*")}` : ""}>${el.text ? ` ${el.text}` : ""}`);
}

function freePort() {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

export async function startNext(workDir, { turbopack, timeoutMs }) {
  const port = await freePort();
  let log = "";
  const args = ["dev", "-p", String(port), ...(turbopack ? ["--turbopack"] : [])];
  const child = spawn(join(workDir, "node_modules", ".bin", process.platform === "win32" ? "next.cmd" : "next"), args, {
    cwd: workDir,
    env: cleanEnv({ NO_COLOR: "1", FORCE_COLOR: "0", NEXT_TELEMETRY_DISABLED: "1" }),
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
    windowsHide: true,
    shell: process.platform === "win32",
  });
  child.stdout.on("data", (buf) => (log += buf));
  child.stderr.on("data", (buf) => (log += buf));
  const base = `http://127.0.0.1:${port}`;
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline; await sleep(300)) {
    if (child.exitCode !== null) throw Object.assign(new Error(`next dev exited (code ${child.exitCode}):\n${log.slice(-2000)}`), { child });
    const up = await fetch(base, { signal: AbortSignal.timeout(60_000) }).then(
      (r) => r.status < 500,
      () => false,
    );
    if (up) return { child, base, log: () => log };
  }
  throw Object.assign(new Error(`next dev did not answer in ${Math.round(timeoutMs / 1000)}s:\n${log.slice(-2000)}`), { child });
}

/** Every element of the page, in document order, with what the audit needs. Runs in the browser. */
function readPage() {
  const SRC = "data-inspa-src";
  const USAGE = "data-inspa-usage";
  const out = [];
  const walk = (el, depth, ancestors, inspa) => {
    const tag = el.tagName.toLowerCase();
    const own = inspa || el.hasAttribute("data-inspa-overlay") || tag.startsWith("inspa-") || (tag === "script" && /inspa/i.test(el.getAttribute("src") ?? el.id ?? ""));
    const src = el.getAttribute(SRC);
    const attrs = [...el.attributes]
      .filter((a) => !a.name.startsWith("data-inspa-"))
      .map((a) => `${a.name}="${a.value}"`)
      .sort()
      .join(" ");
    const text = [...el.childNodes]
      .filter((n) => n.nodeType === Node.TEXT_NODE)
      .map((n) => n.textContent.trim())
      .filter(Boolean)
      .join(" ")
      .slice(0, 60);
    out.push({ tag, depth, fromHtml: !!el.parentElement?.closest(".html-host"), parentTag: el.parentElement ? el.parentElement.tagName.toLowerCase() : null, src, usage: el.getAttribute(USAGE), component: el.getAttribute("data-inspa-component"), attrs, text, ancestors: [...ancestors], inspa: own });
    const below = src ? [...ancestors, src] : ancestors;
    for (const child of el.children) walk(child, depth + 1, below, own);
  };
  walk(document.documentElement, 0, [], false);
  return out;
}

/** The HTML of `route` as the server rendered it: JavaScript is off, so neither React nor the overlay has touched it. */
export async function snapshotServerHtml(browser, base, route) {
  const context = await browser.newContext({ javaScriptEnabled: false });
  try {
    const page = await context.newPage();
    await page.goto(new URL(route, base).toString(), { waitUntil: "load", timeout: 120_000 });
    return await page.evaluate(readPage);
  } finally {
    await context.close();
  }
}

/** Open `route`, wait until the page has streamed and hydrated, and return its elements plus what went wrong in it. */
export async function snapshotPage(browser, base, route) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const problems = [];
  page.on("console", (msg) => {
    if (msg.type() === "error" || (msg.type() === "warning" && HYDRATION_RE.test(msg.text()))) problems.push(`console ${msg.type()}: ${msg.text().slice(0, 300)}`);
  });
  page.on("pageerror", (err) => problems.push(`page error: ${String(err?.message ?? err).slice(0, 300)}`));
  try {
    await page.goto(new URL(route, base).toString(), { waitUntil: "load", timeout: 120_000 });
    // Streamed in and attached: nothing of a Suspense boundary is pending, and React has a fiber on <main>.
    await page.waitForFunction(
      () => {
        const main = document.querySelector("main");
        return !!main && !document.querySelector(".pending") && Object.keys(main).some((k) => k.startsWith("__reactFiber$"));
      },
      undefined,
      { timeout: 120_000 },
    );
    await page.waitForTimeout(500);
    const elements = await page.evaluate(readPage);
    const dialog = (await page.locator("nextjs-portal [data-nextjs-dialog], nextjs-portal [role=dialog]").count()) > 0;
    if (dialog) problems.push("Next's error dialog is showing");
    // The client island still works: pressing a filter changes what it says.
    let island = null;
    if (await page.locator("button.filter").count()) {
      await page.locator('button.filter:text-is("packed")').click();
      island = (await page.locator("output.filters-picked").textContent()) === "Showing packed";
      if (!island) problems.push("the client island did not react to a click");
    }
    return { route, elements, problems, island };
  } finally {
    await page.close();
  }
}

export async function main(argv, { log = (line) => console.log(`[rsc-audit] ${line}`) } = {}) {
  const opts = parseArgs(argv);
  const manifest = JSON.parse(readFileSync(join(FIXTURE, "compat.json"), "utf8"));
  const modeSpec = resolveMode(manifest, "plugin");
  const { chromium } = loadPlaywright();
  const cleanup = [];
  const runCleanup = async () => {
    while (cleanup.length) await Promise.resolve(cleanup.pop()()).catch(() => {});
  };
  const onSignal = () => void runCleanup().then(() => process.exit(130));
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  const pages = [];
  let failed = false;
  try {
    cleanup.push(await acquireLock({ log }));
    const { workDir } = prepareLockfileFixture(FIXTURE, manifest.name, { log });
    if (opts.providers) {
      wrapInProviders(workDir);
      log("with <Providers>{children}</Providers> in the root layout");
    }
    const browser = await chromium.launch();
    cleanup.push(() => browser.close());
    const run = async (label) => {
      rmSync(join(workDir, ".next"), { recursive: true, force: true });
      let started;
      try {
        started = await startNext(workDir, opts);
      } catch (err) {
        await stopInspa(err.child);
        throw err;
      }
      const stop = () => stopInspa(started.child);
      cleanup.push(stop);
      const out = [];
      for (const route of opts.routes) {
        const live = await snapshotPage(browser, started.base, route);
        out.push({ ...live, server: await snapshotServerHtml(browser, started.base, route) });
      }
      await stop();
      log(`${label}: read ${out.map((p) => `${p.route} (${p.elements.length} elements)`).join(", ")}`);
      return out;
    };
    const bundler = `${opts.turbopack ? "Turbopack" : "webpack"}${opts.providers ? ", <Providers>" : ""}`;
    const plain = await run(`as written, ${bundler}`);
    applyMode(workDir, modeSpec);
    cleanup.push(() => unlinkMode(workDir, modeSpec));
    const withPlugin = await run(`with the plugin, ${bundler}`);

    for (const [i, page] of withPlugin.entries()) {
      // The stamps are judged on the server's HTML; the page with JavaScript on is judged too, for what hydration or the overlay did to them.
      const judged = judge(page.server, workDir);
      const live = judge(page.elements.filter((el) => !el.inspa), workDir);
      const before = shape(plain[i].elements);
      const after = shape(page.elements);
      const differs = before.join("\n") !== after.join("\n");
      const firstDiff = differs ? after.findIndex((line, n) => line !== before[n]) : -1;
      const extraProblems = page.problems.filter((p) => !plain[i].problems.includes(p));
      pages.push({ route: page.route, bundler, counts: judged.counts, liveCounts: live.counts, wrong: [...judged.wrong, ...live.wrong.map((r) => ({ ...r, why: `after hydration: ${r.why}` }))], unexplained: [...judged.unexplained, ...live.unexplained], usageOnly: judged.rows.filter((r) => r.verdict === "usage only"), notFromJsx: judged.rows.filter((r) => r.verdict === "unstamped" && r.why && !r.cannot), cannot: judged.rows.filter((r) => r.verdict === "unstamped" && r.cannot), differs, firstDiff: differs ? { withPlugin: after[firstDiff] ?? null, asWritten: before[firstDiff] ?? null } : null, problems: extraProblems, island: page.island });
      if (judged.wrong.length || judged.unexplained.length || live.wrong.length || live.unexplained.length || differs || extraProblems.length) failed = true;
    }
  } finally {
    await runCleanup();
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }

  const lines = [];
  for (const page of pages) {
    lines.push(`\n${page.route} (${page.bundler})`);
    lines.push("| rendered by | host elements in the server's HTML | exact | usage only | wrong |", "| --- | ---: | ---: | ---: | ---: |");
    const label = { server: "a Server Component", client: "a Client Component", boundary: "a Server Component inside a Client Component (`children`)" };
    for (const kind of ["server", "boundary", "client"]) {
      const c = page.counts[kind] ?? { total: 0, exact: 0, usageOnly: 0, wrong: 0 };
      lines.push(`| ${label[kind]} | ${c.total} | ${c.exact} | ${c.usageOnly} | ${c.wrong} |`);
    }
    const liveTotals = Object.values(page.liveCounts).reduce((sum, c) => ({ total: sum.total + c.total, exact: sum.exact + c.exact, usageOnly: sum.usageOnly + c.usageOnly }), { total: 0, exact: 0, usageOnly: 0 });
    lines.push(`- after hydration: ${liveTotals.exact} of ${liveTotals.total} exact, ${liveTotals.usageOnly} selected at their usage`);
    for (const row of page.usageOnly) lines.push(`- usage only: <${row.tag}> ${row.text ? `"${row.text}" ` : ""}(${row.usage})`);
    const byTag = new Map();
    for (const row of page.notFromJsx) byTag.set(row.tag, (byTag.get(row.tag) ?? 0) + 1);
    if (byTag.size) lines.push(`- not written in the app's JSX: ${[...byTag].map(([tag, n]) => `${n} <${tag}>`).join(", ")}`);
    for (const row of page.cannot) lines.push(`- cannot be stamped: <${row.tag}> ${row.text ? `"${row.text}" ` : ""}(${row.cannot})`);
    for (const row of page.wrong) lines.push(`- WRONG: <${row.tag}> ${row.text ? `"${row.text}" ` : ""}: ${row.why}`);
    for (const row of page.unexplained) lines.push(`- UNSTAMPED: <${row.tag}${row.attrs ? ` ${row.attrs}` : ""}> ${row.text ? `"${row.text}"` : ""}`);
    if (page.differs) lines.push(`- THE PAGE DIFFERS with the plugin: "${page.firstDiff.withPlugin}" where the app as written has "${page.firstDiff.asWritten}"`);
    else lines.push("- the page with the plugin is the page without it, stamps aside");
    for (const problem of page.problems) lines.push(`- ONLY WITH THE PLUGIN: ${problem}`);
    if (page.island !== null) lines.push(`- client island reacts to a click: ${page.island ? "yes" : "NO"}`);
  }
  process.stdout.write(`${lines.join("\n")}\n`);
  if (opts.json) writeFileSync(resolve(opts.json), `${JSON.stringify(pages, null, 2)}\n`);
  log(failed ? "FAILED" : "ok");
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(err?.message ?? err);
      process.exit(2);
    },
  );
}
