// Temporary, never for main: opens a project whose keys and database are not here in the installed Inspa, and fills its pages.
//   node tmp-walk-backend.mjs <project folder> <pictures folder> <playwright-core folder>
import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const [dir, out, pw] = process.argv.slice(2);
const { chromium } = createRequire(join(pw, "x.js"))("playwright-core");
mkdirSync(out, { recursive: true });
const t0 = Date.now();
const say = (t) => console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s ${t}`);
let bad = 0;
let n = 0;
let browser;
let url = process.env.WALK_URL;
if (!url) await sleep(25_000);
url ??= /url: (http:[^,]+),/.exec(readFileSync("shell-err.log", "utf8"))[1];
browser = await chromium.launch({ channel: process.env.WALK_URL ? undefined : "chrome" });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = new Set();
const told = new Set();
page.on("pageerror", (e) => errors.add(String(e.message).split("\n")[0]));
page.on("response", (r) => r.status() >= 400 && errors.add(`${r.status()} ${r.url().slice(0, 180)}`));
await page.goto(url);
const shot = (name) => page.screenshot({ path: join(out, `${String(++n).padStart(2, "0")}-${name}.png`) }).catch(() => {});
const step = async (name, run) => {
  try {
    say(`ok   ${name} ${JSON.stringify((await run()) ?? "")}`);
  } catch (e) {
    bad++;
    say(
      `FAIL ${name}: ${String(e.message ?? e)
        .split("\n")
        .slice(0, 3)
        .join(" | ")}`,
    );
  }
  await shot(name);
};
const frames = page.getByTestId("editor-frame");
await step("open", async () => {
  await page.getByRole("button", { name: "Open a project" }).click({ timeout: 60_000 });
  await page.getByLabel("Its folder").fill(dir);
  await page.keyboard.press("Enter");
  let last = "";
  for (const until = Date.now() + 9 * 60_000; Date.now() < until; await sleep(1000)) {
    if (await frames.count().catch(() => 0)) return page.url();
    const now = (
      await page
        .locator('[data-testid="launcher-setup"]')
        .first()
        .innerText({ timeout: 500 })
        .catch(() => "")
    ).replace(/\s+/g, " ");
    if (now && now.replace(/\d+/g, "#") !== last) say(`  ${now.slice(0, 400)}`);
    last = now.replace(/\d+/g, "#");
    if (/Copy details for an engineer/.test(now)) {
      await page.getByRole("button", { name: "Details", exact: true }).first().click({ timeout: 5000 });
      await sleep(1000);
      throw new Error(`the setup stopped: ${await page.locator('[data-testid="launcher-setup"]').first().innerText()}`);
    }
    for (const name of ["Continue without them", "Skip", "Not now", "Continue"]) {
      const b = page.locator('button:not([data-testid="sample-bar"] button)').filter({ hasText: new RegExp(`^${name}$`) });
      if (await b.count().catch(() => 0)) {
        say(`  pressing ${name}`);
        await b
          .first()
          .click({ timeout: 3000 })
          .catch(() => {});
      }
    }
  }
  throw new Error(`no editor after 9 min: ${await page.locator("body").innerText()}`);
});
const routes = async () => (await frames.evaluateAll((els) => els.map((e) => /, (\/.*)$/.exec(e.getAttribute("aria-label") ?? "")?.[1]))).filter(Boolean);
/** What each page says at the app's address behind Inspa, as a frame opens it. */
const look = async (tag) => {
  const { appUrl } = await (await fetch(new URL("/api/health", page.url()))).json();
  let failed = 0;
  for (const route of (await routes()).filter((r) => !/[[:*]/.test(r)).slice(0, 14)) {
    const p = await browser.newPage();
    p.on("console", async (m) => {
      if (m.type() !== "error") return;
      const all = (await Promise.all(m.args().map((a) => a.jsonValue().catch(() => "")))).join(" ") || m.text();
      if (!/hydrat/i.test(all) || told.size > 5) return;
      const diff = all
        .split("\n")
        .filter((l) => /^[+-]\s/.test(l))
        .join("\n");
      if (told.has(diff)) return;
      told.add(diff);
      console.log(`HYDRATION ${route}\n${all.slice(-2500)}`);
    });
    let said;
    try {
      const a = await p.goto(new URL(route, appUrl).href, { waitUntil: "load", timeout: 120_000 });
      await p.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
      const overlay = await p.evaluate(() =>
        [...document.querySelectorAll("nextjs-portal")].map((e) => e.shadowRoot?.querySelector("[data-nextjs-dialog]")?.textContent ?? "").join(""),
      );
      const text = (await p.evaluate(() => document.body?.innerText ?? "")).replace(/\s+/g, " ").trim();
      if ((a?.status() ?? 0) >= 400 || overlay || !text) failed++;
      said = `${a?.status()} at ${new URL(p.url()).pathname}${overlay ? ` ERROR ${overlay.slice(0, 300)}` : ""}: ${text.slice(0, 220)}`;
    } catch (e) {
      failed++;
      said = `FAILED ${String(e.message).split("\n")[0]}`;
    }
    await p.close();
    say(`  [${tag}] ${route} -> ${said}`);
  }
  return failed;
};
await step("pages", async () => {
  let got;
  for (const until = Date.now() + 180_000; Date.now() < until; await sleep(1000)) {
    got = await frames.evaluateAll((els) => [
      els.filter(
        (e) =>
          e.querySelector('iframe.ed-app, [data-testid="editor-frame-needs-example"]') ||
          [...e.querySelectorAll("img")].some((i) => i.complete && i.naturalWidth > 0),
      ).length,
      els.length,
    ]);
    if (got[1] && got[0] === got[1]) return { drawn: got[0], routes: await routes() };
  }
  throw new Error(`${got[0]} of ${got[1]} drawn`);
});
await step("look-before", async () => ({ broken: await look("before") }));
await step("button", async () => {
  const b = page.getByRole("button", { name: "Fill with sample data" });
  await b.first().waitFor({ timeout: 60_000 });
  return {
    buttons: await b.count(),
    bar: await page
      .getByTestId("sample-bar")
      .innerText()
      .catch(() => null),
  };
});
await step("fill", async () => {
  await page.getByRole("button", { name: "Fill with sample data" }).first().click();
  await page.getByTestId("sample-off").waitFor({ timeout: 180_000 });
  await sleep(5000);
  return page.getByTestId("sample-bar").innerText();
});
await step("look-after", async () => {
  const broken = await look("after");
  if (broken) throw new Error(`${broken} pages broken`);
});
await sleep(150_000);
await shot("filled");
say(`${errors.size} page errors`);
for (const e of errors) console.log(`  ${e}`);
await browser.close();
process.exit(bad ? 1 : 0);
