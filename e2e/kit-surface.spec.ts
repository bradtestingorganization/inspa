// Playwright project `kit-surface` (derived from this file, see e2e/projects.mjs): @inspa/kit/surface.css and
// @inspa/kit/surface (#769) in real Chromium on their fixture page (packages/kit/test/fixtures/surface.html): the same
// six-frame canvas at 10%, 25%, 50% and 100% in light and dark (grid band, frame look and overlay band per zoom,
// hairlines one device pixel), the tile-to-live crossfade and the skeleton's 300 ms wait, app stopped, the first-open
// fly-in and Arrange by flow's interruptible FLIP (and its reduced-motion crossfade); screenshots of every zoom.
//
// Master doc › E03 SH-1, SH-3, SH-6; E05 FR-15; POL-Motion. The page is served from packages/kit itself through
// page.route, so the stylesheets and script run exactly as the package ships them.
import { readFileSync } from "node:fs";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

const kit = join(dirname(dirname(fileURLToPath(import.meta.url))), "packages", "kit");
const ORIGIN = "http://kit.test";
const TYPES: Record<string, string> = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".woff2": "font/woff2" };

async function open(page: Page, query = ""): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.route(`${ORIGIN}/**`, async (route) => {
    const path = normalize(new URL(route.request().url()).pathname.slice(1));
    const type = TYPES[extname(path)];
    if (!type || path.startsWith("..")) return route.fulfill({ status: 404, body: "" });
    try {
      return route.fulfill({ contentType: type, body: readFileSync(join(kit, path)) });
    } catch {
      return route.fulfill({ status: 404, body: "" });
    }
  });
  await page.goto(`${ORIGIN}/test/fixtures/surface.html${query}`);
  await page.waitForFunction(() => document.getElementById("surface")?.dataset.lod);
}

const shot = (name: string) => (process.env.KIT_SURFACE_SHOTS ? join(process.env.KIT_SURFACE_SHOTS, name) : test.info().outputPath(name));
const style = (page: Page, sel: string, prop: string, pseudo?: string) =>
  page.evaluate(
    ([s, p, ps]) => getComputedStyle(document.querySelector(s as string) as Element, (ps as string) || null).getPropertyValue(p as string),
    [sel, prop, pseudo ?? ""],
  );

const BANDS = [
  { zoom: 0.1, grid: "off", lod: "block" },
  { zoom: 0.25, grid: "40", lod: "tile" },
  { zoom: 0.5, grid: "20", lod: "live" },
  { zoom: 1, grid: "20", lod: "live" },
] as const;

for (const theme of ["light", "dark"] as const) {
  test.describe(`the canvas at every zoom, ${theme} (#769)`, () => {
    test.use({ contextOptions: { reducedMotion: "no-preference" } });
    const dark = theme === "dark" ? "&dark" : "";

    for (const band of BANDS) {
      test(`${band.zoom * 100}%: grid ${band.grid}, frames as ${band.lod}`, async ({ page }) => {
        await open(page, `?zoom=${band.zoom}${dark}`);
        const surface = page.locator("#surface");
        await expect(surface).toHaveAttribute("data-grid", band.grid);
        await expect(surface).toHaveAttribute("data-lod", band.lod);
        // SH-1: the flat --canvas ground, the dot grid sized by the band and the zoom, or none below 25%.
        const bg = await page.evaluate(() => {
          const s = getComputedStyle(document.getElementById("surface")!);
          const probe = document.createElement("div");
          probe.style.background = "var(--canvas)";
          document.body.append(probe);
          const canvas = getComputedStyle(probe).backgroundColor;
          probe.remove();
          return { color: s.backgroundColor, canvas, image: s.backgroundImage, size: s.backgroundSize };
        });
        expect(bg.color).toBe(bg.canvas);
        if (band.grid === "off") expect(bg.image).toBe("none");
        else {
          expect(bg.image).toContain("radial-gradient");
          const px = Number(band.grid) * band.zoom;
          expect(bg.size).toBe(`${px}px ${px}px`);
        }
        // SH-3: exactly one look shows on a frame that has a tile.
        const looks = await page.evaluate(() => {
          const f = document.querySelector(".k-lod")!;
          const vis = (sel: string) => {
            const el = f.querySelector(sel) as HTMLElement;
            const cs = getComputedStyle(el);
            return cs.display !== "none" && cs.opacity !== "0";
          };
          return { block: vis(".k-lod-block"), tile: vis(".k-lod-tile"), live: vis(".k-lod-live") };
        });
        if (band.lod === "block") expect(looks).toEqual({ block: true, tile: false, live: false });
        if (band.lod === "tile") expect(looks).toEqual({ block: false, tile: true, live: false });
        if (band.lod === "live") await expect.poll(() => style(page, ".k-lod .k-lod-live", "opacity")).toBe("1");
        // SH-3 overlay: the frame selection always; element selection and hover only when live.
        const shown = (sel: string) => style(page, sel, "display").then((d) => d !== "none");
        expect(await shown(".k-sel--frame")).toBe(true);
        expect(await shown(".k-sel:not(.k-sel--frame)")).toBe(band.lod === "live");
        expect(await shown(".k-hover")).toBe(band.lod === "live");
        // Hairlines: the hover's 1 px dashed border is one device pixel on screen at every zoom.
        const hairline = await page.evaluate((z) => parseFloat(getComputedStyle(document.querySelector(".k-hover")!).borderTopWidth) * z, band.zoom);
        expect(hairline).toBeCloseTo(1, 1);
        // The block's name is screen-sized (13 px on screen) at any zoom.
        const name = await page.evaluate((z) => parseFloat(getComputedStyle(document.querySelector(".k-lod-block")!).fontSize) * z, band.zoom);
        expect(name).toBeCloseTo(13, 0);
        await page.waitForTimeout(300);
        await page.screenshot({ path: shot(`surface-${theme}-${band.zoom * 100}.png`) });
      });
    }

    test("snapshot to live: a 120 ms crossfade over the tile, a skeleton only after 300 ms, never white", async ({ page }) => {
      await open(page, `?zoom=1&wait${dark}`);
      const live = ".k-lod .k-lod-live";
      expect(await style(page, live, "opacity")).toBe("0");
      expect(await style(page, live, "transition")).toBe("opacity 0.12s linear");
      // The tile is under it the whole time.
      expect(await style(page, ".k-lod .k-lod-tile", "display")).toBe("block");
      // The screen that never loaded (frame 5, a dark app's last colour): clear for 300 ms, never white; then its
      // last colour and the .k-skel bars fade in; when it is ready the app crossfades in over that same colour.
      const never = await page.evaluate(() => {
        const f = document.querySelectorAll(".k-lod")[4] as HTMLElement;
        f.style.setProperty("--k-last", "rgb(20, 20, 20)");
        const skel = f.querySelector(".k-lod-skel") as HTMLElement;
        const waits = document.getAnimations().filter((a) => {
          const e = a.effect as KeyframeEffect;
          return (e.target === f && e.pseudoElement === "::after") || e.target === skel;
        });
        const at = (ms: number) => {
          for (const a of waits) {
            a.pause();
            a.currentTime = ms;
          }
          return {
            ground: getComputedStyle(f).backgroundColor,
            after: getComputedStyle(f, "::after").backgroundColor,
            afterOpacity: getComputedStyle(f, "::after").opacity,
            skelOpacity: getComputedStyle(skel).opacity,
            bars: skel.querySelectorAll(".k-skel").length,
          };
        };
        const timing = waits.map((a) => a.effect!.getTiming());
        const early = at(100);
        const late = at(450);
        f.dataset.ready = "";
        const ready = {
          ground: getComputedStyle(f).backgroundColor,
          live: Number(getComputedStyle(f.querySelector(".k-lod-live")!).opacity),
          skel: getComputedStyle(skel).display,
        };
        return { timing, early, late, ready };
      });
      expect(never.timing).toHaveLength(2);
      for (const t of never.timing) expect([t.delay, t.duration]).toEqual([300, 120]);
      expect(never.early).toMatchObject({ ground: "rgba(0, 0, 0, 0)", afterOpacity: "0", skelOpacity: "0", bars: 5 });
      expect(never.late).toMatchObject({ ground: "rgba(0, 0, 0, 0)", after: "rgb(20, 20, 20)", afterOpacity: "1", skelOpacity: "1" });
      expect(never.ready.ground).toBe("rgb(20, 20, 20)");
      expect(never.ready.live).toBeLessThan(1);
      expect(never.ready.skel).toBe("none");
      await page.evaluate(() => document.querySelectorAll(".k-lod").forEach((f) => ((f as HTMLElement).dataset.ready = "")));
      await expect.poll(() => style(page, live, "opacity")).toBe("1");
      expect(await style(page, ".k-lod:nth-of-type(5)", "content", "::after")).toBe("none");
    });

    test("zooming from the tile band into live crossfades the ready app in, never pops", async ({ page }) => {
      await open(page, `?zoom=0.25${dark}`);
      await page.waitForFunction(() => document.querySelector(".k-lod")!.hasAttribute("data-ready"));
      const first = await page.evaluate(() => {
        (window as unknown as { __surface: { zoomTo(z: number): void } }).__surface.zoomTo(0.5);
        return Number(getComputedStyle(document.querySelector(".k-lod .k-lod-live")!).opacity);
      });
      expect(first).toBeLessThan(1);
      await expect.poll(() => style(page, ".k-lod .k-lod-live", "opacity")).toBe("1");
    });

    test("app stopped: snapshots at 60%, never the live layer", async ({ page }) => {
      await open(page, `?zoom=1&stopped${dark}`);
      expect(await style(page, "#cam", "opacity")).toBe("0.6");
      expect(await style(page, "#surface", "opacity")).toBe("1");
      expect(await style(page, ".k-lod .k-lod-live", "display")).toBe("none");
      expect(await style(page, ".k-lod .k-lod-tile", "display")).toBe("block");
      await page.screenshot({ path: shot(`surface-${theme}-stopped.png`) });
    });
  });
}

test.describe("first open and Arrange by flow (#769)", () => {
  test.use({ contextOptions: { reducedMotion: "no-preference" } });

  test("first open: screens fly in one by one, 220 ms each, 40 ms apart, rising 8 px", async ({ page }) => {
    await open(page, "?zoom=0.5&fly");
    const anims = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".k-lod")).map((f) => {
        const a = f.getAnimations().find((x) => (x as CSSAnimation).animationName === "k-fly")!;
        const t = a.effect!.getTiming();
        const kf = (a.effect as KeyframeEffect).getKeyframes()[0]!;
        return { delay: t.delay, duration: t.duration, from: kf.transform, opacity: kf.opacity };
      }),
    );
    expect(anims.map((a) => a.delay)).toEqual([0, 40, 80, 120, 160, 200]);
    for (const a of anims) {
      expect(a.duration).toBe(220);
      expect(a.from).toBe("translateY(8px)");
      expect(a.opacity).toBe("0");
    }
  });

  test("Arrange by flow: frames FLIP to their new places on transform only, and a second arrange interrupts", async ({ page }) => {
    await open(page, "?zoom=0.3");
    const before = await page.evaluate(() => Array.from(document.querySelectorAll(".k-lod")).map((f) => (f as HTMLElement).style.left));
    await page.click("#arrange");
    const running = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".k-lod")).map((f) =>
        f
          .getAnimations()
          .map((a) =>
            Object.keys((a.effect as KeyframeEffect).getKeyframes()[0]!).filter((k) => !["offset", "easing", "composite", "computedOffset"].includes(k)),
          ),
      ),
    );
    // The first screen stays at the origin in both layouts; every other one moves, on transform alone.
    expect(running[0]).toEqual([]);
    for (const props of running.slice(1)) expect(props).toEqual([["transform"]]);
    const after = await page.evaluate(() => Array.from(document.querySelectorAll(".k-lod")).map((f) => (f as HTMLElement).style.left));
    expect(after).not.toEqual(before);
    await page.waitForTimeout(120);
    // Interrupt mid-flight, in one task so nothing moves between the two measures.
    const state = await page.evaluate(() => {
      const f = document.querySelectorAll(".k-lod")[3]!;
      const old = f.getAnimations()[0]!;
      const left = f.getBoundingClientRect().left;
      (document.getElementById("arrange") as HTMLButtonElement).click();
      const now = f.getAnimations()[0]!;
      return { old: old.playState, from: left, left: f.getBoundingClientRect().left, now: now.playState };
    });
    expect(state.old).toBe("idle");
    expect(state.now).toBe("running");
    // It starts from wherever it was mid-flight, not from either layout's place.
    expect(Math.abs(state.left - state.from)).toBeLessThan(2);
    await page.waitForTimeout(900);
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  });
});

test.describe("reduced motion (#769)", () => {
  test.use({ contextOptions: { reducedMotion: "reduce" } });

  test("no fly-in, no travel: Arrange by flow crossfades in place; tile to live still crossfades", async ({ page }) => {
    await open(page, "?zoom=0.5&fly");
    expect(await page.evaluate(() => document.querySelector(".k-lod")!.getAnimations().length)).toBe(0);
    expect(await style(page, ".k-lod .k-lod-live", "transition")).toBe("opacity 0.12s linear");
    await page.click("#arrange");
    const anims = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".k-lod"))
        .slice(1)
        .map((f) => ({
          arranging: f.classList.contains("k-arranging"),
          names: f.getAnimations().map((a) => (a as CSSAnimation).animationName),
        })),
    );
    for (const a of anims) expect(a).toEqual({ arranging: true, names: ["k-lod-fade"] });
    await expect.poll(() => page.evaluate(() => document.querySelectorAll(".k-arranging").length)).toBe(0);
  });
});
