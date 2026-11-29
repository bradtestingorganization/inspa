// Playwright project `option-shot` (derived from this file, see e2e/projects.mjs): Option screenshots (#331): ×3 options Ready on Invoices → `GET /api/canvas/shot?option=<id>` is a PNG of that option's own dev server (not the main app's), cached with an ETag (304 on If-None-Match), and 404 for an option not in the set; starts `inspa` itself
//
// The crit deck's options slide (P1-6) and share links (FR-17) need a picture of each option; screen shots only
// shoot the main app. Options are asked on the one canvas screen the way crit-deck.spec.ts does, with the fake
// agent, and left un-picked. Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts).
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { canvasWorkspace } from "./canvas-screens.mjs";
import {
  expectInApp,
  killTree,
  makeDemoCopy,
  menuClick,
  removeDir,
  seedWorkspace,
  startInspa,
} from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-option-shot-");
  seedWorkspace(tmp, canvasWorkspace(1));
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(
    tmp && existsSync(tmp),
    `temp dir ${tmp} should be removed`,
  ).toBeFalsy();
});

const screenEl = (page: Page, id: string) =>
  page.locator(`[data-testid="canvas-screen"][data-screen="${id}"]`);

interface Shot {
  status: number;
  type: string | null;
  etag: string | null;
  bytes: number[];
}

/** One shot, fetched by the editor's own page (same origin, so the session guard lets it through). */
const shot = (page: Page, qs: string, etag?: string): Promise<Shot> =>
  page.evaluate(
    async ([q, tag]) => {
      const res = await fetch(
        `/api/canvas/shot?${q}`,
        tag ? { headers: { "if-none-match": tag } } : {},
      );
      const buf =
        res.status === 200
          ? new Uint8Array(await res.arrayBuffer())
          : new Uint8Array();
      return {
        status: res.status,
        type: res.headers.get("content-type"),
        etag: res.headers.get("etag"),
        bytes: Array.from(buf),
      };
    },
    [qs, etag ?? ""] as const,
  );

test("an option's screenshot is of its own dev server, cached like screen shots", async ({
  page,
}, info) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const option = (letter: string) =>
    page.locator(`[data-testid="canvas-option"][data-letter="${letter}"]`);

  await test.step("×3 options on Invoices, Ready", async () => {
    await page.goto(inspaUrl);
    await expect(page.getByTestId("canvas-home")).toBeVisible({
      timeout: 30_000,
    });
    await menuClick(
      page.getByRole("button", { name: "Zoom to fit" }),
      "canvas-zoom-menu",
    );
    await screenEl(page, "s1").locator(".ip-screen-shield").dblclick();
    const app = page.frameLocator('iframe[title="Your app"]');
    const target = app.getByRole("columnheader", { name: "Customer" });
    await expectInApp(
      page,
      () => expect(target).toBeVisible({ timeout: 30_000 }),
      60_000,
    );
    await expect(async () => {
      await target.click();
      await expect(page.getByTestId("selection-chip")).toContainText(
        "<InvoiceTable>",
        { timeout: 1000 },
      );
    }).toPass({ timeout: 30_000 });
    await page
      .getByLabel("Describe the change")
      .fill("Bolder header, give me 3 options");
    await page.getByRole("button", { name: "Create 3" }).click();
    for (const l of ["A", "B", "C"])
      await expect(option(l)).toHaveAttribute("data-state", "ready", {
        timeout: 150_000,
      });
  });

  const { variants } = (await page.evaluate(async () =>
    (await fetch("/api/variants")).json(),
  )) as { variants: { id: string; letter: string; url: string }[] };
  const b = variants.find((v) => v.letter === "b")!;
  expect(b, "option B is in the set").toBeTruthy();
  const appUrl = new URL(
    (await page.locator('iframe[title="Your app"]').getAttribute("src")) ?? "",
    inspaUrl,
  );
  expect(new URL(b.url).port, "option B runs its own dev server").not.toBe(
    appUrl.port,
  );

  const qs = `route=/invoices&w=800&h=500&v=1`;
  await test.step("option=<id> is a PNG of the option, not the main app's", async () => {
    const [opt, main] = [
      await shot(page, `${qs}&option=${b.id}`),
      await shot(page, qs),
    ];
    expect(opt.status).toBe(200);
    expect(opt.type).toBe("image/png");
    expect(opt.bytes.slice(0, 4)).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(main.status).toBe(200);
    expect(opt.etag).not.toBe(main.etag);
    // The fake agent changed option B, so its picture is not the main app's.
    expect(
      Buffer.from(opt.bytes).equals(Buffer.from(main.bytes)),
      "option B's shot is not the main app's",
    ).toBe(false);
    await info.attach("option-b.png", {
      body: Buffer.from(opt.bytes),
      contentType: "image/png",
    });
    await info.attach("main.png", {
      body: Buffer.from(main.bytes),
      contentType: "image/png",
    });

    // Same cache and ETag rules as screen shots: the same request is a 304 on If-None-Match.
    expect((await shot(page, `${qs}&option=${b.id}`, opt.etag!)).status).toBe(
      304,
    );
  });

  await test.step("an option not in the set is a 404; with branch=main a 400", async () => {
    expect((await shot(page, `${qs}&option=nope-z`)).status).toBe(404);
    expect((await shot(page, `${qs}&option=${b.id}&branch=main`)).status).toBe(
      400,
    );
  });
});
