// Sample data and page states in an app with no backend, whose code never says what its data looks like (plain
// JavaScript), INSPA_AGENT=fake:
//   1. each page lists only the states it has: a page that loads nothing has one look, and a state the page draws
//      nothing for is under "Not designed yet";
//   2. the Data button fills the pages; while the AI writes, the bar, the page's header and the glow name it, and Stop is
//      there; once it is done its data is on the pages, says who wrote it, and one undo takes it back;
//   3. turning it off brings the failed pages back.
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { removeDir } from "./helpers.js";
import { startLauncher, type E2eLauncher } from "./launcher-helpers.js";

const FILES = {
  "package.json": JSON.stringify({
    name: "clinic",
    private: true,
    type: "module",
    scripts: { dev: "vite" },
    dependencies: { react: "*", "react-dom": "*", "react-router": "*" },
    devDependencies: { vite: "*" },
  }),
  ".gitignore": "node_modules\n",
  "index.html": `<!doctype html><title>Clinic</title><div id="root"></div><script type="module" src="/src/main.jsx"></script>`,
  "src/main.jsx": `import React from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Route, Routes } from "react-router";
import Patients from "./Patients.jsx";
import About from "./About.jsx";
createRoot(document.getElementById("root")).render(
  <BrowserRouter><Routes><Route path="/" element={<Patients />} /><Route path="/about" element={<About />} /></Routes></BrowserRouter>,
);`,
  // It has an error look. While it loads it shows the same as with no patients.
  "src/Patients.jsx": `import React, { useEffect, useState } from "react";
export default function Patients() {
  const [patients, setPatients] = useState([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    fetch("/api/patients").then((r) => (r.ok ? r.json() : Promise.reject())).then(setPatients).catch(() => setFailed(true));
  }, []);
  if (failed) return <main><h1>Patients</h1><p>We couldn't load them.</p></main>;
  return <main><h1>Patients</h1><ul>{Array.isArray(patients) && patients.map((p) => <li key={p.id}>{p.name}</li>)}</ul></main>;
}`,
  "src/About.jsx": `import React from "react";
export default function About() {
  return <h1>About the clinic</h1>;
}`,
};

let launcher: E2eLauncher;
let tmp = "";
let editor = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "inspa-sample-data-")));
  const app = join(tmp, "clinic");
  mkdirSync(join(app, "src"), { recursive: true });
  for (const [file, text] of Object.entries(FILES)) writeFileSync(join(app, file), text);
  symlinkSync(join(process.cwd(), "node_modules"), join(app, "node_modules"));
  launcher = await startLauncher({ env: { INSPA_AGENT: "fake", INSPA_FAKE_DELAY_MS: "2500" } });
  const res = await fetch(new URL("/api/launcher/open", launcher.url), {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Inspa-Token": launcher.token },
    body: JSON.stringify({ path: app }),
  });
  editor = ((await res.json()) as { editorUrl?: string }).editorUrl ?? "";
  expect(editor).toBeTruthy();
});

test.afterAll(async () => {
  await launcher?.close();
  if (tmp) await removeDir(tmp);
});

const frame = (page: Page, route: string) =>
  page.getByRole("listitem", { name: `, ${route}`, exact: false }).filter({ hasText: route === "/" ? "Home" : "About" });
const words = (page: Page, route: string) => frame(page, route).locator("iframe.ed-app").contentFrame().locator("body");

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem("inspa.editor.welcomed", "1"));
  await page.goto(editor);
  await expect(frame(page, "/about")).toBeVisible({ timeout: 60_000 });
}

/** The page's state menu once its count is known: the looks it has, and the ones it lacks. */
async function looks(page: Page, route: string) {
  await page.keyboard.press("Escape");
  await frame(page, route)
    .getByTestId("editor-frame-header")
    .click({ position: { x: 30, y: 12 } });
  const chip = page.getByTestId("editor-frame-state").filter({ visible: true }).first();
  await chip.click();
  const menu = page.getByTestId("editor-frame-state-menu");
  await expect(menu).toBeVisible();
  const ids = (group: string) => menu.locator(`[data-group="${group}"] [data-item]`).evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.item));
  const out = { has: await ids("fixtures"), missing: await ids("missing"), text: await menu.innerText() };
  await page.keyboard.press("Escape");
  return out;
}

test("a page lists only the states it has", async ({ page }) => {
  test.setTimeout(90_000);
  await open(page);
  await expect.poll(async () => (await looks(page, "/about")).has, { timeout: 30_000 }).toEqual([""]);
  expect((await looks(page, "/about")).text).toContain("This page loads nothing");
});

test("the AI writes the data in plain sight, and it can be undone and turned off", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page);
  // A picked page is live, not a picture.
  await frame(page, "/")
    .getByTestId("editor-frame-header")
    .click({ position: { x: 30, y: 12 } });
  await expect(words(page, "/")).toContainText("We couldn't load them.", { timeout: 30_000 });
  await expect(page.getByTestId("sample-bar")).toContainText("This app can't reach its data", { timeout: 30_000 });

  await page.getByTestId("sample-open").click();
  await page.getByLabel("What the data should be about").fill("reptiles");
  await page.getByTestId("sample-write").click();
  await expect(page.getByTestId("sample-bar")).toContainText("Fake agent is writing sample data");
  await expect(page.getByTestId("sample-stop")).toBeVisible();
  await expect(frame(page, "/").getByTestId("frame-sample-writing")).toContainText("Fake agent is writing this data");
  await expect(frame(page, "/").getByTestId("editing-live")).toHaveAttribute("data-agent", "Fake agent");
  await expect(frame(page, "/about").getByTestId("editing-live")).toHaveCount(0);

  await expect(page.getByTestId("sample-bar")).toContainText("Sample data by Fake agent", { timeout: 30_000 });
  await expect(words(page, "/")).toContainText("Written name 1", { timeout: 15_000 });
  await expect(frame(page, "/").getByTestId("frame-sample")).toContainText("Data by Fake agent");

  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByTestId("sample-bar")).toContainText("Sample data is on");
  await expect(words(page, "/")).not.toContainText("Written name 1", { timeout: 15_000 });

  // Now it can be empty, with little or with a lot. While it loads it looks empty: nobody designed that.
  await expect
    .poll(async () => ((l) => [l.has, l.missing])(await looks(page, "/")), { timeout: 60_000 })
    .toEqual([["", "sample-few", "sample-lots", "sample-empty", "request-error"], ["loading"]]);

  await page.getByTestId("sample-off").click();
  await expect(words(page, "/")).toContainText("We couldn't load them.", { timeout: 15_000 });
});

test("a page that can't reach its data has a button on it that fills it", async ({ page }) => {
  test.setTimeout(90_000);
  await open(page);
  const offer = frame(page, "/").getByTestId("sample-offer");
  await expect(offer).toContainText("Fill with sample data", { timeout: 30_000 });
  await offer.getByRole("button", { name: "Fill with sample data" }).click();
  await expect(page.getByTestId("sample-off")).toBeVisible({ timeout: 30_000 });
  await expect(offer).toHaveCount(0);
  await page.getByTestId("sample-off").click();
  await expect(page.getByTestId("sample-fill-all")).toBeVisible({ timeout: 30_000 });
});
