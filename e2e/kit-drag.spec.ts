// Playwright project `kit-drag` (derived from this file, see e2e/projects.mjs): @inspa/kit/drag.css (#725) in real Chromium on its fixture page (packages/kit/test/fixtures/drag.html): drag a Library card over an empty draft (the drop area turns --sel), over a container (outline, chip and insertion line), over chrome (ghost dims to 60%, cursor not-allowed), drop; an asset over an image shows "Replace image"; the ghost's position equals the pointer's on every sampled frame; light and dark screenshots
//
// Master doc › E08 PN-5 / PN-7, E04 FR-9, E02 layer 10, POL-Motion "Drag to reorder" (no lag), POL-Feel cursors. The
// page is served from packages/kit itself through page.route, so the stylesheets run exactly as the package ships them.
import { readFileSync } from "node:fs";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

const kit = join(dirname(dirname(fileURLToPath(import.meta.url))), "packages", "kit");
const ORIGIN = "http://kit.test";
const TYPES: Record<string, string> = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript" };

async function open(page: Page, query = ""): Promise<void> {
  await page.setViewportSize({ width: 1200, height: 380 });
  await page.route(`${ORIGIN}/**`, async (route) => {
    const path = normalize(new URL(route.request().url()).pathname.slice(1));
    const type = TYPES[extname(path)];
    if (!type || path.startsWith("..")) return route.fulfill({ status: 404, body: "" });
    try {
      return route.fulfill({ contentType: type, body: readFileSync(join(kit, path), "utf8") });
    } catch {
      return route.fulfill({ status: 404, body: "" });
    }
  });
  await page.goto(`${ORIGIN}/test/fixtures/drag.html${query}`);
}

const centre = async (page: Page, sel: string) => {
  const b = await page.locator(sel).first().boundingBox();
  if (!b) throw new Error(`no box for ${sel}`);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};
const cursorAt = (page: Page, x: number, y: number) =>
  page.evaluate(([px, py]) => getComputedStyle(document.elementFromPoint(px as number, py as number) as Element).cursor, [x, y]);
const ghostOpacity = (page: Page) => page.evaluate(() => getComputedStyle(document.querySelector(".v-dragghost") as Element).opacity);

for (const theme of ["light", "dark"] as const) {
  test.describe(`drag from the Library, ${theme} (#725)`, () => {
    test.use({ contextOptions: { reducedMotion: "no-preference" } });

    test("a component over an empty draft, a container and chrome, then a drop", async ({ page }, info) => {
      await open(page, theme === "dark" ? "?dark" : "");
      const card = await centre(page, '.v-libc[data-name="StatusPill"]');
      expect(await cursorAt(page, card.x, card.y)).toBe("grab");

      await page.mouse.move(card.x, card.y);
      await page.mouse.down();
      const ghost = page.locator(".v-dragghost");
      await expect(ghost).toHaveCount(1);
      const g = await page.evaluate(() => {
        const s = getComputedStyle(document.querySelector(".v-dragghost") as Element);
        return { z: s.zIndex, pe: s.pointerEvents, tr: s.transitionProperty + " " + s.transitionDuration, shadow: s.boxShadow };
      });
      expect(g.z).toBe("10");
      expect(g.pe).toBe("none");
      expect(g.tr).not.toMatch(/transform/);

      // Over chrome (the panel): dimmed ghost, not-allowed.
      await page.mouse.move(card.x + 30, card.y + 40, { steps: 4 });
      await expect.poll(() => ghostOpacity(page)).toBe("0.6");
      expect(await cursorAt(page, card.x + 30, card.y + 40)).toBe("not-allowed");
      await page.screenshot({ path: info.outputPath(`drag-chrome-${theme}.png`) });

      // Over the empty draft: the drop area takes --sel; cursor copy; ghost at full strength.
      const draft = await centre(page, ".v-dropin");
      await page.mouse.move(draft.x, draft.y, { steps: 12 });
      await expect(page.locator(".v-dropin")).toHaveAttribute("data-over", "");
      const area = await page.evaluate(() => {
        const s = getComputedStyle(document.querySelector(".v-dropin") as Element);
        const probe = document.createElement("i");
        probe.style.color = "var(--sel)";
        document.body.append(probe);
        const sel = getComputedStyle(probe).color;
        probe.remove();
        return { border: s.borderTopColor, style: s.borderTopStyle, width: s.borderTopWidth, sel };
      });
      expect(area.border).toBe(area.sel);
      expect(area.style).toBe("dashed");
      expect(area.width).toBe("1px");
      expect(await cursorAt(page, draft.x, draft.y)).toBe("copy");
      await expect.poll(() => ghostOpacity(page)).toBe("1");
      await page.screenshot({ path: info.outputPath(`drag-draft-${theme}.png`) });

      // Over empty canvas between the frames: no drop here.
      await page.mouse.move(720, 200, { steps: 4 });
      expect(await cursorAt(page, 720, 200)).toBe("not-allowed");
      await expect.poll(() => ghostOpacity(page)).toBe("0.6");

      // Over a container: outline, its chip and the insertion line.
      const row = await centre(page, '[data-name="Toolbar"]');
      await page.mouse.move(row.x + 60, row.y, { steps: 12 });
      await expect(page.locator(".k-droptarget")).toHaveCount(1);
      await expect(page.locator(".k-selchip")).toHaveText("Toolbar");
      await expect(page.locator(".k-insert")).toHaveCount(1);
      expect(await cursorAt(page, row.x + 60, row.y)).toBe("copy");
      await page.screenshot({ path: info.outputPath(`drag-container-${theme}.png`) });

      // A locked container (OV-11): no drop.
      const locked = await centre(page, '[data-name="Footer"]');
      await page.mouse.move(locked.x, locked.y, { steps: 6 });
      await expect(page.locator(".k-droptarget")).toHaveCount(0);
      expect(await cursorAt(page, locked.x, locked.y)).toBe("not-allowed");

      // Back onto the draft and drop: the ghost fades out where it is.
      await page.mouse.move(draft.x, draft.y, { steps: 10 });
      await page.mouse.up();
      await expect(ghost).toHaveAttribute("data-phase", "drop");
      await expect(ghost).toHaveCount(0, { timeout: 2000 });
      await expect(page.locator(".v-dropin .pill")).toHaveText("StatusPill");

      // No lag: on every sampled animation frame the ghost sits exactly at the last pointer position.
      const samples = await page.evaluate(
        () => (window as unknown as { __drag: { samples: { px: number; py: number; gx: number; gy: number }[] } }).__drag.samples,
      );
      expect(samples.length).toBeGreaterThan(20);
      for (const s of samples) {
        expect(Math.abs(s.gx - s.px)).toBeLessThan(0.5);
        expect(Math.abs(s.gy - s.py)).toBeLessThan(0.5);
      }
    });

    test("an asset over an image shows Replace image; a refused drop snaps back to its card", async ({ page }, info) => {
      await open(page, theme === "dark" ? "?dark&many" : "?many");
      const tile = await centre(page, '[data-name="sunset.jpg"]');
      await page.mouse.move(tile.x, tile.y);
      await page.mouse.down();
      await expect(page.locator(".v-dragghost .c")).toHaveText("3");
      const hero = await centre(page, ".hero");
      await page.mouse.move(hero.x, hero.y, { steps: 14 });
      await expect(page.locator(".k-droptarget--swap")).toHaveCount(1);
      await expect(page.locator(".k-selchip")).toHaveText("Replace image");
      await page.screenshot({ path: info.outputPath(`drag-swap-${theme}.png`) });

      // An asset can't go into the empty draft: refused, released there, it snaps back to the tile.
      const draft = await centre(page, ".v-dropin");
      await page.mouse.move(draft.x, draft.y, { steps: 10 });
      expect(await cursorAt(page, draft.x, draft.y)).toBe("not-allowed");
      await page.mouse.up();
      const ghost = page.locator(".v-dragghost");
      await expect(ghost).toHaveAttribute("data-phase", "cancel");
      const tr = await ghost.evaluate((el) => getComputedStyle(el).transitionProperty);
      expect(tr).toContain("transform");
      await expect(ghost).toHaveCount(0, { timeout: 2000 });
    });
  });
}

test.describe("drag from the Library under reduced motion (#725)", () => {
  test.use({ contextOptions: { reducedMotion: "reduce" } });

  test("nothing animates: the ghost has no animation or transition and goes at once on drop", async ({ page }) => {
    await open(page);
    const card = await centre(page, '.v-libc[data-name="Button"]');
    await page.mouse.move(card.x, card.y);
    await page.mouse.down();
    const s = await page.evaluate(() => {
      const c = getComputedStyle(document.querySelector(".v-dragghost") as Element);
      return { anim: c.animationName, tr: c.transitionDuration };
    });
    expect(s.anim).toBe("none");
    expect(s.tr).toBe("0s");
    const draft = await centre(page, ".v-dropin");
    await page.mouse.move(draft.x, draft.y, { steps: 6 });
    await page.mouse.up();
    await expect(page.locator(".v-dragghost")).toHaveCount(0);
  });
});
