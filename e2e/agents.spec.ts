// Agents that work beside each other on examples/ledgerly, with the fake agent held: one sent to the background works in
// its own copy while you change the design by hand and send another message; each change lands as its own step, and the
// list in the chat panel says what every agent in another chat is doing.
import type { ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { fakeHold, type FakeHold } from "./fake-hold";
import { designDir, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const CSS = "src/components/Button.css";
const TABLE = "src/billing/InvoiceTable.tsx";

let app = "";
let inspa: ChildProcess | undefined;
let hold: FakeHold | undefined;

test.use({ actionTimeout: 20_000 });
test.beforeEach(async ({ page }) => {
  test.setTimeout(240_000);
  app = makeDemoCopy(".e2e-agents-");
  seedWorkspace(app, {
    schemaVersion: 2,
    screens: [{ id: "s1", route: "/invoices", label: "Invoices", viewport: "custom", x: 0, y: 0, w: 900, h: 640 }],
    sections: [],
    flows: [],
  });
  hold = fakeHold(app);
  const started = await startInspa(app, hold.env);
  inspa = started.child;
  await page.addInitScript(() => localStorage.setItem("inspa.editor.welcomed", "1"));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", started.url).toString());
  await expect(page.locator(`[data-frame="s1"] iframe.ed-app`)).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
});
test.afterEach(async () => {
  if (inspa) await killTree(inspa);
  hold?.remove();
  if (app) await removeDir(app);
});

const source = (file: string) => readFileSync(join(designDir(app), file), "utf8");
const entry = (page: Page, said: string) => page.getByTestId("chat-entry").filter({ hasText: said });

async function pick(page: Page, name: string, css: string) {
  const el = page.frameLocator(`[data-frame="s1"] iframe.ed-app`).locator(css, { hasText: name }).first();
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
  await expect(async () => {
    await page.keyboard.press("Escape");
    await page.keyboard.press("e");
    await el.click({ modifiers: ["ControlOrMeta"], timeout: 5000 });
    await expect(page.getByTestId("editor-inspector-name")).toBeVisible({ timeout: 3000 });
  }).toPass({ timeout: 40_000 });
}

async function say(page: Page, text: string) {
  await page.getByTestId("composer-input").click();
  await page.getByTestId("composer-input").fill(text);
  await page.keyboard.press("Enter");
}

async function sendTo(page: Page, where: "app" | "background") {
  await page.getByTestId("composer-input").click();
  await page.getByTestId("composer-where").click();
  await page.getByTestId(`composer-where-${where}`).click();
}

test("an agent in the background works while you edit and chat, and its change lands as its own step", async ({ page }) => {
  hold!.release();
  await pick(page, "Status", "th");
  await say(page, "Make this louder");
  await expect(entry(page, "Make this louder").getByTestId("chat-changes")).toBeVisible({ timeout: 90_000 });
  const before = source(TABLE);

  hold!.hold();
  await pick(page, "Amount", "th");
  await sendTo(page, "background");
  await say(page, "Make the amounts stand out");
  const rows = page.getByTestId("agent-row");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Make the amounts stand out");
  await expect(rows).toHaveAttribute("data-standing", "working");
  // The chat that was open stays, and says nothing of it.
  await expect(entry(page, "Make this louder")).toBeVisible();
  await expect(entry(page, "Make the amounts stand out")).toHaveCount(0);

  // A change by hand isn't held up by it.
  await pick(page, "New invoice", "button");
  await page.getByTestId("editor-design-weight-700").click();
  await expect.poll(() => /\.button-new-invoice \{[^}]*font-weight: 700/.test(source(CSS)), { timeout: 30_000 }).toBe(true);
  expect(source(TABLE)).toBe(before);

  // Nor is the next message in this chat.
  await pick(page, "Awaiting payment", "span");
  await sendTo(page, "app");
  await say(page, "Make this one calmer");
  await expect(entry(page, "Make this one calmer")).toHaveAttribute("data-status", "working");
  await expect(rows).toHaveCount(1);

  hold!.release();
  await expect(entry(page, "Make this one calmer").getByTestId("chat-changes")).toBeVisible({ timeout: 90_000 });
  await expect(rows).toHaveAttribute("data-standing", "done", { timeout: 60_000 });
  expect(source(TABLE)).not.toBe(before);
  expect(source(CSS)).toMatch(/font-weight: 700/);

  // Its chat has the whole story, and Undo there takes back only its change.
  await rows.getByRole("button").first().click();
  const told = entry(page, "Make the amounts stand out");
  await expect(told.getByTestId("chat-changes")).toBeVisible();
  await expect(rows).toHaveCount(0);
  await told.getByTestId("chat-undo").click();
  await expect.poll(() => source(TABLE), { timeout: 30_000 }).toBe(before);
  expect(source(CSS)).toMatch(/font-weight: 700/);
});

test("Stop ends the one agent, and nothing of it lands", async ({ page }) => {
  hold!.release();
  await pick(page, "Status", "th");
  await say(page, "Make this louder");
  await expect(entry(page, "Make this louder").getByTestId("chat-changes")).toBeVisible({ timeout: 90_000 });
  const before = source(TABLE);
  hold!.hold();
  await sendTo(page, "background");
  await pick(page, "Amount", "th");
  await say(page, "Make the amounts stand out");
  await pick(page, "Customer", "th");
  await say(page, "Make the customers stand out");
  const rows = page.getByTestId("agent-row");
  await expect(rows).toHaveCount(2);
  await rows.filter({ hasText: "amounts" }).getByTestId("agent-stop").click();
  await expect(rows).toHaveCount(1, { timeout: 20_000 });
  hold!.release();
  await expect(rows).toHaveAttribute("data-standing", "done", { timeout: 60_000 });
  const after = source(TABLE);
  expect(after).not.toBe(before);
  await rows.getByTestId("agent-dismiss").click();
  await expect(rows).toHaveCount(0);
  await expect(page.getByTestId("agents")).toHaveCount(0);
});
