// Playwright project `fidelity` (derived from this file, see e2e/projects.mjs): the fidelity layer (#447, FR-18) on Ledgerly's Invoices frame in a real editor, Lo-fi → Mid → Real with zero file changes; boxes for images; the dial in light and dark; starts `inspa` itself
//
// Master doc › Canvas screens › E15 › FR-18: "Lo-fi draws the frame through a wireframe layer: greys, system type,
// boxes for images, no shadows. Mid keeps real type and layout in greyscale. Real is the app as it ships. A view only:
// the code never changes." The kit owns the layer (@inspa/kit/fidelity.css) and applyFidelity (@inspa/kit/fidelity);
// carrying the level into a frame is the overlay's job (not wired yet, #447), so this spec calls applyFidelity inside
// the app frame itself, the way the overlay will. What it proves, in pixels as well as computed style:
//   1. Ledgerly's Invoices frame: Real is in colour (the Overdue pill); Mid and Lo-fi are grey, Mid with the app's own
//      type and shadows, Lo-fi with system type and no shadows; the inspa overlay's selection stays blue over the grey;
//      the same in the app's dark theme; back at Real the frame's document is as it was, and `git status` of the
//      project is the same before and after (zero file changes).
//   2. Boxes for images: an <img> keeps its size and place and shows a grey crossed box; a <canvas> flattens to grey.
//   3. The top layer (#569): a <dialog> opened with showModal(), an open popover and the ::backdrop read grey in pixels
//      at Lo-fi and Mid and in colour at Real, as ⇧F cycles the levels with the dialog open.
//   4. The dial (frames.css .v-dial in a frame header, shell.css .v-seg for the canvas) in light, `.e-dark` and a dark
//      OS, attached as screenshots (the PR's polish evidence), and still: nothing in it transitions.
// INSPA_E2E_VIDEO=1 records a video of every test, paced in the top-layer one (for the polish evidence on the PR).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Frame, type Page } from "@playwright/test";
import { APP_FRAME, expectInApp, git, killTree, makeDemoCopy, product, removeDir, seedWorkspace, startInspa } from "./helpers";

const kit = join(product, "packages", "kit");
const LAYER_CSS = readFileSync(join(kit, "fidelity.css"), "utf8");
/** @inspa/kit/fidelity as a classic script that puts its exports on window.__inspaFidelity. */
const FIDELITY_JS = (() => {
  const src = readFileSync(join(kit, "fidelity.js"), "utf8");
  const names = [...src.matchAll(/^export (?:const|function) (\w+)/gm)].map((m) => m[1]);
  return `(() => {\n${src.replace(/^export /gm, "")}\nwindow.__inspaFidelity = { ${names.join(", ")} };\n})();`;
})();

if (process.env.INSPA_E2E_VIDEO) test.use({ video: { mode: "on", size: { width: 1280, height: 720 } } });

type Level = "lo-fi" | "mid" | "real";

/** Draw the frame at `level` the way the overlay will: applyFidelity on the frame's own document. */
async function draw(frame: Frame, level: Level): Promise<void> {
  if (!(await frame.evaluate(() => "__inspaFidelity" in window))) await frame.addScriptTag({ content: FIDELITY_JS });
  const drawn = await frame.evaluate(
    ([lv, css]) =>
      (window as unknown as { __inspaFidelity: { applyFidelity: (d: Document, l: string, c: string) => string } }).__inspaFidelity.applyFidelity(
        document,
        lv!,
        css!,
      ),
    [level, LAYER_CSS],
  );
  expect(drawn).toBe(level);
}

/**
 * The most colourful pixel of a PNG (max - min channel, 0 for a pure grey), decoded in a blank page so the
 * editor's own document is never touched.
 */
async function chroma(scratch: Page, png: Buffer): Promise<number> {
  return scratch.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let max = 0;
    for (let i = 0; i < d.length; i += 4) max = Math.max(max, Math.max(d[i]!, d[i + 1]!, d[i + 2]!) - Math.min(d[i]!, d[i + 1]!, d[i + 2]!));
    return max;
  }, png.toString("base64"));
}

/** Pure greys, give or take rounding in the compositor. */
const GREY = 3;

test.describe("Ledgerly's Invoices frame (#447)", () => {
  let app = "";
  let inspa: ChildProcess | undefined;
  let editorUrl = "";

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    app = makeDemoCopy(".e2e-fidelity-");
    seedWorkspace(app);
    const started = await startInspa(app);
    inspa = started.child;
    editorUrl = new URL("/?view=editor", started.url).toString();
  });

  test.afterAll(async () => {
    if (inspa) await killTree(inspa);
    if (app) await removeDir(app);
    expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
  });

  test("switches Lo-fi → Mid → Real with zero file changes; grey but the overlay keeps its blue", async ({ page, context }) => {
    test.setTimeout(180_000);
    const scratch = await context.newPage();
    await page.goto(editorUrl);
    const inFrame = page.frameLocator(APP_FRAME);
    const status = inFrame.getByRole("columnheader", { name: "Status" });
    await expectInApp(page, () => expect(status).toBeVisible({ timeout: 30_000 }));
    const frame = await (await page.locator(APP_FRAME).elementHandle())!.contentFrame();
    if (!frame) throw new Error("no app frame");
    const files = git(app, "status", "--porcelain", "--untracked-files=all");

    const pill = inFrame.locator(".pill--overdue").first();
    const title = inFrame.getByRole("heading", { level: 1 }).first();
    const look = () =>
      frame.evaluate(() => {
        const h1 = document.querySelector("h1")!;
        const card = document.querySelector(".card");
        const veil = getComputedStyle(document.documentElement, "::after");
        return {
          font: getComputedStyle(h1).fontFamily,
          shadow: card ? getComputedStyle(card).boxShadow : "none",
          veil: veil.backdropFilter || (veil as unknown as { webkitBackdropFilter?: string }).webkitBackdropFilter || "none",
        };
      });

    // Real: the app as it ships, in colour.
    await expect(pill).toBeVisible();
    await expect(title).toBeVisible();
    const real = await look();
    expect(real.veil).toBe("none");
    expect(real.shadow, "Ledgerly's card has a shadow for Lo-fi to drop").not.toBe("none");
    expect(await chroma(scratch, await pill.screenshot()), "Real: the Overdue pill is in colour").toBeGreaterThan(30);
    const realShot = test.info().outputPath("invoices-real.png");
    await page.locator(APP_FRAME).screenshot({ path: realShot });

    // Lo-fi: greys, system type, no shadows.
    await draw(frame, "lo-fi");
    const lofi = await look();
    expect(lofi.veil).toBe("grayscale(1)");
    expect(lofi.font).toMatch(/^system-ui\b/);
    expect(lofi.font).not.toBe(real.font);
    expect(lofi.shadow).toBe("none");
    expect(await chroma(scratch, await pill.screenshot()), "Lo-fi: the Overdue pill is grey").toBeLessThanOrEqual(GREY);
    await page.locator(APP_FRAME).screenshot({ path: test.info().outputPath("invoices-lofi.png") });

    // The overlay draws over the grey in its own colours: select the Status header, the selection stays blue.
    await expect(async () => {
      await status.click();
      await expect(page.getByTestId("selection-chip")).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 20_000 });
    const selectBox = inFrame.locator('[data-inspa-overlay="select"]').first();
    await expect(selectBox).toBeVisible();
    expect(await chroma(scratch, await selectBox.screenshot()), "Lo-fi: the selection is still blue").toBeGreaterThan(60);
    const overlayFont = await frame.evaluate(() => {
      const label = document.querySelector('[data-inspa-overlay="label"], [data-inspa-overlay="selchip"]');
      return label ? getComputedStyle(label).fontFamily : "";
    });
    expect(overlayFont, "the overlay's label is there to check").not.toBe("");
    expect(overlayFont, "the overlay keeps its own type").not.toMatch(/^system-ui\b/);
    await page.keyboard.press("Escape");

    // Mid: the app's real type and shadows, in greyscale.
    await draw(frame, "mid");
    const mid = await look();
    expect(mid.veil).toBe("grayscale(1)");
    expect(mid.font).toBe(real.font);
    expect(mid.shadow).toBe(real.shadow);
    expect(await chroma(scratch, await pill.screenshot()), "Mid: the Overdue pill is grey").toBeLessThanOrEqual(GREY);
    await page.locator(APP_FRAME).screenshot({ path: test.info().outputPath("invoices-mid.png") });

    // The app's own dark theme goes grey too (the layer reads no colour of its own).
    await frame.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
    await draw(frame, "lo-fi");
    expect(await chroma(scratch, await pill.screenshot()), "Lo-fi on the app's dark theme: grey").toBeLessThanOrEqual(GREY);
    await page.locator(APP_FRAME).screenshot({ path: test.info().outputPath("invoices-lofi-dark.png") });
    await frame.evaluate(() => document.documentElement.removeAttribute("data-theme"));

    // Real again: the frame is exactly as the app drew it, and no file changed.
    await draw(frame, "real");
    expect(await look()).toEqual(real);
    expect(await chroma(scratch, await pill.screenshot()), "Real again: in colour").toBeGreaterThan(30);
    // Nothing of the layer is left in the frame: no attribute on the root, no <style>.
    expect(await frame.evaluate(() => document.documentElement.hasAttribute("data-inspa-fidelity"))).toBe(false);
    expect(await frame.evaluate(() => document.querySelectorAll("style[data-inspa-fidelity-layer]").length)).toBe(0);
    expect(git(app, "status", "--porcelain", "--untracked-files=all"), "zero file changes").toBe(files);

    for (const name of ["invoices-real", "invoices-lofi", "invoices-mid", "invoices-lofi-dark"]) {
      await test.info().attach(name, { path: test.info().outputPath(`${name}.png`), contentType: "image/png" });
    }
    await scratch.close();
  });
});

test("Lo-fi draws boxes for images, same size and place; a canvas flattens to grey", async ({ page, context }) => {
  const scratch = await context.newPage();
  const RED =
    "data:image/svg+xml," +
    encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="100"><rect width="160" height="100" fill="red"/></svg>');
  await page.setContent(
    `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;padding:24px;font-family:Georgia,serif;color:#222}.c{box-shadow:0 4px 12px rgb(0 0 0 / .3);padding:12px}</style></head>` +
      `<body><div class="c"><img id="img" alt="" width="160" height="100" src="${RED}" style="display:block"><canvas id="cv" width="80" height="50" style="display:block;margin-top:12px"></canvas><p>Globex Corporation</p></div></body></html>`,
  );
  await page.evaluate(() => {
    const ctx = (document.getElementById("cv") as HTMLCanvasElement).getContext("2d")!;
    ctx.fillStyle = "blue";
    ctx.fillRect(0, 0, 80, 50);
  });
  const img = page.locator("#img");
  const cv = page.locator("#cv");
  const before = { img: await img.boundingBox(), cv: await cv.boundingBox() };
  expect(await chroma(scratch, await img.screenshot())).toBeGreaterThan(200);

  const frame = page.mainFrame();
  await draw(frame, "lo-fi");
  expect(await img.boundingBox(), "the image keeps its box").toEqual(before.img);
  expect(await cv.boundingBox(), "the canvas keeps its box").toEqual(before.cv);
  expect(await chroma(scratch, await img.screenshot()), "the image is a grey box").toBeLessThanOrEqual(GREY);
  expect(await chroma(scratch, await cv.screenshot()), "the canvas is grey").toBeLessThanOrEqual(GREY);
  // A box, not a hole: a soft fill with a ring and a cross, darker than the page at its edge and centre.
  const box = await img.evaluate((el) => {
    const s = getComputedStyle(el);
    return { pos: s.objectPosition, ring: s.boxShadow, bg: s.backgroundImage };
  });
  expect(box.pos).toBe("-100000px -100000px");
  expect(box.ring).toMatch(/inset/);
  expect(box.bg.match(/linear-gradient/g)).toHaveLength(2);
  expect(await page.locator("p").evaluate((el) => getComputedStyle(el).fontFamily)).toMatch(/^system-ui\b/);
  expect(await page.locator(".c").evaluate((el) => getComputedStyle(el).boxShadow)).toBe("none");
  const shot = test.info().outputPath("images-lofi.png");
  await page.screenshot({ path: shot, clip: { x: 0, y: 0, width: 420, height: 200 } });
  await test.info().attach("images-lofi", { path: shot, contentType: "image/png" });

  await draw(frame, "real");
  expect(await chroma(scratch, await img.screenshot())).toBeGreaterThan(200);
  await scratch.close();
});

test("the top layer greys too (#569): a showModal() dialog, an open popover and the backdrop, as ⇧F cycles Lo-fi → Mid → Real", async ({ page, context }) => {
  const scratch = await context.newPage();
  await page.setViewportSize({ width: 800, height: 500 });
  await page.setContent(
    `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;padding:24px;font-family:Georgia,serif}` +
      `dialog{border:0;border-radius:12px;padding:24px;background:#fde68a;color:#7c2d12;box-shadow:0 12px 32px rgb(0 0 0 / .4)}dialog::backdrop{background:rgb(37 99 235 / .45)}` +
      `dialog button{background:#dc2626;color:white;border:0;border-radius:6px;padding:8px 14px}[popover]{background:#16a34a;color:white;border:0;padding:8px;inset:auto;top:16px;right:16px;margin:0}</style></head>` +
      `<body><h1>Invoices</h1><p>Overdue: Globex Corporation</p><dialog id="dlg"><h2>Delete invoice?</h2><p>This cannot be undone.</p><button>Delete</button></dialog><div id="pop" popover="manual">Saved</div></body></html>`,
  );
  await page.addScriptTag({ content: FIDELITY_JS });
  // ⇧F as the editor wires it (#490): isFidelityShortcut, then nextFidelity, drawn with applyFidelity.
  await page.evaluate((css) => {
    const k = (window as unknown as { __inspaFidelity: Record<string, (...a: unknown[]) => string | boolean> }).__inspaFidelity;
    let level = "real";
    document.addEventListener("keydown", (e) => {
      if (!k.isFidelityShortcut!(e)) return;
      level = k.nextFidelity!(level) as string;
      k.applyFidelity!(document, level, css);
      document.documentElement.dataset.level = level;
    });
    (document.getElementById("dlg") as HTMLDialogElement).showModal();
    document.getElementById("pop")!.showPopover();
  }, LAYER_CSS);
  const dialog = page.locator("#dlg");
  await expect(dialog).toBeVisible();
  expect(await page.evaluate(() => document.querySelectorAll(":modal, :popover-open").length)).toBe(2);
  const pace = () => (process.env.INSPA_E2E_VIDEO ? page.waitForTimeout(900) : Promise.resolve());
  const box = await dialog.boundingBox();

  // Real: in colour (the dialog, its red button, the blue backdrop, the green popover).
  await pace();
  expect(await chroma(scratch, await page.screenshot()), "Real is in colour").toBeGreaterThan(150);
  for (const level of ["lo-fi", "mid", "real"] as const) {
    await page.keyboard.press("Shift+F");
    await expect(page.locator("html")).toHaveAttribute("data-level", level);
    await pace();
    const shot = await page.screenshot();
    if (level === "real") expect(await chroma(scratch, shot), "back at Real, in colour").toBeGreaterThan(150);
    else {
      expect(await chroma(scratch, shot), `${level}: the dialog, its backdrop and the popover are grey`).toBeLessThanOrEqual(GREY);
      expect(await chroma(scratch, await dialog.screenshot()), `${level}: the dialog`).toBeLessThanOrEqual(GREY);
      const path = test.info().outputPath(`dialog-${level}.png`);
      await page.screenshot({ path });
      await test.info().attach(`dialog-${level}`, { path, contentType: "image/png" });
    }
    // A view only: the dialog stays open; Mid and Real keep its box (Lo-fi's system type may resize it).
    expect(await page.evaluate(() => (document.getElementById("dlg") as HTMLDialogElement).open)).toBe(true);
    if (level !== "lo-fi") expect(await dialog.boundingBox()).toEqual(box);
  }
  await scratch.close();
});

/** The kit's stylesheets as the browser would read them, @imports dropped (the fonts fall back; the shapes don't). */
const kitCss = ["tokens.css", "tokens-dark.css", "shell.css", "frames.css"]
  .map((f) => readFileSync(join(kit, f), "utf8").replace(/@import[^;]+;/g, ""))
  .join("\n");

const DIAL = (size: "v-dial" | "v-seg", on: Level) =>
  `<span class="${size}" role="radiogroup" aria-label="Fidelity" aria-keyshortcuts="Shift+F">${(["lo-fi", "mid", "real"] as const)
    .map(
      (l) =>
        `<button type="button" role="radio" aria-checked="${l === on}" tabindex="${l === on ? 0 : -1}">${{ "lo-fi": "Lo-fi", mid: "Mid", real: "Real" }[l]}</button>`,
    )
    .join("")}</span>`;

const BOARD = `<div style="position:relative;padding:20px 24px;display:flex;flex-direction:column;gap:18px;background:var(--canvas);font-family:var(--sans)">
  <div class="v-fh" style="position:relative"><b>Invoices</b><span class="m">/invoices</span><span class="v-chip">Data<span class="c">6</span></span><span class="v-chip">md · 1280</span>${DIAL("v-dial", "lo-fi")}</div>
  <div class="v-fh" style="position:relative"><b>Customers</b><span class="m">/customers</span><span class="v-chip">Data<span class="c">2</span></span>${DIAL("v-dial", "mid")}</div>
  <div style="display:inline-flex;align-self:flex-start;padding:4px;border-radius:12px;background:var(--paper);box-shadow:var(--sh-2)">${DIAL("v-seg", "real")}</div>
</div>`;

for (const theme of [
  { name: "light", scheme: "light", cls: "" },
  { name: "e-dark", scheme: "light", cls: "e-dark" },
  { name: "os-dark", scheme: "dark", cls: "" },
] as const) {
  test(`the dial in ${theme.name}: 22 px in a frame header, island size for the canvas, 24 px targets, nothing moves`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme.scheme, reducedMotion: "reduce" });
    await page.setContent(
      `<!doctype html><html class="${theme.cls}"><head><meta charset="utf-8"><style>body{margin:0}${kitCss}</style></head><body class="${theme.cls}">${BOARD}</body></html>`,
    );
    const dial = page.locator(".v-dial").first();
    expect((await dial.boundingBox())!.height).toBe(22);
    const items = dial.getByRole("radio");
    await expect(items).toHaveCount(3);
    for (const item of await items.all()) {
      const hit = await item.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el, "::before");
        return { h: r.height + 2 * Math.abs(Number.parseFloat(s.top)), w: r.width, transition: getComputedStyle(el).transitionDuration };
      });
      expect(hit.h, "24 px target").toBeGreaterThanOrEqual(24);
      expect(hit.w).toBeGreaterThanOrEqual(24);
      expect(hit.transition).toBe("0s");
    }
    // The level showing keeps the others' weight, so the dial's width never changes as it switches.
    const width = (await dial.boundingBox())!.width;
    await dial.evaluate((el) => {
      for (const b of Array.from(el.querySelectorAll("button"))) b.setAttribute("aria-checked", String(b.textContent === "Real"));
    });
    expect((await dial.boundingBox())!.width).toBe(width);
    await dial.evaluate((el) => {
      for (const b of Array.from(el.querySelectorAll("button"))) b.setAttribute("aria-checked", String(b.textContent === "Lo-fi"));
    });
    await page.locator(".v-seg").getByRole("radio", { name: "Mid" }).focus();
    await page.keyboard.press("Shift"); // keyboard modality, so :focus-visible shows the ring
    const shot = test.info().outputPath(`dial-${theme.name}.png`);
    await page.screenshot({ path: shot, clip: { x: 0, y: 0, width: 420, height: 150 } });
    await test.info().attach(`dial-${theme.name}`, { path: shot, contentType: "image/png" });
  });
}
