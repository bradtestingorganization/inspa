// Playwright project `wireframe` (derived from this file, see e2e/projects.mjs): the wireframe kit (#569, FR-18), a
// draft built only from @inspa/kit/wireframe and @inspa/kit/wireframe.css, rendered in a frame, in pixels; and the same
// screen next to Ledgerly's Invoices at Lo-fi (they read as one family); starts `inspa` itself for that one.
//
// Master doc › Decisions › Wireframe kit (29 Nov): "a basic grey wireframe library (boxes, text lines, buttons, inputs,
// nav, tables, images as crossed boxes) for drafts that have no design system yet, and for the Lo-fi dial." What it
// proves:
//   1. A fixture draft made only of kit components renders in a frame (an <iframe>, as a draft frame is) and is grey:
//      nothing in it has colour; buttons and inputs are 32 px; images keep their aspect ratio.
//   2. The editor's themes never reach it: the frame looks the same under a light OS, a dark OS and `.e-dark` on the
//      host page; the dark ground is its own class.
//   3. The spacing scale (#648): every WIREFRAME_SPACING step resolves to its value in the frame, on the document and
//      on the ground, and a layout written with var(--wf-space-*) (as a blank draft's is) lays its parts out that far
//      apart, inside a WireframeRoot or not; the editor's own page never gets the scale.
//   4. Polish evidence, attached: the full screen (nav, table, form, images), every manifest component in a sheet, the
//      same screen on the dark ground, and Ledgerly's Invoices at Lo-fi beside a wireframe draft.
// The editor cannot serve a draft that imports @inspa/kit/wireframe yet (checkDraftImports and the user's Vite are the
// drafts and engine lanes' hand-offs on #569), so the draft here is rendered with react-dom/server from the kit's own
// module, into the frame's document.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, type Frame, type Page } from "@playwright/test";
import {
  WFButton,
  WFCard,
  WFCheckbox,
  WFImage,
  WFInput,
  WFNav,
  WFTable,
  WFTabs,
  WFText,
  WIREFRAME_COMPONENTS,
  WIREFRAME_SPACING,
  WireframeRoot,
} from "@inspa/kit/wireframe";
import { APP_FRAME, expectInApp, killTree, makeDemoCopy, product, removeDir, seedWorkspace, startInspa } from "./helpers";

const kit = join(product, "packages", "kit");
const WF_CSS = readFileSync(join(kit, "wireframe.css"), "utf8");
const FIDELITY_CSS = readFileSync(join(kit, "fidelity.css"), "utf8");
const TOKENS = readFileSync(join(kit, "tokens.css"), "utf8") + readFileSync(join(kit, "tokens-dark.css"), "utf8");

/** The fixture draft: an invoices screen made only of the wireframe kit. */
const screen = (dark = false): ReactElement =>
  h(
    WireframeRoot,
    { dark, style: { width: 1100, minHeight: 640, display: "flex", flexDirection: "column" } },
    h(WFNav, { items: 4, current: 1 }),
    h(
      "div",
      { style: { display: "flex", flex: 1 } },
      h(WFNav, { side: true, items: 5, current: 0 }),
      h(
        "main",
        { style: { flex: 1, display: "flex", flexDirection: "column", gap: 16, padding: 24 } },
        h(
          "div",
          { style: { display: "flex", alignItems: "center", gap: 8 } },
          h(WFText, { label: "Invoices", lines: 1, size: 320 }),
          h("span", { style: { flex: 1 } }),
          h(WFButton, { variant: "secondary", label: "Export" }),
          h(WFButton, { label: "New invoice" }),
        ),
        h(WFTabs, { items: 3, current: 0, label: "All" }),
        h(WFTable, { rows: 4, columns: 5, label: "Customer" }),
        h(
          "div",
          { style: { display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 16 } },
          h(WFCard, { size: "100%" }, h(WFImage, { ratio: "16 / 9" }), h(WFText, { lines: 2 })),
          h(WFCard, { size: "100%" }, h(WFImage, { ratio: "16 / 9" }), h(WFText, { lines: 2 })),
          h(
            WFCard,
            { size: "100%" },
            h(WFInput, { label: "Email" }),
            h(WFInput, { kind: "select", label: "Plan" }),
            h(WFCheckbox, { checked: true, label: "Send a copy" }),
          ),
        ),
      ),
    ),
  );

/** Every manifest component on its own at its default width (at most a column's), labelled with its id. */
const sheet = (): ReactElement =>
  h(
    WireframeRoot,
    { style: { width: 1100, padding: 24, display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 24 } },
    ...WIREFRAME_COMPONENTS.map((c) =>
      h(
        "section",
        { key: c.id, "data-wf": c.id, style: { display: "flex", flexDirection: "column", gap: 8, minWidth: 0 } },
        h("span", { className: "wf-label" }, c.id),
        h(
          "div",
          { style: { display: "flex", gap: 8, alignItems: "flex-start", overflow: "hidden" } },
          h(c.component, { size: { width: Math.min(c.size.width, 330) }, label: c.id === "WF-Image" || c.id === "WF-Avatar" ? undefined : "Label" }),
        ),
      ),
    ),
  );

const doc = (body: string, css = WF_CSS) =>
  `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0}${css}</style></head><body>${body}</body></html>`;

/** A host page with one draft frame (an iframe) holding `el`; resolves to the frame. */
async function frameWith(page: Page, el: ReactElement, host = ""): Promise<Frame> {
  await page.setContent(
    `<!doctype html><html${host}><head><meta charset="utf-8"><style>${TOKENS}body{margin:0;padding:16px;background:var(--canvas, #888)}iframe{border:0;display:block}</style></head>` +
      `<body><iframe id="draft" width="1100" height="660"></iframe></body></html>`,
  );
  const handle = await page.locator("#draft").elementHandle();
  const frame = await handle!.contentFrame();
  await frame!.setContent(doc(renderToStaticMarkup(el)));
  return frame!;
}

/** The most colourful pixel of a PNG (max - min channel), decoded in a blank page. */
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

/** Take a screenshot, keep it in the test's output and attach it (the PR's polish evidence). */
async function attach(name: string, shot: () => Promise<Buffer>): Promise<Buffer> {
  const path = test.info().outputPath(`${name}.png`);
  const png = await shot();
  writeFileSync(path, png);
  await test.info().attach(name, { path, contentType: "image/png" });
  return png;
}

// Greyscale text antialiasing, so `chroma` measures the kit's colours and not the rasteriser's. CI's Chromium
// (ubuntu-latest) draws text with LCD subpixel antialiasing, which puts blue and orange fringes on grey text (CI's
// screenshots of this spec had rgb(94, 151, 214) beside rgb(226, 174, 111): chroma 120). That is the OS's text
// rendering, not colour in the kit. The kit itself takes no filter or will-change to dodge it: either one would make
// .wf-root the containing block of a draft's position:fixed content.
test.use({ viewport: { width: 1140, height: 700 }, launchOptions: { args: ["--disable-lcd-text"] } });

test("a draft made only of the wireframe kit renders in a frame, grey, with 32 px controls and images that keep their ratio", async ({ page, context }) => {
  const scratch = await context.newPage();
  const frame = await frameWith(page, screen());
  const f = page.frameLocator("#draft");
  await expect(f.locator(".wf-topbar")).toBeVisible();
  await expect(f.locator(".wf-table [role=row]")).toHaveCount(5);
  await expect(f.locator(".wf-image")).toHaveCount(2);

  // Grey: no colour anywhere in the frame.
  const light = await attach("wireframe-screen", () => f.locator(".wf-root").screenshot());
  expect(await chroma(scratch, light), "the light screen is grey").toBeLessThanOrEqual(2);
  // A white ground, the kit's own ink.
  const ground = await frame.evaluate(() => getComputedStyle(document.querySelector(".wf-root")!).backgroundColor);
  expect(ground).toMatch(/^(?:rgb\(255, 255, 255\)|color\(srgb 1 1 1\))$/);

  // Buttons and inputs are 32 px.
  for (const sel of [".wf-button", ".wf-input"]) {
    const boxes = await f.locator(sel).evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
    expect(boxes.length, sel).toBeGreaterThan(0);
    for (const hgt of boxes) expect(hgt, sel).toBe(32);
  }
  // Images keep their aspect ratio, at two widths.
  const ratio = () =>
    f
      .locator(".wf-image")
      .first()
      .evaluate((el) => el.getBoundingClientRect().width / el.getBoundingClientRect().height);
  expect(await ratio()).toBeCloseTo(16 / 9, 2);
  await page.locator("#draft").evaluate((el) => ((el as HTMLIFrameElement).width = "800"));
  await frame.evaluate(() => ((document.querySelector(".wf-root") as HTMLElement).style.width = "780px"));
  expect(await ratio()).toBeCloseTo(16 / 9, 2);
  await scratch.close();
});

test("every component in a sheet, and the screen on the dark ground", async ({ page, context }) => {
  const scratch = await context.newPage();
  await page.setViewportSize({ width: 1140, height: 900 });
  await frameWith(page, sheet());
  await page.locator("#draft").evaluate((el) => ((el as HTMLIFrameElement).height = "860"));
  const f = page.frameLocator("#draft");
  await expect(f.locator("[data-wf]")).toHaveCount(WIREFRAME_COMPONENTS.length);
  for (const c of WIREFRAME_COMPONENTS) await expect(f.locator(`[data-wf="${c.id}"] > div > *`), c.id).toBeVisible();
  expect(await chroma(scratch, await attach("wireframe-sheet", () => f.locator(".wf-root").screenshot()))).toBeLessThanOrEqual(2);

  const frame = await frameWith(page, screen(true));
  const dark = await attach("wireframe-screen-dark", () => f.locator(".wf-root").screenshot());
  expect(await chroma(scratch, dark), "the dark screen is grey").toBeLessThanOrEqual(2);
  const bg = await frame.evaluate(() => getComputedStyle(document.querySelector(".wf-root")!).backgroundColor);
  expect(bg).not.toMatch(/255/);
  await scratch.close();
});

test("the editor's themes never reach it: light OS, dark OS and .e-dark draw the same frame", async ({ page }) => {
  const shots: Buffer[] = [];
  for (const [scheme, host] of [
    ["light", ""],
    ["dark", ""],
    ["light", ' class="e-dark"'],
  ] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await frameWith(page, screen(), host);
    shots.push(await page.frameLocator("#draft").locator(".wf-root").screenshot());
  }
  expect(shots[1]!.equals(shots[0]!), "dark OS").toBe(true);
  expect(shots[2]!.equals(shots[0]!), ".e-dark").toBe(true);
});

test("the spacing scale (#648): --wf-space-* resolve in the frame, and a layout on them is that far apart", async ({ page }) => {
  // A blank draft's layout as core writes it: flex boxes whose gap and padding are spacing tokens, around kit parts. One
  // at the top of the frame's document (no WireframeRoot) and one inside a WireframeRoot.
  const layout = (testid: string) =>
    h(
      "div",
      { "data-testid": testid, style: { display: "flex", flexDirection: "column", gap: "var(--wf-space-5)", padding: "var(--wf-space-5)" } },
      h(WFNav, { items: 3 }),
      h(
        "div",
        { style: { display: "flex", gap: "var(--wf-space-4)", alignItems: "flex-start" } },
        h(WFText, { lines: 1, size: 240 }),
        h(WFButton, { label: "Save" }),
      ),
      h(WFTable, { rows: 2 }),
    );
  const frame = await frameWith(page, h("div", null, layout("bare"), h(WireframeRoot, null, layout("grounded"))));

  // Every step resolves to WIREFRAME_SPACING's value on :root and on .wf-root.
  const resolved = await frame.evaluate(
    (names) => [document.documentElement, document.querySelector(".wf-root")!].map((el) => names.map((n) => getComputedStyle(el).getPropertyValue(n).trim())),
    WIREFRAME_SPACING.map((t) => t.name),
  );
  for (const values of resolved) expect(values).toEqual(WIREFRAME_SPACING.map((t) => t.value));

  // The layout's parts sit 24 px (space-5) apart in the column and from its edge, and 16 px (space-4) apart in the row.
  for (const testid of ["bare", "grounded"]) {
    const m = await frame.getByTestId(testid).evaluate((box) => {
      const r = (el: Element) => el.getBoundingClientRect();
      const [nav, row, table] = Array.from(box.children);
      const [text, button] = Array.from(row!.children);
      return {
        padTop: r(nav!).top - r(box).top,
        padLeft: r(nav!).left - r(box).left,
        navToRow: r(row!).top - r(nav!).bottom,
        rowToTable: r(table!).top - r(row!).bottom,
        textToButton: r(button!).left - r(text!).right,
      };
    });
    expect(m, testid).toEqual({ padTop: 24, padLeft: 24, navToRow: 24, rowToTable: 24, textToButton: 16 });
  }

  // The editor's own page (the frame's host) never gets the scale: the sheet lives in the draft's document only.
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--wf-space-1"))).toBe("");
});

test.describe("one family with Lo-fi (#569)", () => {
  let app = "";
  let inspa: ChildProcess | undefined;
  let editorUrl = "";

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    app = makeDemoCopy(".e2e-wireframe-");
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

  test("Ledgerly's Invoices at Lo-fi beside a wireframe-kit draft", async ({ page, context }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(editorUrl);
    const inFrame = page.frameLocator(APP_FRAME);
    await expectInApp(page, () => expect(inFrame.getByRole("columnheader", { name: "Status" })).toBeVisible({ timeout: 30_000 }));
    const frame = await (await page.locator(APP_FRAME).elementHandle())!.contentFrame();
    // Lo-fi the way the overlay will draw it: the kit's layer in the frame's document, on its root's attribute.
    await frame!.evaluate((css) => {
      const style = document.createElement("style");
      style.textContent = css;
      document.head.append(style);
      document.documentElement.setAttribute("data-inspa-fidelity", "lo-fi");
    }, FIDELITY_CSS);
    const lofi = await page.locator(APP_FRAME).screenshot();

    const side = await context.newPage();
    await side.setViewportSize({ width: 2300, height: 760 });
    await side.setContent(
      `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;padding:20px;display:flex;gap:20px;align-items:flex-start;background:#d8d8d8}img{display:block;max-height:700px}${WF_CSS}</style></head>` +
        `<body><img id="lofi" src="data:image/png;base64,${lofi.toString("base64")}"><div style="height:700px;overflow:hidden">${renderToStaticMarkup(screen())}</div></body></html>`,
    );
    await expect(side.locator("#lofi")).toBeVisible();
    await attach("lofi-beside-wireframe", () => side.screenshot());
    await side.close();
  });
});
