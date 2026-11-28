// E2E for Tailwind class edits (#732), no agent (and the same edit as a direct write from a typed request, #1373): a throwaway copy of the demo gets Tailwind v4
// (@tailwindcss/vite, theme + utilities without preflight) and a card styled only with
// utilities (e2e/fixtures/tailwind). Select the card → Inspector → Larger padding steps to the
// Tailwind scale (--spacing-5) → Apply → TailwindCard.tsx has `p-5` in place of `p-4` (one line,
// no agent call) → the preview's padding is 20px → History has the step → Undo restores the file.
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, git, killTree, makeDemoCopy, product, readText, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

/** Patch `file` (in the demo copy) by replacing `from` with `to`; fails loudly when the demo changed. */
function patch(file: string, from: string, to: string): void {
  const text = readFileSync(join(app, file), "utf8");
  if (!text.includes(from)) throw new Error(`${file} no longer contains ${JSON.stringify(from)}: update e2e/tailwind.spec.ts`);
  writeFileSync(join(app, file), text.replace(from, to));
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-tailwind-");
  const fixture = join(product, "e2e", "fixtures", "tailwind", "src");
  copyFileSync(join(fixture, "tailwind.css"), join(app, "src", "tailwind.css"));
  copyFileSync(join(fixture, "TailwindCard.tsx"), join(app, "src", "TailwindCard.tsx"));
  patch("vite.config.ts", 'import react from "@vitejs/plugin-react";', 'import react from "@vitejs/plugin-react";\nimport tailwindcss from "@tailwindcss/vite";');
  patch("vite.config.ts", "plugins: [react(), ", "plugins: [tailwindcss(), react(), ");
  patch("src/main.tsx", 'import "./tokens.css";', 'import "./tokens.css";\nimport "./tailwind.css";');
  patch("src/App.tsx", 'import "./App.css";', 'import "./App.css";\nimport { TailwindCard } from "./TailwindCard.js";');
  patch("src/App.tsx", '<main className="app__main">', '<main className="app__main">\n        <TailwindCard />');
  git(app, "add", "-A");
  git(app, "commit", "-q", "-m", "tailwind fixture", "--no-gpg-sign");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("Tailwind card → Larger padding → Apply writes p-5, no agent → preview 20px → Undo", async ({ page }) => {
  test.setTimeout(150_000);
  const file = join(app, "src", "TailwindCard.tsx");
  const original = readFileSync(file, "utf8");
  const frame = page.frameLocator('iframe[title="Your app"]');
  const card = frame.getByText("Tailwind card");
  const panel = page.getByRole("complementary", { name: "Inspector" });
  const padding = () => card.evaluate((el) => getComputedStyle(el).paddingTop);
  const agentCalls: string[] = [];
  page.on("request", (req) => {
    if (/\/api\/(edit|variants)$/.test(new URL(req.url()).pathname) && req.method() === "POST") agentCalls.push(req.url());
  });

  await test.step("the card renders with Tailwind's p-4 and the Inspector shows the scale", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(card).toBeVisible({ timeout: 30_000 }));
    await expect.poll(padding, { timeout: 20_000 }).toBe("16px");
    await page.getByRole("tab", { name: "Design" }).click();
    await expect(async () => {
      await card.click();
      await expect(panel.getByRole("button", { name: "Larger padding" })).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 30_000 });
  });

  await test.step("Larger padding steps to --spacing-5 and previews 20px", async () => {
    await panel.getByRole("button", { name: "Larger padding" }).click();
    await expect(panel.getByLabel("Padding", { exact: true })).toHaveValue("var(--spacing-5, 20px)");
    await expect.poll(padding).toBe("20px");
    expect(git(app, "status", "--porcelain")).toBe("");
  });

  await test.step("Apply → the className has p-5, one line, no agent", async () => {
    await panel.getByRole("button", { name: "Apply styles" }).click();
    await expect(page.getByRole("status").first()).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    await expect(page.getByRole("status").first()).toContainText("p-4 → p-5");
    const edited = readFileSync(file, "utf8");
    expect(edited).toBe(original.replace('className="p-4 rounded-md bg-blue-600 text-white"', 'className="p-5 rounded-md bg-blue-600 text-white"'));
    expect(agentCalls).toEqual([]);
    // Hot reload: the class is on the element and Tailwind generated it.
    await expect(card).not.toHaveAttribute("data-inspa-preview", { timeout: 10_000 });
    await expectInApp(page, () => expect(card).toHaveClass(/\bp-5\b/, { timeout: 20_000 }), 75_000);
    await expect.poll(padding, { timeout: 20_000 }).toBe("20px");
    await page.getByRole("tab", { name: "Changes" }).click();
    await expect(page.getByTestId("history-step-1")).toContainText("p-4 → p-5");
  });

  await test.step("Undo → the file is back", async () => {
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(original);
    await expectInApp(page, () => expect.poll(padding, { timeout: 20_000 }).toBe("16px"), 75_000);
  });

  // Direct write (#1373): the same class edit from a typed request, previewed in the composer first.
  await test.step('typing "more padding" writes p-5 as a direct write, no agent', async () => {
    const composer = page.getByLabel("Describe the change");
    await expect(async () => {
      await card.click();
      await expect(composer).toBeEnabled({ timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    await composer.fill("more padding");
    await expect(page.getByTestId("direct-chip")).toContainText("→ spacing-5", { timeout: 30_000 }); // from 16px, as Larger padding steps
    await composer.press("Enter");
    await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(original.replace('className="p-4 rounded-md bg-blue-600 text-white"', 'className="p-5 rounded-md bg-blue-600 text-white"'));
    expect(agentCalls).toEqual([]);
    await expect(page.getByTestId("history-direct-1")).toHaveText("Direct write", { timeout: 30_000 });
    await expect(page.getByTestId("history-step-1")).toContainText("more padding");
  });
});
