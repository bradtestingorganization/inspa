// Playwright project `draft-make-page-html` (derived from this file, see e2e/projects.mjs): Make it real in an HTML/CSS
// project (C07, #1452; master doc › Archive › C07, Terms › Make it real). On a copy of the built-in html-css template,
// with the fake agent:
// - Make it real on a new screen named Pricing (`POST /api/drafts/make-page`, the request the canvas sends with
//   route /pricing) writes pricing.html beside the other pages, linking the project's stylesheets and its shared
//   header and footer; Screens lists /pricing.html, and its frame loads it live, styled;
// - with "Add to the menu" (`menu: true`), a Contact page also gets one link in the shared menu, and one Undo takes back
//   the page and the link together;
// - a page that is there already is refused in plain words, and nothing is written.
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, product, removeDir, seedWorkspace, startInspa } from "./helpers";

const TEMPLATE = join(product, "templates", "html-css");
const GIT_WORDS = /\b(PR|MR|branch|commit|pull|push|merge|rebase|diff)\b/i;
const HEADER = "components/site-header.html";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-draft-make-page-html-", TEMPLATE);
  // The template ships a Pricing page; this project draws it anew.
  rmSync(join(app, "pricing.html"));
  execFileSync("git", ["commit", "-qam", "no pricing page", "--no-gpg-sign"], {
    cwd: app,
  });
  seedWorkspace(app, {
    schemaVersion: 2,
    screens: [
      {
        id: "s1",
        route: "/",
        label: "Home",
        viewport: "desktop",
        x: 0,
        y: 0,
        w: 1280,
        h: 800,
      },
      // Where the new screen sits on the canvas: its frame loads /pricing.html once the page exists.
      {
        id: "s2",
        route: "/pricing.html",
        label: "Pricing",
        viewport: "desktop",
        x: 1440,
        y: 0,
        w: 1280,
        h: 800,
      },
    ],
  });
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
  // As the editor does when it opens: from here on, the first change starts a design.
  const opened = await fetch(url("/api/designs/open"), {
    method: "POST",
    headers: { ...headers(), "content-type": "application/json" },
    body: JSON.stringify({ slug: "original" }),
  });
  expect(opened.ok).toBe(true);
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

const git = (...args: string[]) => execFileSync("git", args, { cwd: designDir(app), stdio: "pipe" }).toString();
const url = (path: string) => new URL(path, baseUrl).toString();
const headers = () => ({ origin: new URL(baseUrl).origin });
// A checkout on Windows may have CRLF line ends.
const read = (f: string) => readFileSync(join(designDir(app), f), "utf8").replaceAll("\r\n", "\n");

test("Make it real on Pricing writes pricing.html with the project's styles, and its frame loads it live", async ({ page, request }, info) => {
  test.setTimeout(180_000);
  const index = read("index.html");
  const res = await request.post(url("/api/drafts/make-page"), {
    headers: headers(),
    data: { name: "Pricing", route: "/pricing" },
  });
  expect(res.status(), await res.text()).toBe(200);
  const made = (await res.json()) as {
    ok: boolean;
    route: string;
    file: string;
    files: string[];
    message: string;
    step?: number;
  };
  expect(made).toMatchObject({
    ok: true,
    route: "/pricing.html",
    file: "pricing.html",
    files: ["pricing.html"],
  });
  expect(made.message).not.toMatch(GIT_WORDS);
  const html = read("pricing.html");
  expect(html).toContain('<link rel="stylesheet" href="styles/tokens.css" />');
  expect(html).toContain('src="components/site-header.html"');
  expect(html).toContain('src="components/site-footer.html"');
  expect(read("index.html")).toBe(index);

  // Screens lists it.
  const routes = (await (await request.get(url("/api/routes"), { headers: headers() })).json()) as { routes: Array<{ path: string; file?: string }> };
  expect(routes.routes.find((r) => r.path === "/pricing.html")?.file).toBe("pricing.html");

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
    } catch {
      // Storage blocked: the toast just shows.
    }
  });
  await page.goto(baseUrl);
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, {
    timeout: 30_000,
  });
  // Zoomed out, a page is its picture: go to it for the live one.
  await page.keyboard.press("ControlOrMeta+p");
  await page.keyboard.type("Pricing");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Shift+Digit2");
  const frame = page.locator('[data-frame="s2"]');
  await expect(frame.getByTestId("editor-frame-body")).toHaveAttribute("data-detail", "live", { timeout: 15_000 });
  await expect(frame.locator("iframe")).toHaveAttribute("data-loaded", "", {
    timeout: 60_000,
  });
  const doc = frame.locator("iframe").contentFrame();
  await expect(doc.getByRole("heading", { level: 1, name: "Pricing" })).toBeVisible({ timeout: 30_000 });
  // The shared header came in, and the project's stylesheet styles it.
  await expect(doc.locator(".site-header")).toBeVisible({ timeout: 30_000 });
  const styled = await doc
    .locator("body")
    .evaluate((b) => Array.from(document.styleSheets).some((s) => (s.href ?? "").endsWith("styles/tokens.css")) && getComputedStyle(b).margin !== "8px");
  expect(styled).toBe(true);
  await page.screenshot({ path: info.outputPath("pricing-live.png") });
});

test("Add to the menu links the page from the shared menu, and one Undo takes back both", async ({ request }) => {
  const header = read(HEADER);
  const res = await request.post(url("/api/drafts/make-page"), {
    headers: headers(),
    data: { name: "Contact", menu: true },
  });
  expect(res.status(), await res.text()).toBe(200);
  const made = (await res.json()) as { files: string[]; step?: number };
  expect(made.files).toEqual(["contact.html", HEADER]);
  expect(typeof made.step).toBe("number");
  const nav = read(HEADER);
  expect(nav.match(/href="contact\.html"/g)).toHaveLength(1);
  expect(nav.replace('\n      <a href="contact.html">Contact</a>', "")).toBe(header);

  const back = await request.post(url("/api/session/undo"), {
    headers: headers(),
    data: {},
  });
  expect(back.status(), await back.text()).toBe(200);
  expect(existsSync(join(designDir(app), "contact.html"))).toBe(false);
  expect(read(HEADER)).toBe(header);
  expect(existsSync(join(designDir(app), "pricing.html"))).toBe(true);
});

test("a page that is there already is refused in plain words, and nothing is written", async ({ request }) => {
  const before = read("pricing.html");
  const res = await request.post(url("/api/drafts/make-page"), {
    headers: headers(),
    data: { name: "Pricing" },
  });
  expect(res.status()).toBe(409);
  const body = (await res.json()) as {
    ok: boolean;
    reason: string;
    error: string;
  };
  expect(body).toMatchObject({ ok: false, reason: "taken" });
  expect(body.error).not.toMatch(GIT_WORDS);
  expect(read("pricing.html")).toBe(before);
  expect(git("status", "--porcelain", "--", "components")).toBe("");
});
