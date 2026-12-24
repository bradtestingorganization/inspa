// Edits by hand on a Next.js app (App Router, Turbopack) in a design: a Server Component and a Client Component are both
// picked in the file they are written in, before and after the page was changed, and several changes in a row all land.
import type { ChildProcess } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { designDir, git, killTree, makeDemoCopy, openDesign, product, removeDir, seedWorkspace, startInspa } from "./helpers";

test.setTimeout(240_000);

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(180_000);
  app = makeDemoCopy(".e2e-next-edits-", join(product, "e2e", "fixtures", "next-app-routes"));
  // Turbopack looks for packages no higher than this, and the copy's are the repository's.
  writeFileSync(join(app, "next.config.mjs"), `export default { outputFileTracingRoot: ${JSON.stringify(product)} };\n`);
  const pkg = join(app, "package.json");
  writeFileSync(pkg, readFileSync(pkg, "utf8").replace("next dev", "next dev --turbopack"));
  writeFileSync(
    join(app, "components", "Counter.tsx"),
    `"use client";\nimport { useState } from "react";\n\nexport function Counter() {\n  const [n, setN] = useState(0);\n  return <button onClick={() => setN(n + 1)}>Count {n}</button>;\n}\n`,
  );
  // Data in the same chunk as the page, below it: a place read through an old chunk map is in here.
  writeFileSync(join(app, "app", "data.ts"), `export const lines = [\n${'  "one",\n'.repeat(60)}];\n`);
  writeFileSync(
    join(app, "app", "page.tsx"),
    `import { Counter } from "../components/Counter";\nimport { lines } from "./data";\n\nexport default function HomePage() {\n  return (\n    <section>\n      <h1>Home</h1>\n      <p>Overdue: three</p>\n      <Counter />\n      <small>{lines.length}</small>\n    </section>\n  );\n}\n`,
  );
  git(app, "add", "-A");
  git(app, "commit", "-qm", "a client component", "--no-gpg-sign");
  seedWorkspace(app);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = await openDesign(started.url);
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

const doc = (page: Page) => page.locator('[data-frame="s1"] iframe.ed-app').contentFrame();
const source = (file: string) => readFileSync(join(designDir(app), file), "utf8");
const writtenIn = (el: Locator, file: RegExp) => expect(el).toHaveAttribute("data-inspa-src", file, { timeout: 60_000 });

async function retype(page: Page, el: Locator, words: string, position?: { x: number; y: number }) {
  await el.dblclick(position ? { position } : {});
  await expect(doc(page).locator("[contenteditable]")).toHaveCount(1, { timeout: 20_000 });
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type(words);
  await page.keyboard.press("Enter");
}

test("server and client components are edited one change after another", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("inspa.editor.welcomed", "1"));
  const openHome = async () => {
    await page.goto(baseUrl);
    // The Pages panel stays open over a reload, and its button would close it.
    if ((await page.getByTestId("rail-screens").getAttribute("aria-expanded")) !== "true") await page.getByTestId("rail-screens").click();
    await page.locator('[data-testid="screens-row"]').first().dblclick();
  };
  const heading = doc(page).getByRole("heading", { level: 1 });
  const button = doc(page).getByRole("button", { name: /^Count/ });
  await openHome();
  await writtenIn(heading, /^app\/page\.tsx:7:/);
  await writtenIn(button, /^components\/Counter\.tsx:6:/);

  // This page has no background: the picture of how it was, under it, must not show through.
  await expect(page.locator('[data-frame="s1"] iframe.ed-app')).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await page.keyboard.press("e");
  // The words make the file longer or shorter, so everything after them moves in the chunk.
  for (const words of ["A much longer heading than the page had before it was changed", "Short"]) {
    await retype(page, heading, words);
    await expect.poll(() => source("app/page.tsx"), { timeout: 30_000 }).toContain(`<h1>${words}</h1>`);
    await expect(heading).toHaveText(words, { timeout: 30_000 });
    await writtenIn(heading, /^app\/page\.tsx:7:/);
    await writtenIn(doc(page).locator("section > p"), /^app\/page\.tsx:8:/);
    await writtenIn(button, /^components\/Counter\.tsx:6:/);
  }
  // Between the heading's name and its bar, which sit over the middle and the start of the line below it.
  await retype(page, doc(page).locator("section > p"), "Overdue: two", { x: 90, y: 4 });
  await expect.poll(() => source("app/page.tsx"), { timeout: 30_000 }).toContain("<p>Overdue: two</p>");
  await expect(doc(page).locator("section > p")).toHaveText("Overdue: two", { timeout: 30_000 });
  // Nothing says that the page is on its way once it is there.
  await expect(page.getByTestId("editor-frame-coming")).toHaveCount(0);
  expect(git(app, "status", "--short")).toBe("");

  // A second design starts from the app, and an edit in it leaves the first design as it was.
  const first = designDir(app);
  await openDesign(baseUrl, "Second");
  await openHome();
  await expect(heading).toHaveText("Home", { timeout: 60_000 });
  await writtenIn(heading, /^app\/page\.tsx:7:/);
  await writtenIn(button, /^components\/Counter\.tsx:6:/);
  await page.keyboard.press("e");
  await retype(page, heading, "Second design");
  await expect.poll(() => source("app/page.tsx"), { timeout: 30_000 }).toContain("<h1>Second design</h1>");
  expect(designDir(app)).not.toBe(first);
  expect(readFileSync(join(first, "app/page.tsx"), "utf8")).toContain("<h1>Short</h1>");
});
