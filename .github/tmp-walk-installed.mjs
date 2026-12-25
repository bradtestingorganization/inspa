// Temporary, never for main: drives the installed Inspa window (WebView2 over CDP) on a real project, as a person would.
//   node tmp-walk-installed.mjs <project folder> <pictures folder> <playwright-core folder>
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { dblclickClear, editedDir, placeInFrame } from "../scripts/compat/lib/measure.mjs";

const [dir, out, pw] = process.argv.slice(2);
const { chromium } = createRequire(join(pw, "x.js"))("playwright-core");
mkdirSync(out, { recursive: true });
const git = (cwd, ...a) => spawnSync("git", a, { cwd, encoding: "utf8" }).stdout.trim();
const t0 = Date.now();
const secs = () => ((Date.now() - t0) / 1000).toFixed(1);
const errors = new Set();
let bad = 0;

let browser;
for (let i = 0; !browser && !process.env.WALK_URL && i < 25; i++) {
  browser = await chromium.connectOverCDP("http://127.0.0.1:9222").catch(() => undefined);
  if (!browser) await sleep(1000);
}
let page = browser?.contexts()[0].pages()[0];
console.log(page ? "driving Inspa's own window" : "driving the installed app's server from Chrome");
if (!page) {
  browser = await chromium.launch({ channel: process.env.WALK_URL ? undefined : "chrome" });
  page = await browser.newPage();
  await page.goto(process.env.WALK_URL ?? /url: (http:[^,]+),/.exec(readFileSync("shell-err.log", "utf8"))[1]);
}
await page.setViewportSize({ width: 1440, height: 900 });
page.on("pageerror", (e) => errors.add(`pageerror: ${String(e.message).split("\n")[0]}`));
page.on("console", (m) => m.type() === "error" && errors.add(`console: ${m.text().split("\n")[0].slice(0, 300)} (${m.location().url})`));
page.on("response", (r) => r.status() >= 400 && errors.add(`${r.status()} ${r.url().slice(0, 200)}`));

// How long Inspa's server takes to answer a small request, all the way through: a stall shows as a slow one.
let stop = false;
const probe = (async () => {
  for (; !stop; await sleep(250)) {
    const at = Date.now();
    const origin = new URL(page.url()).origin;
    await fetch(`${origin}/favicon.ico`)
      .then((r) => r.arrayBuffer())
      .catch(() => {});
    if (Date.now() - at > 700) console.log(`${secs()}s   SLOW answer: ${Date.now() - at} ms`);
  }
})();
const sent = new Map();
page.on("request", (r) => r.url().includes("/api/") && sent.set(r, Date.now()));
const done = (r) => {
  const ms = Date.now() - (sent.get(r) ?? Date.now());
  sent.delete(r);
  const t = r.timing();
  if (ms > 1500 && !/events|stream/.test(r.url()))
    console.log(
      `${secs()}s   ${r.method()} ${new URL(r.url()).pathname} took ${ms} ms: queued ${Math.round(t.requestStart)}, server ${Math.round(t.responseStart - t.requestStart)}`,
    );
};
page.on("requestfinished", done);
page.on("requestfailed", done);
let n = 0;
const shot = (name) =>
  page.screenshot({ path: join(out, `${String(++n).padStart(2, "0")}-${name}.png`) }).catch((e) => console.log(`no picture: ${e.message.split("\n")[0]}`));
const step = async (name, run) => {
  try {
    const got = await run();
    console.log(`${secs()}s ok   ${name} ${JSON.stringify(got ?? "")}`);
  } catch (e) {
    bad++;
    console.log(
      `${secs()}s FAIL ${name}: ${String(e.message ?? e)
        .split("\n")
        .slice(0, 3)
        .join(" | ")}`,
    );
  }
  await shot(name);
};
const frames = page.getByTestId("editor-frame");
const frame = () => page.locator('[data-testid="editor-frame"][aria-label$=", /"]').first();
const app = () => frame().locator("iframe.ed-app");
const title = () => app().contentFrame().locator("main h1").first();
const place = () => placeInFrame(app(), title(), { timeout: 5000 });
const diff = () => git(editedDir(dir), "diff", "main", "--", "src");

await step("home", async () => {
  await page.getByRole("button", { name: "Open a project" }).waitFor({ timeout: 60_000 });
  return page.url();
});
await step("open-project", async () => {
  await page.getByRole("button", { name: "Open a project" }).click();
  await page.getByLabel("Its folder").fill(dir);
  await page.keyboard.press("Enter");
  let last = "";
  for (const until = Date.now() + 9 * 60_000; Date.now() < until; await sleep(1000)) {
    if (await frames.count().catch(() => 0)) return { url: page.url() };
    const now = await page
      .locator('[data-testid="launcher-setup"]')
      .first()
      .innerText({ timeout: 500 })
      .catch(() => "");
    const plain = now.replace(/\d+/g, "#").replace(/\s+/g, " ").trim();
    if (plain && plain !== last) {
      console.log(`${secs()}s   ${now.replace(/\s+/g, " ").slice(0, 500)}`);
      if (plain.slice(0, 80) !== last.slice(0, 80)) await shot("opening");
      last = plain;
    }
    for (const name of ["Continue without them", "Skip", "Not now", "Continue"]) {
      const b = page.getByRole("button", { name, exact: true });
      if (await b.count().catch(() => 0)) {
        console.log(`${secs()}s   pressing ${name}`);
        await b
          .first()
          .click({ timeout: 3000 })
          .catch(() => {});
      }
    }
  }
  throw new Error(`no editor after 9 min: ${await page.locator("body").innerText()}`);
});
await step("pages-first", async () => ({ pages: await frames.count() }));
await step("pages", async () => {
  let got;
  for (const until = Date.now() + 90_000; Date.now() < until; await sleep(1000)) {
    got = await frames.evaluateAll((els) => ({
      pages: els.map((e) => e.getAttribute("aria-label")),
      drawn: els.filter(
        (e) =>
          e.querySelector('iframe.ed-app, [data-testid="editor-frame-needs-example"]') ||
          [...e.querySelectorAll("img")].some((i) => i.complete && i.naturalWidth > 0),
      ).length,
    }));
    if (got.pages.length > 1 && got.drawn === got.pages.length) return got;
  }
  throw new Error(`${got.drawn} of ${got.pages.length} pages drawn: ${got.pages}`);
});
await sleep(5000);
await shot("pages-later");
await step("enter-page", async () => {
  await dblclickClear(page, frame().locator(".ed-frame").first());
  await title().waitFor({ timeout: 60_000 });
  return title().innerText();
});
await step("select", async () => {
  await sleep(1500);
  await page.keyboard.press("e");
  await sleep(1000);
  const at = await place();
  await page.mouse.click(at.x, at.y);
  const src = page.getByTestId("editor-inspector-src").filter({ hasText: /:\d+/ }).first();
  await src.waitFor({ timeout: 10_000 });
  return src.textContent();
});
await step("edit-text", async () => {
  await sleep(600);
  const at = await place();
  await page.mouse.dblclick(at.x, at.y);
  await app().contentFrame().locator("[contenteditable=true], [contenteditable=plaintext-only]").first().waitFor({ timeout: 15_000 });
  await page.keyboard.press("Control+a");
  await page.keyboard.type("Overview");
  await page.keyboard.press("Enter");
  await page
    .getByTestId("editor-reach")
    .getByRole("button", { name: "Everywhere" })
    .click({ timeout: 4000 })
    .catch(() => {});
  let d = "";
  for (const until = Date.now() + 90_000; !d.includes("Overview") && Date.now() < until; await sleep(500)) d = diff();
  if (!d.includes("Overview")) throw new Error(`the file did not change: ${d}`);
  console.log(`${editedDir(dir)}\n${d}`);
});
await step("edit-after-reload", async () => {
  await sleep(2000);
  await page.reload();
  await frames.first().waitFor({ timeout: 60_000 });
  await sleep(4000);
  if (!(await app().count())) await dblclickClear(page, frame().locator(".ed-frame").first());
  await title().filter({ hasText: "Overview" }).waitFor({ timeout: 60_000 });
  return title().innerText();
});
await step("chat", async () => {
  await sleep(1500);
  await page.keyboard.press("e");
  await sleep(1000);
  const at = await place();
  await page.mouse.click(at.x, at.y);
  await sleep(1000);
  if (!(await page.getByTestId("composer-input").isVisible())) await page.locator('[data-testid="rail-chat"]').click({ timeout: 5000 });
  await page.getByTestId("composer-input").click();
  await page.getByTestId("composer-input").fill("Make this louder");
  await page.keyboard.press("Enter");
  console.log(`${secs()}s   sent`);
  const waiting = () => [...sent].map(([r, at]) => `${r.method()} ${new URL(r.url()).pathname} ${Date.now() - at}ms`).join(", ");
  for (const at of [1, 4, 5, 10])
    setTimeout(async () => {
      console.log(`${secs()}s   waiting for: ${waiting()}`);
      console.log(
        `${secs()}s   box: "${await page
          .getByTestId("composer-input")
          .innerText()
          .catch(() => "?")}" entries: ${await page.getByTestId("chat-entry").count()}`,
      );
    }, at * 1000);
  const entry = page.getByTestId("chat-entry").first();
  await entry.waitFor({ timeout: 90_000 });
  console.log(`${secs()}s   the message shows in the chat`);
  await shot("chat-sent");
  let d = "";
  let status = "";
  for (const until = Date.now() + 120_000; Date.now() < until; await sleep(500)) {
    status = await entry.getAttribute("data-status");
    d = diff();
    if (d.includes("data-inspa-edit") && status !== "working") break;
  }
  const text = (await entry.innerText()).replace(/\s+/g, " ");
  console.log(d);
  if (!d.includes("data-inspa-edit")) throw new Error(`the chat changed nothing (${status}): ${text}`);
  return { status, text };
});
await sleep(3000);
await shot("end");
for (const [name, id] of [
  ["library", "library"],
  ["history", "history"],
])
  await step(name, async () => {
    await page.locator(`[data-testid="rail-${id}"]`).click({ timeout: 5000 });
    await sleep(8000);
    return (await page.getByTestId("rail-panel").innerText()).replace(/\s+/g, " ").slice(0, 300);
  });
stop = true;
await probe;
for (const [r, at] of sent) console.log(`  still waiting after ${Date.now() - at} ms: ${r.method()} ${r.url()}`);
console.log(`${errors.size} page errors`);
for (const e of errors) console.log(`  ${e}`);
await browser.close();
process.exit(bad ? 1 : 0);
