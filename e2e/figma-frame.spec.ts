// E2E for "Build from a Figma frame" (#738), with the fake agent and a fixture image (no Figma calls):
// a figma.com link pasted into the prompt shows as an attached frame; with a PNG of the frame attached
// and no Figma MCP server the agent works from the image; once the project's .mcp.json has a Figma
// server, the agent is pointed at it. Both times it gets the demo's component inventory.
import { type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

const LINK = "https://www.figma.com/design/AbC123xyz/Invoices?node-id=12-34";
const FRAME_PNG = readFileSync(fileURLToPath(new URL("./fixtures/figma-frame.png", import.meta.url))).toString("base64");

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(180_000);
  app = makeDemoCopy(".e2e-figma-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

async function selectHeader(page: Page): Promise<void> {
  const frame = page.frameLocator('iframe[title="Your app"]');
  await page.goto(inspaUrl);
  const target = frame.getByRole("columnheader", { name: "Customer" });
  await expectInApp(page, () => expect(target).toBeVisible({ timeout: 30_000 }));
  const chip = page.getByTestId("selection-chip");
  await expect(async () => {
    await target.click();
    await expect(chip).toContainText("<InvoiceTable>", { timeout: 1000 });
  }).toPass({ timeout: 20_000 });
}

async function applyAndReadSummary(page: Page, prompt: string): Promise<string> {
  const entries = page.getByTestId("thread-entry");
  const before = await entries.count();
  const apply = page.getByRole("button", { name: "Apply", exact: true });
  await expect(apply).toBeEnabled();
  await apply.click();
  await expect(entries).toHaveCount(before + 1, { timeout: 20_000 });
  // Changes is one timeline (#1345): a prompt that made a step is the detail of that step's row;
  // one that made none stays in the thread above the rows.
  const entry = page
    .getByTestId("prompt-thread")
    .getByTestId("thread-entry")
    .filter({ hasText: prompt })
    .or(page.locator(".ip-history-step").filter({ hasText: prompt }).getByTestId("thread-entry"));
  await expect(entry).toHaveAttribute("data-status", "done", { timeout: 60_000 });
  // "View more" stays open once opened (per browser session), so open it only when closed.
  const summary = entry.getByTestId("thread-summary");
  // Ink v8: the agent's summary is behind the change's Details.
  const details = page.locator(".ip-history-step").filter({ hasText: prompt }).getByRole("button", { name: "Details" });
  if (await details.isVisible()) await details.click();
  if (!(await summary.isVisible())) await entry.getByText("View more").click();
  return (await summary.textContent()) ?? "";
}

test("Figma link + frame image → the agent builds from the image with the components; with a Figma MCP server it reads the frame there", async ({ page }) => {
  test.setTimeout(180_000);
  await selectHeader(page);
  const input = page.getByLabel("Describe the change");

  // Paste the link: it shows as an attached Figma frame, with a hint to attach an image of it.
  await input.fill(`build this header like ${LINK}`);
  const figma = page.getByTestId("figma-chip");
  await expect(figma).toContainText("Figma frame 12:34");
  await expect(figma).toContainText("attach a PNG");

  // Drop in the fixture PNG of the frame.
  await input.evaluate((el, b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], "frame.png", { type: "image/png" }));
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, FRAME_PNG);
  await expect(page.getByTestId("composer-images").getByRole("img")).toHaveCount(1);
  await expect(figma).not.toContainText("attach a PNG");

  const viaImage = await applyAndReadSummary(page, "build this header like");
  expect(viaImage).toContain("(Figma frame 12:34 via image)");
  expect(viaImage).toMatch(/\(with \d+ components\)/);
  expect(viaImage).toContain("(with 1 reference image)");

  // A project Figma MCP server (as `claude mcp add --scope project` writes it): the agent reads the frame there.
  writeFileSync(join(app, ".mcp.json"), JSON.stringify({ mcpServers: { figma: { type: "http", url: "https://mcp.figma.com/mcp" } } }));
  await input.fill(`now the footer like ${LINK}`);
  const viaMcp = await applyAndReadSummary(page, "now the footer like");
  expect(viaMcp).toContain("(Figma frame 12:34 via MCP server figma)");
  expect(existsSync(join(app, "frame.png"))).toBeFalsy();
});
