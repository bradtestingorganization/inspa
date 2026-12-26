#!/usr/bin/env node
// Look at Inspa on a real app: start the built `inspa` on a throwaway copy, walk through it in a real browser and
// save a picture of each step. Build first (`npm run build`). The agent is the fake one and the copy has no remote.
//
//   node scripts/look.mjs [ledgerly | <app in compat/real-world.json>] [--out <dir>] [--headed]
//
// Pictures and report.json go to --out (default test-results/look/<app>). A step that fails is reported and the walk
// goes on; the exit code is 1 when any step failed or the page logged an error.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { git, makeDemoCopy, removeDir } from "../e2e/inspa-process.ts";
import { PRODUCT } from "./compat/lib/matrix.mjs";
import { dblclickClear, editedDir, loadPlaywright, placeInFrame, startInspa, stopInspa } from "./compat/lib/measure.mjs";
import { checkoutApp, loadRealWorld, selectApps } from "./compat/lib/real-world.mjs";

const args = process.argv.slice(2);
const outAt = args.indexOf("--out");
const name = args.find((a, i) => !a.startsWith("--") && i !== outAt + (outAt < 0 ? 0 : 1)) ?? "ledgerly";
const out = resolve(outAt < 0 ? join(PRODUCT, "test-results", "look", name) : args[outAt + 1]);
mkdirSync(out, { recursive: true });

const LEDGERLY = { route: "/invoices", selector: "h1", text: "All invoices", file: null };

/** A copy of the app that can be thrown away: its own git repo on `main`, no remote, dependencies installed. */
function makeCopy() {
  if (name === "ledgerly") {
    const dir = makeDemoCopy("look-");
    // npm refuses to run in a workspace that holds two packages of the same name.
    const pkg = join(dir, "package.json");
    writeFileSync(pkg, readFileSync(pkg, "utf8").replace('"name": "ledgerly"', `"name": "${basename(dir).toLowerCase()}"`));
    git(dir, "commit", "-qam", "own name", "--no-gpg-sign");
    return { root: dir, dir, walk: LEDGERLY };
  }
  const [app] = selectApps(loadRealWorld(), [name]);
  const { repoDir } = checkoutApp(app, { log: console.log });
  const root = mkdtempSync(join(tmpdir(), "inspa-look-"));
  const skip = new Set(["node_modules", ".git", ".compat-install.json"]);
  cpSync(repoDir, root, { recursive: true, filter: (src) => src === repoDir || !skip.has(basename(src)) });
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "baseline", "--no-gpg-sign");
  const dir = app.dir ? join(root, app.dir) : root;
  for (const [cmd, ...rest] of [app.install, ...(app.setup ?? [])]) {
    // npx, npm and yarn are .cmd files on Windows, which only a shell starts; the words come from real-world.json.
    const r = spawnSync(cmd, rest, { cwd: dir, encoding: "utf8", shell: process.platform === "win32", env: { ...process.env, CI: "1" } });
    if (r.status !== 0) throw new Error(`${cmd} ${rest.join(" ")} exited ${r.status}\n${`${r.stdout}${r.stderr}`.slice(-2000)}`);
  }
  const el = app.canvas.elements.find((e) => e.id === app.canvas.edit.element);
  return { root, dir, walk: { route: app.canvas.route ?? "/", selector: el.selector, text: app.canvas.edit.text, file: app.canvas.edit.file } };
}

const t0 = Date.now();
const secs = () => Number(((Date.now() - t0) / 1000).toFixed(1));
const steps = [];
const errors = [];
let copy;
let inspa;
let browser;
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await browser?.close().catch(() => {});
  if (inspa) await stopInspa(inspa.child);
  if (copy) await removeDir(copy.root);
}
for (const sig of ["SIGINT", "SIGTERM"]) process.once(sig, () => void stop().finally(() => process.exit(130)));

try {
  copy = makeCopy();
  const { dir, walk } = copy;
  console.log(`${secs()}s copy ready: ${dir}`);
  // The overview's pictures come from Inspa's own headless browser, so its check stays on here.
  inspa = await startInspa(dir, { env: { INSPA_SKIP_BROWSER_CHECK: "0" } });
  console.log(`${secs()}s inspa up`);
  browser = await loadPlaywright().chromium.launch({ headless: !args.includes("--headed") });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => errors.push(`pageerror: ${String(e.message).split("\n")[0]}`));
  page.on("console", (m) => m.type() === "error" && errors.push(`console: ${m.text().split("\n")[0]} (${m.location().url})`));

  const step = async (label, run) => {
    const n = steps.length + 1;
    const row = { step: `${n}-${label}`, at: secs(), ok: true };
    steps.push(row);
    try {
      Object.assign(row, await run());
    } catch (err) {
      row.ok = false;
      row.error = String(err.message ?? err).split("\n")[0];
    }
    await page.screenshot({ path: join(out, `${row.step}.png`) });
    console.log(`${secs()}s ${row.ok ? "ok  " : "FAIL"} ${JSON.stringify(row)}`);
  };

  const frames = page.locator('[data-testid="editor-frame"]');
  /**
   * Where every page sits on screen, and how many show a picture with something on it (or the live app, or a line
   * saying the page needs an example) rather than a plain block, a blank page or one with only a spinner.
   */
  const overview = () =>
    frames.evaluateAll((els) => {
      const real = (img) => {
        if (!img.complete || !img.naturalWidth) return false;
        const c = Object.assign(document.createElement("canvas"), { width: 320, height: 200 });
        const ctx = c.getContext("2d");
        ctx.drawImage(img, 0, 0, 320, 200);
        const px = new Uint32Array(ctx.getImageData(0, 0, 320, 200).data.buffer);
        return px.filter((p) => p !== px[0]).length >= 500;
      };
      const boxes = els.map((el) => Object.values(el.getBoundingClientRect().toJSON()).slice(0, 4).map(Math.round));
      return {
        pages: els.length,
        asking: els.filter((el) => el.querySelector('[data-testid="editor-frame-needs-example"]')).length,
        drawn: els.filter((el) => el.querySelector('iframe.ed-app, [data-testid="editor-frame-needs-example"]') || [...el.querySelectorAll("img")].some(real))
          .length,
        questions: document.querySelectorAll('[data-testid="editor-canvas"] form').length,
        outside: boxes.filter(([x, y, w, h]) => x < 0 || y < 0 || x + w > innerWidth || y + h > innerHeight).length,
        boxes: JSON.stringify(boxes),
      };
    });
  const zoom = () => page.locator('[data-testid="editor-zoom-pct"]').first().textContent();
  const frame = () => page.locator(`[data-testid="editor-frame"][aria-label$=", ${walk.route}"]`).first();
  const target = () => frame().locator("iframe.ed-app").contentFrame().locator(walk.selector).first();
  const place = () => placeInFrame(frame().locator("iframe.ed-app"), target(), { timeout: 5000 });

  let first;
  let shownAt = 0;
  await step("open", async () => {
    await page.goto(inspa.url);
    await frames.first().waitFor({ timeout: 60_000 });
    shownAt = Date.now();
    await sleep(1000); // the pages rise a few px into place as they appear
    first = await overview();
    return { pages: first.pages, drawn: first.drawn, zoom: await zoom() };
  });
  await step("overview-15s", async () => {
    let moved = false;
    let drawnIn = null;
    let now = first;
    for (; Date.now() - shownAt < 15_000; await sleep(250)) {
      now = await overview();
      moved ||= now.boxes !== first.boxes;
      if (now.drawn === now.pages) drawnIn ??= Number(((Date.now() - shownAt) / 1000).toFixed(1));
    }
    const { pages, asking, drawn, questions, outside } = now;
    const row = { pages, asking, drawn, drawnIn, moved, zoom: await zoom() };
    const wrong = [
      drawn < pages && `${drawn} of ${pages} pages drawn`,
      moved && "the layout moved",
      outside && `${outside} pages reach outside the window`,
      questions && "a question is on the canvas",
    ].filter(Boolean);
    if (wrong.length) throw new Error(`${wrong.join(", ")}, zoom ${row.zoom}`);
    return row;
  });
  await step("enter-page", async () => {
    await dblclickClear(page, frame().locator(".ed-frame").first());
    await target().waitFor({ timeout: 12_000 });
    return { zoom: await zoom() };
  });
  await step("select", async () => {
    await page.keyboard.press("e");
    await sleep(700); // the page glides clear of the right panel
    const at = await place();
    await page.mouse.click(at.x, at.y);
    // One click, and the panel names a line of code; with only the page selected it shows the route instead.
    const source = page.locator('[data-testid="editor-inspector-src"]').filter({ hasText: /:\d+/ }).first();
    await source.waitFor({ timeout: 3000 });
    return { source: await source.textContent() };
  });
  await step("edit-text", async () => {
    await sleep(600);
    const at = await place();
    await page.mouse.dblclick(at.x, at.y);
    await frame().locator("iframe.ed-app").contentFrame().locator("[contenteditable]").first().waitFor({ timeout: 10_000 });
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type(walk.text);
    await page.keyboard.press("Enter");
    // A part other pages show too is asked about before anything is written.
    await page
      .locator('[data-testid="editor-reach"]')
      .getByRole("button", { name: "Everywhere" })
      .click({ timeout: 4000 })
      .catch(() => {});
    // The first change starts a design: its folder is ready once the bar names it.
    await page.locator('[data-testid="editor-session"]').filter({ hasNotText: "Original app" }).waitFor({ timeout: 60_000 });
    let diff = "";
    for (const until = Date.now() + 10_000; !diff && Date.now() < until; await sleep(250))
      diff = git(editedDir(copy.root, copy.dir), "diff", "main", "--numstat");
    if (!diff) throw new Error("no file changed");
    await sleep(1500);
    if (walk.file && !diff.endsWith(walk.file)) throw new Error(`changed ${diff}, not ${walk.file}`);
    return { diff };
  });
  const rail = (id) => page.locator(`[data-testid="rail-${id}"]`).click();
  await step("comments", async () => {
    await page.keyboard.press("Escape");
    await page.locator('[data-testid="composer-tool-comment"]').click();
    await page.locator('[data-testid="comments-tab"]').waitFor({ timeout: 3000 });
  });
  for (const [label, id] of [
    ["history", "history"],
    ["library", "library"],
  ]) {
    await step(label, async () => {
      await rail(id);
      await sleep(700);
    });
  }
  await step("pages", async () => {
    await rail("frames");
    await page.locator('[data-testid="pages-open"]').click();
    await sleep(700);
    await page.keyboard.press("Escape");
  });
  await step("draw", async () => {
    await rail("chat");
    await page.keyboard.press("d");
    await page.locator('[data-testid="composer-draw-strip"]').waitFor({ timeout: 3000 });
    await sleep(500);
  });
  await step("dark", async () => {
    await page.keyboard.press("e");
    await page.emulateMedia({ colorScheme: "dark" });
    await sleep(700);
    await page.screenshot({ path: join(out, "dark-page.png") });
    await page.emulateMedia({ colorScheme: "light" });
  });
  await step("send", async () => {
    await page.keyboard.press("Escape");
    await page.getByTestId("editor-handoff").click({ timeout: 5000 });
    await page.getByTestId("export-pr").click({ timeout: 5000 });
    await page.getByRole("dialog").first().waitFor({ timeout: 5000 });
    await sleep(500);
  });
} catch (err) {
  steps.push({ step: "start", at: secs(), ok: false, error: String(err.message ?? err) });
  console.error(err.message ?? err);
} finally {
  const wrote = { app: name, steps, errors: [...new Set(errors)] };
  writeFileSync(join(out, "report.json"), `${JSON.stringify(wrote, null, 2)}\n`);
  if (inspa) writeFileSync(join(out, "inspa.log"), inspa.log());
  await stop();
  console.log(`${secs()}s ${wrote.errors.length} page errors; pictures in ${out}`);
  for (const e of wrote.errors.slice(0, 10)) console.log(`  ${e}`);
}
if (errors.length || steps.some((s) => !s.ok)) process.exitCode = 1;
