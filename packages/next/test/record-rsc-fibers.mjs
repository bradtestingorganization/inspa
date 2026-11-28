#!/usr/bin/env node
// Record the fiber shape of the app-rsc fixture's /classes page as React builds it in the browser (#1729), with
// `<Providers>{children}</Providers>` in the root layout and the plugin installed, for the unit test that replays it
// without Next (packages/vite-plugin/src/overlay/runtime-source/next-rsc-providers.test.ts).
//
//   cd product && npm run build
//   node packages/next/test/record-rsc-fibers.mjs packages/vite-plugin/src/overlay/runtime-source/test/fixtures/next15-rsc-providers.json
//
// It opens the page with JavaScript on, waits for hydration, reads the fibers React left on the DOM nodes of the
// elements below (their props are React's: the overlay only ever writes DOM attributes), and writes every fiber on the way from each of them to the root: its kind (ReactWorkTag), its type (a tag name, or a
// component's name), the props the plugin stamps (`data-inspa-*`) plus `className`, and its owner (`_debugOwner`):
// another recorded fiber, a Server Component by name, or none.
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { resolveMode } from "../../../scripts/compat/lib/manifest.mjs";
import { loadPlaywright, stopInspa } from "../../../scripts/compat/lib/measure.mjs";
import { acquireLock, applyMode, prepareLockfileFixture, unlinkMode } from "../../../scripts/compat/lib/prepare.mjs";
import { FIXTURE, startNext, wrapInProviders } from "./rsc-audit.mjs";

/** The elements recorded, by selector, on /classes. */
export const TARGETS = ["h2.dynamic-tag", "div.member-tag", "p.created", "section:has(> dl.keyed)", "p.forwarded", "img", "a.nav-link", "a.list-as-link", "h1"];

/** Runs in the page: the fibers of `selectors` and of everything above them. */
function readFibers(selectors) {
  const keyOf = (el) => Object.keys(el).find((k) => k.startsWith("__reactFiber$"));
  const ids = new Map();
  const fibers = [];
  const nameOf = (type) => {
    if (typeof type === "string") return type;
    if (typeof type === "function") return type.displayName || type.name || "";
    if (type && typeof type === "object") return type.displayName || nameOf(type.render ?? type.type) || "";
    return null;
  };
  const idOf = (fiber) => ids.get(fiber) ?? (fiber.alternate ? ids.get(fiber.alternate) : undefined);
  const add = (fiber) => {
    const known = idOf(fiber);
    if (known !== undefined) return known;
    const id = fibers.length;
    ids.set(fiber, id);
    const props = {};
    const memo = fiber.memoizedProps;
    if (memo && typeof memo === "object") for (const [k, v] of Object.entries(memo)) if ((k.startsWith("data-inspa-") || k === "className") && typeof v === "string") props[k] = v;
    const entry = { id, tag: fiber.tag, type: nameOf(fiber.type), props, return: null, owner: null };
    fibers.push(entry);
    if (fiber.return) entry.return = add(fiber.return);
    return id;
  };
  const targets = {};
  for (const selector of selectors) {
    const el = document.querySelector(selector);
    const key = el && keyOf(el);
    if (key) targets[selector] = add(el[key]);
  }
  // Owners: a recorded fiber (either copy), a Server Component by name, or none. Every owner is above its element.
  const all = [...ids.keys()];
  for (const fiber of all) {
    const owner = fiber._debugOwner;
    const entry = fibers[ids.get(fiber)];
    if (!owner || typeof owner !== "object") entry.owner = null;
    else if (typeof owner.tag === "number") entry.owner = idOf(owner) ?? "unrecorded";
    else entry.owner = { server: typeof owner.name === "string" ? owner.name : "" };
  }
  return { targets, fibers };
}

async function main(out) {
  if (!out) throw new Error("usage: record-rsc-fibers.mjs <out.json>");
  const log = (line) => console.log(`[record-rsc-fibers] ${line}`);
  const manifest = JSON.parse(readFileSync(join(FIXTURE, "compat.json"), "utf8"));
  const modeSpec = resolveMode(manifest, "plugin");
  const release = await acquireLock({ log });
  const { workDir } = prepareLockfileFixture(FIXTURE, manifest.name, { log });
  let started;
  let browser;
  try {
    wrapInProviders(workDir);
    applyMode(workDir, modeSpec);
    started = await startNext(workDir, { turbopack: false, timeoutMs: 180_000 });
    const { chromium } = loadPlaywright();
    browser = await chromium.launch();
    const page = await browser.newPage();
    await page.goto(new URL("/classes", started.base).toString(), { waitUntil: "load", timeout: 120_000 });
    await page.waitForFunction(() => Object.keys(document.querySelector("main") ?? {}).some((k) => k.startsWith("__reactFiber$")), undefined, { timeout: 120_000 });
    await page.waitForTimeout(500);
    const recorded = await page.evaluate(readFibers, TARGETS);
    const missing = TARGETS.filter((s) => !(s in recorded.targets));
    if (missing.length) throw new Error(`no fiber for ${missing.join(", ")}`);
    const react = JSON.parse(readFileSync(join(workDir, "node_modules", "react", "package.json"), "utf8")).version;
    const next = JSON.parse(readFileSync(join(workDir, "node_modules", "next", "package.json"), "utf8")).version;
    const file = {
      $comment:
        "Recorded by packages/next/test/record-rsc-fibers.mjs (#1729): the app-rsc fixture's /classes page, Next dev (webpack), with <Providers>{children}</Providers> in the root layout and the plugin installed. Each fiber: tag (ReactWorkTag), type (tag name or component name), the plugin's props, return (the fiber above), owner (_debugOwner: a fiber id, a Server Component by name, or null).",
      next,
      react,
      ...recorded,
    };
    writeFileSync(resolve(out), `${JSON.stringify(file, null, 1)}\n`);
    log(`wrote ${recorded.fibers.length} fibers for ${Object.keys(recorded.targets).length} elements to ${out}`);
  } finally {
    await browser?.close().catch(() => {});
    if (started) await stopInspa(started.child);
    unlinkMode(workDir, modeSpec);
    await release();
  }
}

main(process.argv[2]).then(
  () => process.exit(0),
  (err) => {
    console.error(err?.message ?? err);
    process.exit(1);
  },
);
