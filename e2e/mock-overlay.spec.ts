// Playwright project `mock-overlay` (derived from this file, see e2e/projects.mjs): Mock overlay (#485): upload a PNG → over the app at 50% → Shift+arrow nudge → click through selects the column header → per route; starts `inspa` itself
//
// E2E for the Mock overlay (#485): upload a PNG reference → it's drawn over the live app at 50% →
// Shift+arrow nudges it 10px → a click through it still selects the element underneath (the layer
// has pointer-events: none) → another page has no mock, and coming back shows it again. Nothing is
// written to the repo.
//
// Runs against a throwaway copy of examples/ledgerly (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { expect, test } from "@playwright/test";
import { APP_FRAME, expectInApp, git, killTree, makeDemoCopy, openPanel, removeDir, startInspa, menuClick } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

/** A w×h solid-colour RGB PNG, built by hand (no image library needed). */
function png(w: number, h: number, rgb: [number, number, number]): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3).map((_, i) => rgb[i % 3]!)]);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-mock-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("upload a PNG → overlay at 50% → nudge → click through it selects the element; per route", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto(inspaUrl);
  const frame = page.frameLocator(APP_FRAME);
  const heading = frame.getByRole("columnheader", { name: "Customer" });
  await expectInApp(page, () => expect(heading).toBeVisible({ timeout: 30_000 }));

  await test.step("turn the Mock overlay on and upload a PNG", async () => {
    await menuClick(page.getByTestId("mock-overlay-toggle"));
    await expect(page.getByTestId("mock-bar")).toContainText("Mock for /invoices: paste, drop or");
    await page.getByTestId("mock-file").setInputFiles({ name: "invoices-mock.png", mimeType: "image/png", buffer: png(1200, 800, [255, 0, 128]) });
    await expect(page.getByTestId("mock-layer")).toBeVisible();
    await expect(page.getByTestId("mock-layer")).toHaveCSS("opacity", "0.5");
    await expect(page.getByTestId("mock-layer")).toHaveCSS("pointer-events", "none");
    await expect(page.getByTestId("mock-bar")).toContainText("invoices-mock.png");
  });

  await test.step("Shift+→ and ↓ nudge it 10px / 1px while the bar has focus", async () => {
    await page.getByRole("button", { name: "Difference" }).focus();
    await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("ArrowDown");
    await expect(page.getByTestId("mock-offset")).toContainText("x 10, y 1");
    await expect(page.getByTestId("mock-img")).toHaveCSS("transform", /matrix\(1, 0, 0, 1, 10, 1\)/);
  });

  await test.step("a click on the app through the mock selects the element under it", async () => {
    await expect(async () => {
      const box = await heading.boundingBox();
      expect(box).not.toBeNull();
      // The mock covers this point (it's 1200×800 at the frame's top left).
      const hit = await page.evaluate(
        ({ x, y }) => (document.elementFromPoint(x, y) as HTMLElement | null)?.tagName,
        { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 },
      );
      expect(hit).toBe("IFRAME");
      await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
      await expect(page.getByTestId("selection-chip")).toContainText("InvoiceTable.tsx", { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
  });

  await test.step("another page has no mock; back on this one it's there again", async () => {
    await openPanel(page, "pages");
    await page.getByTestId("page-/settings").click();
    await expectInApp(page, () => expect(frame.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible({ timeout: 15_000 }), 60_000);
    await expect(page.getByTestId("mock-layer")).toHaveCount(0);
    await expect(page.getByTestId("mock-bar")).toContainText("Mock for /settings");
    await page.getByTestId("page-/invoices").click();
    await expectInApp(page, () => expect(heading).toBeVisible({ timeout: 15_000 }), 60_000);
    await expect(page.getByTestId("mock-layer")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("mock-offset")).toContainText("x 10, y 1");
  });

  await test.step("nothing was written to the repo", async () => {
    expect(git(app, "status", "--porcelain")).toBe("");
  });
});
