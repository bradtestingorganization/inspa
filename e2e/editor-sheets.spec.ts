// Settings and LLM connectors, over the canvas: the shortcut opens Settings with focus inside and Esc gives it back; the
// theme and the start command are kept; LLM connectors says what the machine has without signing in or starting anything.
import type { ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let app = "";
let config = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-sheets-");
  config = mkdtempSync(join(tmpdir(), "inspa-e2e-editor-sheets-"));
  const started = await startInspa(app, { INSPA_CONFIG_DIR: config });
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  if (config) await removeDir(config);
});

for (const theme of ["Light", "Dark"] as const) {
  test(`Settings and LLM connectors, ${theme}`, async ({ page }) => {
    const signIns: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "POST" && r.url().includes("sign-in")) signIns.push(r.url());
    });
    const serious = async (testId: string) =>
      (await new AxeBuilder({ page }).include(`[data-testid="${testId}"]`).analyze()).violations
        .filter((v) => v.impact === "serious" || v.impact === "critical")
        .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(baseUrl);
    const opener = page.getByTestId("editor-project");
    await expect(opener).toBeVisible({ timeout: 30_000 });
    await opener.focus();
    await page.keyboard.press("ControlOrMeta+Comma");
    const settings = page.getByTestId("settings");
    await expect(settings).toBeVisible();
    expect(await settings.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    await expect(settings.getByLabel("Start command")).toHaveValue("dev");
    await settings.getByRole("group", { name: "Theme" }).getByRole("button", { name: theme }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme.toLowerCase());
    expect(await serious("settings")).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
    await expect(opener).toBeFocused();
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme.toLowerCase());

    await page.keyboard.press("ControlOrMeta+Comma");
    await settings.getByRole("button", { name: "Set up" }).click();
    const agents = page.getByTestId("agents");
    await expect(agents).toContainText("Claude Code");
    await expect(agents).toContainText("GitHub");
    expect(await serious("agents")).toEqual([]);
    expect(signIns).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(agents).toHaveCount(0);

    // What the Inspa menu opens is a window over the canvas, never a page of its own.
    for (const [item, window] of [
      ["agents", "LLM connectors"],
      ["extras", "Skills and MCP servers"],
      ["settings", "Settings"],
      ["shortcuts", "Keyboard shortcuts"],
      ["help", "Help"],
    ] as const) {
      await page.getByTestId("editor-mark").click();
      await page.getByTestId(`editor-menu-${item}`).click();
      const dialog = page.getByRole("dialog", { name: window });
      await expect(dialog).toBeVisible();
      expect((await dialog.boundingBox())!.width).toBeLessThan(1000);
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
    }
  });
}
