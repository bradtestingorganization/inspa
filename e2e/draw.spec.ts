// E2E for Draw on the page (#734): ⌘K "Draw on the page" → Box tool → drag a box around the
// Customer header on the live screen (nothing selected) → Esc → type a prompt → Apply. The request
// carries the mark with the header's source location and an annotated screenshot; the fake agent's
// edit context (the /api/edit NDJSON "context" event) lists the mark with that file and line; the
// marks clear after send and the thread entry keeps the annotated screenshot.
//
// Runs against a throwaway copy of examples/invoices (see helpers.ts), never the checked-in demo.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { APP_FRAME, expectInApp, killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-draw-");
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

interface DrawnMark {
  n: number;
  kind: string;
  src?: string;
  component?: string;
}

test("draw a box around the Customer header → the agent gets the marked element's source location and an annotated screenshot", async ({ page }) => {
  test.setTimeout(180_000);
  const app = page.frameLocator(APP_FRAME);
  const header = app.getByRole("columnheader", { name: "Customer" });
  await page.goto(inspaUrl);
  await expectInApp(page, () => expect(header).toBeVisible({ timeout: 30_000 }));

  await test.step("⌘K → Draw on the page → Box → drag around the header", async () => {
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByTestId("command-palette");
    await expect(palette).toBeVisible();
    await page.keyboard.type("Draw on the page");
    await expect(palette.getByRole("option", { selected: true })).toContainText("Draw on the page");
    await page.keyboard.press("Enter");
    const bar = page.getByTestId("draw-bar");
    await expect(bar).toBeVisible();
    await bar.getByRole("button", { name: "Box" }).click();
    const box = await header.boundingBox();
    expect(box, "the header's box on the page").toBeTruthy();
    await page.mouse.move(box!.x - 6, box!.y - 6);
    await page.mouse.down();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2, { steps: 4 });
    await page.mouse.move(box!.x + box!.width + 6, box!.y + box!.height + 6, { steps: 4 });
    await page.mouse.up();
    await expect(page.getByTestId("draw-layer")).toHaveAttribute("data-marks", "1");
    await expect(page.getByTestId("draw-chip")).toContainText("1 mark on <InvoiceTable>", { timeout: 10_000 });
    // Esc leaves the tool; the mark stays on the screen until the prompt is sent.
    await page.keyboard.press("Escape");
    await expect(bar).toBeHidden();
    await expect(page.getByTestId("draw-layer")).toHaveAttribute("data-marks", "1");
  });

  let request: { selection?: { src?: string }; marks?: DrawnMark[]; images?: Array<{ mediaType?: string; data?: string; name?: string }> } = {};
  let editBody = "";
  await page.route("**/api/edit", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    request = JSON.parse(route.request().postData() ?? "{}");
    const response = await route.fetch();
    editBody = await response.text();
    await route.fulfill({ response, body: editBody });
  });

  await test.step("prompt → Apply, with nothing selected", async () => {
    const input = page.getByLabel("Describe the change");
    await expect(input).toBeEnabled();
    await input.fill("make this one stand out");
    await page.getByRole("button", { name: "Apply" }).click();
    await expect(page.getByRole("status")).toHaveAttribute("data-state", "done", { timeout: 60_000 });
  });

  await test.step("the request: the mark with its element, and the annotated screenshot", async () => {
    expect(request.selection?.src).toMatch(/src\/billing\/InvoiceTable\.tsx:\d+/);
    expect(request.marks).toEqual([expect.objectContaining({ n: 1, kind: "box", component: "InvoiceTable", src: expect.stringMatching(/src\/billing\/InvoiceTable\.tsx:\d+:\d+/) })]);
    expect(request.images).toHaveLength(1);
    expect(request.images![0]).toMatchObject({ mediaType: "image/png", name: "drawing.png" });
    expect(request.images![0]!.data!.length).toBeGreaterThan(1000);
  });

  await test.step("the agent context lists the mark with the header's source location", async () => {
    const events = editBody
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as { type: string; summary?: string; context?: { marks?: DrawnMark[] } });
    const ctx = events.find((e) => e.type === "context");
    expect(ctx, "a context event in the edit stream").toBeTruthy();
    expect(ctx!.summary).toContain("1 drawn mark");
    expect(ctx!.context?.marks).toEqual([expect.objectContaining({ n: 1, kind: "box", src: request.marks![0]!.src })]);
  });

  await test.step("the marks clear after send; the thread entry keeps the annotated screenshot", async () => {
    await expect(page.getByTestId("draw-layer")).toHaveCount(0);
    await expect(page.getByTestId("draw-chip")).toHaveCount(0);
    await expect(page.getByTestId("thread-entry").first().getByTestId("thread-images").locator("img")).toHaveCount(1);
  });
});
