// The person's own skill on examples/ledgerly: written on the page that lists libraries and skills, used in the message
// box, taken back with Undo. Finding one on skills.sh needs the network, so packages/cli/src/skills-api.test.ts has that.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;

test.use({ actionTimeout: 20_000 });
test.afterEach(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

test("a skill of your own is written, used in the chat, and undone", async ({ page }) => {
  test.setTimeout(180_000);
  app = makeDemoCopy(".e2e-skills-");
  const started = await startInspa(app);
  inspa = started.child;
  await page.addInitScript(() => localStorage.setItem("inspa.editor.welcomed", "1"));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", started.url).toString());
  await expect(page.getByTestId("editor-frame").first()).toBeVisible({ timeout: 60_000 });

  await page.getByTestId("editor-mark").click();
  await page.getByTestId("editor-menu-extras").click();
  await expect(page.getByTestId("extras-library-own")).toContainText("For new screens");
  await page.getByTestId("extras-write-skill").click();
  await page.getByLabel("Name").fill("Our voice");
  await page.getByLabel("When to use it").fill("For words on a page");
  await page.getByLabel("What your agent should do").fill("Write like a neighbour.");
  await page.getByTestId("skill-form").getByRole("button", { name: "Add skill" }).click();
  const skills = page.getByTestId("extras-skills");
  await expect(skills).toContainText("For words on a page");
  const file = () => join(designDir(app), ".claude/skills/our-voice/SKILL.md");
  expect(readFileSync(file(), "utf8")).toContain("Write like a neighbour.");

  await skills.getByRole("button", { name: "Use Our voice in the chat" }).click();
  await expect(page.getByTestId("composer-skill")).toContainText("Our voice");
  await page.getByTestId("composer-input").press("Backspace");
  await page.getByTestId("composer-input").fill("/");
  await expect(page.getByTestId("composer-row-command-Our voice")).toBeVisible();
  await page.getByTestId("composer-input").fill("");

  await page.getByTestId("composer-input").blur();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => existsSync(file())).toBe(false);
  await page.getByTestId("composer-input").fill("/");
  await expect(page.getByTestId("composer-row-command-go-to")).toBeVisible();
  await expect(page.getByTestId("composer-row-command-Our voice")).toHaveCount(0);
});
