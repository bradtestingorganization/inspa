// A project's context from Home: a note, a screen recording with pictures of it for the agent, and a copy of one piece in
// Inspa Cloud (a stand-in, fake-cloud.ts), which gets nothing that wasn't picked. The editor lists the same.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { type FakeCloud, startFakeCloud } from "./fake-cloud.ts";
import { makeDemoCopy, removeDir } from "./helpers";
import { startLauncher, tabInFront, type E2eLauncher } from "./launcher-helpers.js";

let launcher: E2eLauncher | undefined;
let cloud: FakeCloud | undefined;
let project = "";

test.beforeAll(async () => {
  cloud = await startFakeCloud();
  project = makeDemoCopy(".e2e-home-context-");
  launcher = await startLauncher({ project, env: { INSPA_CLOUD_URL: cloud.url } });
});
test.afterAll(async () => {
  await launcher?.close();
  cloud?.close();
  if (project) await removeDir(project);
});

/** A second of a screen recording, as a browser makes one. */
const recording = async (page: Page) =>
  Buffer.from(
    await page.evaluate(async () => {
      const canvas = Object.assign(document.createElement("canvas"), { width: 640, height: 360 });
      const ctx = canvas.getContext("2d")!;
      const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: "video/webm" });
      const parts: Blob[] = [];
      recorder.ondataavailable = (e) => parts.push(e.data);
      const done = new Promise((r) => (recorder.onstop = r));
      recorder.start();
      for (let i = 0; i < 30; i++) {
        ctx.fillStyle = `hsl(${i * 12} 70% 50%)`;
        ctx.fillRect(0, 0, 640, 360);
        await new Promise((r) => requestAnimationFrame(r));
      }
      recorder.stop();
      await done;
      const bytes = new Uint8Array(await new Blob(parts).arrayBuffer());
      return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));
    }),
    "base64",
  );

test("a project's context is added, read and kept in Inspa Cloud from Home", async ({ page, context }) => {
  test.setTimeout(240_000);
  await page.goto(launcher!.url);
  await page.getByTestId("home-context").click();
  const dialog = page.getByTestId("project-context");
  const item = (title: string) => dialog.getByTestId("context-item").filter({ hasText: title });
  const menu = async (title: string, action: string) => {
    await item(title).getByTestId("context-more").click();
    await page.getByRole("menuitem", { name: action }).click();
  };
  await expect(dialog).toContainText("Nothing saved yet");
  await dialog.getByRole("button", { name: "Write a note" }).click();
  await dialog.getByLabel("Name").fill("Brief");
  await dialog.getByLabel("Text", { exact: true }).fill("Overdue invoices come first.");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(item("Brief")).toBeVisible();

  await page.getByTestId("context-files").setInputFiles({ name: "Walk through.webm", mimeType: "video/webm", buffer: await recording(page) });
  await expect(item("Walk through")).toContainText("Video", { timeout: 30_000 });
  await expect(item("Walk through")).not.toContainText("can't see");
  const kept = () => readdirSync(join(project, ".inspa/context")).sort();
  expect(kept()).toEqual(["Brief.md", "Walk through.webm", "Walk through.webm.frames.jpg"]);
  expect([...readFileSync(join(project, ".inspa/context/Walk through.webm.frames.jpg")).subarray(0, 2)]).toEqual([0xff, 0xd8]);
  await item("Walk through").getByRole("button").first().click();
  await expect.poll(() => dialog.locator("video").evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(0);
  await page.keyboard.press("Escape");

  // Signed out, keeping one asks for a sign-in first, and then goes on by itself.
  await context.route("**/allow", (route) => route.fulfill({ contentType: "text/html", body: "Allow?" }));
  await menu("Brief", "Keep in Inspa Cloud");
  await expect(dialog.getByTestId("context-sign-in")).toContainText("Only you can see it");
  const axe = await new AxeBuilder({ page }).include("[data-testid=project-context]").analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);
  const allow = page.waitForEvent("popup");
  await dialog.getByRole("button", { name: "Sign in" }).click();
  await (await allow).close();
  cloud!.allowed = true;
  await expect(item("Brief")).toHaveAttribute("data-cloud", "same", { timeout: 20_000 });
  expect([...cloud!.context.keys()]).toEqual(["Brief.md"]);
  await expect(dialog.getByTestId("context-cloud-room")).toContainText("of 100 MB in Inspa Cloud");

  await menu("Brief", "Edit");
  await dialog.getByLabel("Text", { exact: true }).fill("Overdue invoices come first, then drafts.");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(item("Brief")).toHaveAttribute("data-cloud", "newer");
  await menu("Brief", "Update the copy in Inspa Cloud");
  await expect(item("Brief")).toHaveAttribute("data-cloud", "same");

  // Removed here, the copy there is still offered.
  await menu("Brief", "Remove");
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(item("Brief")).toHaveCount(0);
  await dialog.getByTestId("context-away").getByTestId("context-more").click();
  await page.getByRole("menuitem", { name: "Bring to this computer" }).click();
  await expect(item("Brief")).toBeVisible();
  expect(readFileSync(join(project, ".inspa/context/Brief.md"), "utf8")).toContain("then drafts");
  expect(existsSync(join(project, ".inspa/uploads"))).toBe(false);
  await dialog.getByRole("button", { name: "Done" }).click();

  await page.getByTestId("home-original").click();
  const editor = tabInFront(page).contentFrame();
  await expect(editor.getByTestId("editor-frame").first()).toBeVisible({ timeout: 180_000 });
  await editor.getByTestId("rail-context").click();
  const pieces = editor.getByTestId("context-item");
  await expect(pieces).toHaveCount(2);
  await expect(pieces.filter({ hasText: "Brief" })).toHaveAttribute("data-cloud", "same");

  // What is added on Home while the project stays open is there on the way back.
  await page.getByTestId("tab-home").click();
  await page.getByTestId("home-context").click();
  await dialog.getByRole("button", { name: "Write a note" }).click();
  await dialog.getByLabel("Name", { exact: true }).fill("Tone");
  await dialog.getByLabel("Text", { exact: true }).fill("Friendly.");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(item("Tone")).toBeVisible();
  await dialog.getByRole("button", { name: "Done" }).click();
  await page.getByTestId("tab").click();
  await expect(pieces).toHaveCount(3);
});
