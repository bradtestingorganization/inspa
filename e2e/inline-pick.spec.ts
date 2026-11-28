// Playwright project `inline-pick` (derived from this file, see e2e/projects.mjs): the spec starts its own
// `inspa` on temp copies of the compat fixture `vite-react19` (Vite 8, React 19), once with the build plugin
// and once without it (the local proxy and the runtime lookup), and drives each in Chromium and in Firefox.
//
// E2E for #1585 and #1763. Chromium hit-tests the quote marks a `<q>` draws (`content: open-quote` / `close-quote`)
// as the block that holds them, past any inline, inline-block, button or `display: contents` wrapper, so
// pointing at the opening quote of
//
//   <div> x6 > <span> > <q>deep in a long file</q>
//
// hit the innermost `<div>`, and the hover label and the selection were that `<div>`. Firefox hits the `<q>`.
// What must hold, in both modes and both browsers, for hover (the overlay's label) and click (`inspa:select`):
// - the opening quote, the text and the closing quote of the `<q>` all pick the `<q>`, also inside a
//   `<button>`, an inline-block and a `display: contents` wrapper (#1763);
// - a `<q>` inside a `<q>`: each one's quote marks pick that one;
// - a link whose absolutely positioned `::after` lies over its `<q>` picks the link: that box is what is seen
//   and hit there (#1763);
// - a paragraph of 300 `<q>`s: hovering the opening quote of every one shows that `<q>`, not the paragraph
//   (#1763, QA on #1789: a cap on the elements looked at stopped short of the first 172);
// - everything the browser hits right picks what it picked before: a `<span>` in an `<li>`, a `<b>` in a
//   `<div>`, a `::before` string, and a `<q>` with `pointer-events: none` inside a `<button>` (the button).
// Where to point is worked out from the text inside each element (a Range), not from its box fragments: Chromium
// gives a `<q>`'s quote marks fragments of their own and Firefox does not. The spec also checks what the browser
// itself hits on the deep `<q>`'s opening quote (the `<div>` in Chromium, the `<q>` in Firefox), so the
// Chromium run is known to go through the quirk.
// The expected locations are read from the component's source, so the test follows edits to it.
//
// The fixture has its own lockfile. Its packages are installed once per lockfile into the compat harness's cache
// (scripts/compat/lib/prepare.mjs: `npm ci`, under the harness's machine-wide lock); each copy gets a
// node_modules of links to them, plus a link to this repo's @inspa/vite-plugin in plugin mode.
// Firefox is Playwright's own build; a machine without it (`npx playwright install firefox`) skips the Firefox
// runs and says so.
import type { ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, firefox, test, type FrameLocator, type Locator, type Page } from "@playwright/test";
// @ts-expect-error the compat harness is plain .mjs with no declarations
import { acquireLock, prepareLockfileFixture } from "../scripts/compat/lib/prepare.mjs";
import { APP_FRAME, expectInApp, git, killTree, product, removeDir, seedWorkspace, startInspa } from "./helpers";

const FILE = "src/qa/Pick.tsx";
const PICK = `export function Pick() {
  return (
    <section className="pick">
      <div className="deep-1">
        <div>
          <div>
            <div>
              <div>
                <div className="deep-6">
                  <span className="deep-span">
                    <q data-qa="deep">deep in a long file</q>
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      <p className="nested">
        <q data-qa="outer">
          outer words <q data-qa="inner">inner</q> more words
        </q>
      </p>
      <ul>
        <li>
          <span data-qa="li-span">a span in a list item</span> and more
        </li>
      </ul>
      <div>
        <b data-qa="bold">bold</b> in a div
      </div>
      <style>{".pick .arrow::before { content: '→ '; } .pick .cover { position: relative; } .pick .cover::after { content: ''; position: absolute; inset: 0; background: rgba(0, 0, 255, 0.15); }"}</style>
      <span className="arrow" data-qa="arrow">
        an arrow before
      </span>
      <div>
        <button type="button" data-qa="button">
          <q data-qa="button-q" style={{ pointerEvents: "none" }}>
            quoted
          </q>{" "}
          label
        </button>
      </div>
      <div>
        <button type="button">
          <q data-qa="in-button">in a button</q>
        </button>
      </div>
      <div>
        <span style={{ display: "inline-block" }}>
          <q data-qa="in-inline-block">in an inline-block</q>
        </span>
      </div>
      <div>
        <span style={{ display: "contents" }}>
          <q data-qa="in-contents">in display contents</q>
        </span>
      </div>
      <p>
        <a href="#cover" className="cover" data-qa="cover">
          <q data-qa="covered">under a link's box</q>
        </a>
      </p>
      <p data-qa="many">
        {Array.from({ length: 300 }, (_, i) => [<q key={i} data-qa={\`mq\${i}\`}>w{i}</q>, " "])}
      </p>
      <div style={{ height: 900 }} />
    </section>
  );
}
`;

/** `src/qa/Pick.tsx:<line>:<col>` of the JSX element on the line that has `marker`, read from PICK. */
function sourceOf(marker: string): string {
  const lines = PICK.split("\n");
  const line = lines.findIndex((l) => l.includes(marker));
  if (line < 0) throw new Error(`no line with ${marker} in Pick.tsx`);
  const text = lines[line]!;
  const col = text.lastIndexOf("<", text.indexOf(marker)) + 1;
  return `${FILE}:${line + 1}:${col}`;
}

/** A working copy of the fixture with Pick rendered in App, and a node_modules of links to the harness's install. */
function makeCopy(mode: "plugin" | "zero-config", modules: string): string {
  const fixture = join(product, "scripts", "compat", "test", "fixtures", "vite-react19");
  const tmp = mkdtempSync(join(product, "examples", `.e2e-inline-pick-${mode}-`));
  cpSync(fixture, tmp, { recursive: true, filter: (src) => !["node_modules", ".vite", "dist", "compat.json"].includes(basename(src)) });
  if (mode === "plugin") cpSync(join(tmp, "vite.config.plugin.ts"), join(tmp, "vite.config.ts"));
  const nm = join(tmp, "node_modules");
  mkdirSync(nm);
  // Links, not one link to the folder: Vite writes its dependency cache into node_modules/.vite.
  for (const entry of readdirSync(modules)) if (entry !== ".vite" && entry !== "@inspa") symlinkSync(join(modules, entry), join(nm, entry), "junction");
  if (mode === "plugin") {
    mkdirSync(join(nm, "@inspa"));
    symlinkSync(join(product, "packages", "vite-plugin"), join(nm, "@inspa", "vite-plugin"), "junction");
  }
  mkdirSync(join(tmp, "src", "qa"));
  writeFileSync(join(tmp, FILE), PICK);
  const app = join(tmp, "src", "App.tsx");
  const source = readFileSync(app, "utf8");
  const main = /<\/main>/.exec(source);
  if (!main) throw new Error("the fixture's App.tsx no longer has a <main>: update this spec");
  writeFileSync(app, `import { Pick } from "./qa/Pick";\n${source.slice(0, main.index)}<Pick />\n    ${source.slice(main.index)}`);
  writeFileSync(join(tmp, ".gitignore"), "node_modules\n");
  git(tmp, "init", "-q", "-b", "main");
  git(tmp, "add", "-A");
  git(tmp, "commit", "-q", "-m", "baseline", "--no-gpg-sign");
  seedWorkspace(tmp);
  return tmp;
}

/**
 * Where on `el` to point: its opening quote mark (`open`: between its box's left edge and its first text),
 * its text (`text`), its closing quote mark (`close`), or the middle of its box (`box`). Offsets from the
 * element's top-left corner, for Playwright, and the point in the frame, for `elementFromPoint`.
 */
type Spot = "open" | "text" | "close" | "box";
async function positionOf(el: Locator, spot: Spot): Promise<{ x: number; y: number; frameX: number; frameY: number }> {
  return el.evaluate((node, spot) => {
    const box = node.getBoundingClientRect();
    const range = node.ownerDocument.createRange();
    range.selectNodeContents(node);
    const text = Array.from(range.getClientRects()).filter((r) => r.width > 0);
    const first = text[0];
    const last = text.at(-1);
    const y = first ? first.top + first.height / 2 : box.top + box.height / 2;
    const x =
      spot === "open" && first ? (box.left + first.left) / 2 : spot === "close" && last ? (last.right + box.right) / 2 : spot === "text" && first ? first.left + first.width / 2 : box.left + box.width / 2;
    return { x: x - box.left, y: y - box.top, frameX: x, frameY: y };
  }, spot);
}

for (const mode of ["plugin", "zero-config"] as const) {
  test.describe(`${mode} mode`, () => {
    test.describe.configure({ mode: "serial" });
    let tmp = "";
    let inspa: ChildProcess | undefined;
    let inspaUrl = "";

    test.beforeAll(async () => {
      test.setTimeout(600_000);
      const fixture = join(product, "scripts", "compat", "test", "fixtures", "vite-react19");
      const release = (await acquireLock()) as () => Promise<void> | void;
      let modules: string;
      try {
        modules = join((prepareLockfileFixture(fixture, "vite-react19") as { workDir: string }).workDir, "node_modules");
      } finally {
        await release();
      }
      tmp = makeCopy(mode, modules);
      const started = await startInspa(tmp);
      inspa = started.child;
      inspaUrl = new URL("/?view=editor", started.url).toString();
    });

    test.afterAll(async () => {
      if (inspa) await killTree(inspa);
      if (tmp) await removeDir(tmp);
      expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
    });

    for (const browserName of ["chromium", "firefox"] as const) {
      test(`${mode}, ${browserName}: a <q>'s quote marks pick the <q>, in hover and click; every other hit is unchanged (#1585, #1763)`, async ({ page: chromiumPage }) => {
        test.setTimeout(600_000);
        if (browserName === "firefox") test.skip(!existsSync(firefox.executablePath()), "Firefox is not installed here: npx playwright install firefox");
        const browser = browserName === "firefox" ? await firefox.launch() : null;
        try {
          const page = browser ? await (await browser.newContext({ viewport: chromiumPage.viewportSize() ?? { width: 1280, height: 720 } })).newPage() : chromiumPage;
          await checkPicks(page, mode, browserName, inspaUrl);
        } finally {
          await browser?.close();
        }
      });
    }
  });
}

async function checkPicks(page: Page, mode: "plugin" | "zero-config", browserName: "chromium" | "firefox", inspaUrl: string): Promise<void> {
  await page.addInitScript(() => {
    if (window.top !== window) return;
    const w = window as unknown as { __selects: { src: string; tag: string }[]; __hovers: { tag: string; text: string }[] };
    w.__selects = [];
    w.__hovers = [];
    window.addEventListener("message", (event) => {
      const d = event.data as { type?: string; src?: unknown; tag?: unknown; element?: { tag?: unknown; text?: unknown } | null } | null;
      if (d && d.type === "inspa:select") w.__selects.push({ src: String(d.src ?? ""), tag: String(d.tag ?? "") });
      if (d && d.type === "inspa:hover" && d.element) w.__hovers.push({ tag: String(d.element.tag ?? ""), text: String(d.element.text ?? "") });
    });
  });
  await page.goto(inspaUrl);
  const app: FrameLocator = page.frameLocator(APP_FRAME);
  const q = (name: string) => app.locator(`[data-qa="${name}"]`);
  await expectInApp(page, () => expect(q("deep")).toHaveAttribute("data-inspa-src", sourceOf('data-qa="deep"'), { timeout: 30_000 }));
  // Each copy is the mode it says: the proxy's client asks for the runtime lookup, the build plugin does not.
  expect(await app.locator("html").evaluate(() => (window as unknown as { __INSPA__?: { runtimeSource?: boolean } }).__INSPA__?.runtimeSource === true)).toBe(mode === "zero-config");

  const hoverLabel = app.locator('[data-inspa-overlay="label"]').first();
  const title = app.locator("h1").first();
  const selects = () => page.evaluate(() => (window as unknown as { __selects: { src: string; tag: string }[] }).__selects);
  // The overlay connects a moment after the page shows: click the title until it reports a selection.
  await expect(async () => {
    await title.click();
    expect((await selects()).some((s) => s.src)).toBe(true);
  }).toPass({ timeout: 60_000 });

  // What the browser itself hits on the deep <q>'s opening quote: the quirk this spec is about, in Chromium only.
  await q("deep").scrollIntoViewIfNeeded();
  const at = await positionOf(q("deep"), "open");
  const raw = await q("deep").evaluate((node, p) => {
    const hit = node.ownerDocument.elementFromPoint(p.frameX, p.frameY);
    return hit === node ? "the <q>" : hit && hit.contains(node) ? `<${hit.tagName.toLowerCase()}> around it` : String(hit?.tagName);
  }, at);
  expect(raw, `${browserName} hits this on the opening quote`).toBe(browserName === "chromium" ? "<div> around it" : "the <q>");

  /** Hover `el` at `spot` and return the hover label; then click there and return the selection's src. */
  const pick = async (el: Locator, spot: Spot): Promise<{ label: string; src: string; tag: string }> => {
    const { x, y } = await positionOf(el, spot);
    const position = { x, y };
    await title.click(); // another element first: clicking the selected element again need not report it
    await page.waitForTimeout(700); // two clicks within ~500 ms are a double-click (a text edit)
    await el.hover({ position, force: true });
    await page.waitForTimeout(300);
    const label = (await hoverLabel.textContent()) ?? "";
    const seen = (await selects()).length;
    await el.click({ position, force: true });
    await expect.poll(async () => (await selects()).length, { timeout: 10_000 }).toBeGreaterThan(seen);
    await page.waitForTimeout(200); // a click can report more than once; the last message is the selection
    const last = (await selects()).at(-1)!;
    return { label, src: last.src, tag: last.tag };
  };
  const where = (src: string) => src.split(":").slice(0, 2).join(":");
  const expectPick = async (name: string, spot: Spot, expected: string, tag: string) => {
    const got = await pick(q(name), spot);
    expect.soft(got.src, `${name} at its ${spot}: the selection`).toBe(expected);
    expect.soft(got.tag, `${name} at its ${spot}: the selected tag`).toBe(tag);
    expect.soft(got.label, `${name} at its ${spot}: the hover label`).toMatch(new RegExp(` ${where(expected).replace(/[.]/g, "\\.")}$`));
  };

  // The repro: six <div>s > <span> > <q>. Chromium hits the innermost <div> on both quote marks.
  const deep = sourceOf('data-qa="deep"');
  for (const spot of ["open", "text", "close"] as const) await expectPick("deep", spot, deep, "q");

  // A <q> in a <q>: each one's quote marks pick that one (Chromium hits the <p> on both).
  await expectPick("outer", "open", sourceOf('data-qa="outer"'), "q");
  await expectPick("inner", "open", sourceOf('data-qa="inner"'), "q");
  await expectPick("inner", "close", sourceOf('data-qa="inner"'), "q");

  // Through a button, an inline-block and a display: contents wrapper (#1763): Chromium hits the <div> around them.
  for (const name of ["in-button", "in-inline-block", "in-contents"]) {
    await expectPick(name, "open", sourceOf(`data-qa="${name}"`), "q");
    await expectPick(name, "close", sourceOf(`data-qa="${name}"`), "q");
  }

  // A link whose positioned ::after lies over its <q>: the link is what is seen and hit there (#1763).
  await expectPick("covered", "open", sourceOf('data-qa="cover"'), "a");

  // Hits the browser gets right are unchanged.
  await expectPick("li-span", "box", sourceOf('data-qa="li-span"'), "span");
  await expectPick("bold", "box", sourceOf('data-qa="bold"'), "b");
  await expectPick("arrow", "open", sourceOf('data-qa="arrow"'), "span");
  // pointer-events: none hands the pointer to the button, quote marks or not.
  await expectPick("button-q", "open", sourceOf('data-qa="button"'), "button");
  await expectPick("button-q", "text", sourceOf('data-qa="button"'), "button");

  // 300 <q>s in one paragraph: move the mouse over the opening quote of each in turn (#1763). Each move onto
  // a new element posts `inspa:hover` with that element's text, so the last one must be the <q>'s (`w<i>`).
  const frameBox = (await page.locator(APP_FRAME).boundingBox())!;
  const scale = frameBox.width / (await app.locator("html").evaluate(() => window.innerWidth));
  /** The opening quote of `mq<i>`, in the frame, scrolled to the frame's upper half (the canvas toolbar floats over its bottom; Pick ends in a spacer so it can scroll). */
  const quoteMark = (i: number) =>
    q(`mq${i}`).evaluate((node) => {
      const inView = () => {
        const b = node.getBoundingClientRect();
        return b.top > 40 && b.bottom < window.innerHeight * 0.5;
      };
      if (!inView()) node.scrollIntoView({ block: "start" });
      if (!inView()) window.scrollBy(0, -80);
      const box = node.getBoundingClientRect();
      const range = node.ownerDocument.createRange();
      range.selectNodeContents(node);
      const text = range.getClientRects()[0]!;
      return { x: (box.left + text.left) / 2, y: text.top + text.height / 2 };
    });
  const lastHover = () => page.evaluate(() => (window as unknown as { __hovers: { tag: string; text: string }[] }).__hovers.at(-1));
  const wrong: string[] = [];
  for (let i = 0; i < 300; i++) {
    const at = await quoteMark(i);
    await page.mouse.move(frameBox.x + at.x * scale, frameBox.y + at.y * scale);
    const ok = await expect
      .poll(async () => (await lastHover())?.text, { timeout: 1_000, intervals: [20, 50, 100] })
      .toBe(`w${i}`)
      .then(() => true)
      .catch(() => false);
    if (!ok) {
      const px = frameBox.x + at.x * scale;
      const py = frameBox.y + at.y * scale;
      // What the Inspa page has at that point: the app frame, or something of the UI over it.
      const over = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName ?? "nothing", { x: px, y: py });
      wrong.push(`mq${i}: hovered <${(await lastHover())?.tag}> "${(await lastHover())?.text}" (the Inspa page has ${over} there)`);
    }
  }
  expect(wrong, "opening quotes of the 300 <q>s that hovered something else").toEqual([]);
  // And a click on the first one's quote mark selects it.
  await expectPick("mq0", "open", sourceOf("data-qa={`mq"), "q");
}
