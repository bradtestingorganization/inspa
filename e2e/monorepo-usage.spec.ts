// Playwright project `monorepo-usage` (derived from this file, see e2e/projects.mjs): the spec makes its own
// pnpm workspace and starts its own `inspa` in the workspace's app, with the fake agent.
//
// E2E for #1611, the reviewer's reproduction: a pnpm workspace whose app (apps/web) uses `Button` from the
// sibling package packages/ui, opened with no Inspa plugin. The button's element is written outside the
// app's folder, so it has no source of its own in the project.
// - Pointing at it shows the USAGE: `Button, used in src/App.tsx:<line>`, never the <main> around it.
// - A click selects it: the chip says the same, and a note says the component is in a sibling package.
// - "make this blue" with the fake agent edits the `<Button>` line in src/App.tsx. src/main.tsx (where the
//   edit used to land, on `<App />`) and the shared package are untouched.
// - An element that has its own source (the heading) is selected as itself, as before.
//
// The workspace is written to examples/.e2e-monorepo-<random>/ (gitignored), so its modules resolve react and
// vite from this repo's node_modules; the app's link to the sibling package is the symlink pnpm would make.
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, git, killTree, product, removeDir, seedWorkspace, selectInApp, startInspa } from "./helpers";

const FILES: Record<string, string> = {
  "pnpm-workspace.yaml": `packages:\n  - "apps/*"\n  - "packages/*"\n`,
  "package.json": `${JSON.stringify({ name: "e2e-monorepo", private: true }, null, 2)}\n`,
  ".gitignore": "node_modules\n.inspa\n",
  "packages/ui/package.json": `${JSON.stringify({ name: "@acme/ui", version: "0.0.0", private: true, type: "module", exports: { ".": "./src/index.ts" } }, null, 2)}\n`,
  "packages/ui/src/index.ts": `export { Button } from "./Button";\n`,
  "packages/ui/src/Button.tsx": [
    `import type { ReactNode } from "react";`,
    ``,
    `export function Button({ children }: { children: ReactNode }) {`,
    `  return (`,
    `    <button type="button" className="button">`,
    `      {children}`,
    `    </button>`,
    `  );`,
    `}`,
    ``,
  ].join("\n"),
  "apps/web/package.json": `${JSON.stringify({ name: "e2e-monorepo-web", private: true, type: "module", scripts: { dev: "vite" }, dependencies: { "@acme/ui": "workspace:*" } }, null, 2)}\n`,
  "apps/web/vite.config.ts": `import react from "@vitejs/plugin-react";\nimport { defineConfig } from "vite";\n\nexport default defineConfig({ plugins: [react()] });\n`,
  "apps/web/index.html": `<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="utf-8" />\n    <title>Web</title>\n  </head>\n  <body>\n    <div id="root"></div>\n    <script type="module" src="/src/main.tsx"></script>\n  </body>\n</html>\n`,
  "apps/web/src/main.tsx": `import { createRoot } from "react-dom/client";\nimport { App } from "./App";\n\ncreateRoot(document.getElementById("root")!).render(<App />);\n`,
  "apps/web/src/App.tsx": [
    `import { Button } from "@acme/ui";`,
    ``,
    `export function App() {`,
    `  return (`,
    `    <main style={{ padding: 40 }}>`,
    `      <h1>Web</h1>`,
    `      <p>Uses a shared button.</p>`,
    `      <Button>Save</Button>`,
    `    </main>`,
    `  );`,
    `}`,
    ``,
  ].join("\n"),
};

/** The 1-based line of `needle` in one of the workspace's files. */
function lineOf(file: string, needle: string): number {
  const line = FILES[file]!.split("\n").findIndex((l) => l.includes(needle));
  expect(line, `${needle} in ${file}`).toBeGreaterThanOrEqual(0);
  return line + 1;
}

let tmp = "";
let appDir = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = mkdtempSync(join(product, "examples", ".e2e-monorepo-"));
  for (const [file, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(tmp, file)), { recursive: true });
    writeFileSync(join(tmp, file), text);
  }
  appDir = join(tmp, "apps", "web");
  // What `pnpm install` leaves in the app: node_modules/@acme/ui is a link to the sibling package.
  mkdirSync(join(appDir, "node_modules", "@acme"), { recursive: true });
  symlinkSync(join(tmp, "packages", "ui"), join(appDir, "node_modules", "@acme", "ui"), "junction");
  git(tmp, "init", "-q", "-b", "main");
  git(tmp, "add", "-A");
  git(tmp, "commit", "-q", "-m", "baseline", "--no-gpg-sign");
  seedWorkspace(appDir);
  const started = await startInspa(appDir);
  inspa = started.child;
  expect(started.log(), "the app has no Inspa plugin, so it opens through the proxy").toContain("through the Inspa proxy");
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

test("a shared button from a sibling package: hover and chip name its usage, and the edit lands on the <Button> line", async ({ page }) => {
  test.setTimeout(180_000);
  const usageLine = lineOf("apps/web/src/App.tsx", "<Button>Save</Button>");
  const usage = `Button, used in src/App.tsx:${usageLine}`;

  await page.goto(inspaUrl);
  const app = page.frameLocator('iframe[title="Your app"]');
  const button = app.getByRole("button", { name: "Save" });
  await expectInApp(page, () => expect(button).toBeVisible({ timeout: 30_000 }));

  await test.step("the page: the button's stamp is its usage, not a source outside the project", async () => {
    await expect(button).toHaveAttribute("data-inspa-usage-of", "Button", { timeout: 30_000 });
    expect(await button.getAttribute("data-inspa-src")).toMatch(new RegExp(`^src/App\\.tsx:${usageLine}:\\d+$`));
    expect(await app.locator("main").getAttribute("data-inspa-src")).toMatch(/^src\/App\.tsx:\d+:\d+$/);
  });

  await test.step("pointing at it shows the usage, not the <main> around it", async () => {
    const hoverLabel = app.locator('[data-inspa-overlay="label"]').first();
    await expect(async () => {
      await button.hover();
      await expect(hoverLabel).toHaveText(usage, { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
  });

  await test.step("a click selects it: the chip and the note say what it is", async () => {
    await selectInApp(page, button, usage);
    const chip = page.getByTestId("selection-chip");
    await expect(chip).not.toContainText("main.tsx");
    await expect(chip).not.toContainText("<App>");
    const note = page.getByTestId("usage-note");
    await expect(note).toContainText("../../packages/ui/src/Button.tsx");
    await expect(note).toContainText("sibling package");
    await expect(note).toContainText(`edits this use in src/App.tsx:${usageLine}`);
    // There is no "the component" to choose: its definition is not in this project.
    await expect(page.getByTestId("scope-choice")).toHaveCount(0);
  });

  await test.step("the prompt edits the <Button> usage line, and nothing else", async () => {
    await page.getByLabel("Describe the change").fill("make this blue");
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(page.getByRole("status")).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    await expect(page.getByTestId("edit-result")).toContainText("src/App.tsx");
    const after = readFileSync(join(appDir, "src", "App.tsx"), "utf8").split("\n");
    const before = FILES["apps/web/src/App.tsx"]!.split("\n");
    expect(after[usageLine - 1]).toMatch(/^\s*<Button data-inspa-edit="[a-z]"[^>]*>Save<\/Button>$/);
    // Every other line of the app is as it was: not <main>, not the heading.
    expect(after.filter((_, i) => i !== usageLine - 1)).toEqual(before.filter((_, i) => i !== usageLine - 1));
    expect(readFileSync(join(appDir, "src", "main.tsx"), "utf8")).toBe(FILES["apps/web/src/main.tsx"]);
    expect(readFileSync(join(tmp, "packages", "ui", "src", "Button.tsx"), "utf8")).toBe(FILES["packages/ui/src/Button.tsx"]);
    expect(git(tmp, "status", "--porcelain").split("\n").map((l) => l.trim())).toEqual(["M apps/web/src/App.tsx"]);
  });

  await test.step("an element with its own source is still selected as itself", async () => {
    const heading = app.getByRole("heading", { name: "Web" });
    await expectInApp(page, () => expect(heading).toBeVisible({ timeout: 30_000 }));
    await selectInApp(page, heading, `<App> src/App.tsx:${lineOf("apps/web/src/App.tsx", "<h1>")}`);
    await expect(page.getByTestId("usage-note")).toHaveCount(0);
  });
});
