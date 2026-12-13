// V3-08 Composer (master doc › Canvas screens › V3-08 Composer and deciding), the e2e half of its test table, first
// half (P6a of #1089): T-CM-06 rest, T-CM-07 tools, T-CM-08 focus morph, T-CM-12 send, T-CM-17 axe (rest, open). The
// deciding rows (T-CM-13, T-CM-14) and suggestions, menus, voice and pictures (T-CM-10, 11, 15, 16) land in P6b.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
  sections: [],
  flows: [],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-v3-composer-");
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

const FRAME = `[data-frame="s1"] iframe.ed-app`;

async function open(page: Page) {
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
    } catch {
      /* private window */
    }
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("composer")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(FRAME)).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
}

async function box(l: Locator) {
  const b = await l.boundingBox();
  expect(b, "a box").toBeTruthy();
  return b!;
}

/** The free canvas: from the left island's right edge to the inspector's left edge (or the window's). */
async function freeCanvas(page: Page) {
  return page.evaluate(() => {
    const rail = document.querySelector(".ed-rail")?.getBoundingClientRect();
    const insp = document.querySelector('[data-testid="editor-inspector"]')?.getBoundingClientRect();
    return { left: rail ? rail.right : 0, right: insp ? insp.left : innerWidth };
  });
}

async function expectCentred(page: Page) {
  await expect(async () => {
    const c = await box(page.getByTestId("composer"));
    const f = await freeCanvas(page);
    expect(Math.abs(c.x + c.width / 2 - (f.left + f.right) / 2)).toBeLessThanOrEqual(1);
    expect(c.x).toBeGreaterThanOrEqual(f.left + 11);
    expect(c.x + c.width).toBeLessThanOrEqual(f.right - 11);
  }).toPass({ timeout: 5000 });
}

async function selectPill(page: Page) {
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
  await expect(async () => {
    const f = await page.locator(FRAME).evaluate((el: HTMLIFrameElement) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
    });
    const r = await page
      .frameLocator(FRAME)
      .locator(".invoice-table .pill--overdue")
      .first()
      .evaluate((el) => {
        const b = el.getBoundingClientRect();
        return { x: b.left + 8, y: b.top + b.height / 2 };
      });
    await page.mouse.move(5, 5);
    await page.mouse.move(f.x + r.x * f.k, f.y + r.y * f.k);
    await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill", { timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  await page.mouse.down();
  await page.mouse.up();
  // CM-3 (#1310): the chip reads the like-this count the overlay publishes (layers/matchingCount.ts likeThisCount).
  await expect(page.getByTestId("composer-target")).toHaveText(/^StatusPill · \d+$/, { timeout: 15_000 });
}

test("T-CM-06: one island, centred in the free canvas, 12 px off the bottom, 52 px tall; panel and inspector re-centre it", async ({ page }) => {
  await open(page);
  const composer = page.getByTestId("composer");
  // The tools are inside the composer: one island, not two.
  await expect(composer.getByTestId("composer-tools-island")).toHaveCount(1);
  await expect(composer.getByTestId("composer-tools")).toHaveCount(1);
  await expect(composer).toHaveAttribute("data-state", "rest");
  const c = await box(composer);
  expect(Math.abs(c.height - 52)).toBeLessThanOrEqual(1);
  expect(Math.abs(900 - (c.y + c.height) - 12)).toBeLessThanOrEqual(1);
  expect(Math.abs(c.width - 520)).toBeLessThanOrEqual(1);
  await expectCentred(page);
  // The side panel opens: the free canvas narrows and the capsule re-centres in it.
  await page.getByTestId("rail-screens").click();
  // V3-06 (P4): the rail and its panel are one island, editor-side, whose data-state says it is open.
  await expect(page.getByTestId("editor-side")).toHaveAttribute("data-state", "open");
  await expectCentred(page);
  // And the inspector: select the pill.
  await selectPill(page);
  await expect(page.getByTestId("editor-inspector")).toHaveAttribute("data-state", "open", { timeout: 15_000 });
  await expectCentred(page);
  // The chip names the component, never App or a tag; its glyph is its kind.
  await expect(page.getByTestId("composer-target")).toHaveAttribute("data-kind", "component");
  await expect(page.getByTestId("composer-input")).toHaveAttribute("placeholder", "Describe a change");
});

test("T-CM-07: V and I move the one tool pill; aria-pressed follows; the keys type while the input has focus", async ({ page }) => {
  await open(page);
  const pill = page.locator('[data-glide="tool-pill"]');
  await expect(pill).toHaveCount(1);
  const select = page.getByTestId("composer-tool-select");
  const interact = page.getByTestId("composer-tool-interact");
  await expect(select).toHaveAttribute("aria-pressed", "true");
  const under = async (b: Locator) =>
    expect(async () => {
      const [p, t] = await Promise.all([box(pill), box(b)]);
      expect(Math.abs(p.x - t.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(p.width - t.width)).toBeLessThanOrEqual(1);
    }).toPass({ timeout: 3000 });
  await under(select);
  // Keys belong to the canvas: I picks Interact, V picks Select.
  await page.mouse.click(700, 60);
  await page.keyboard.press("i");
  await expect(interact).toHaveAttribute("aria-pressed", "true");
  await expect(select).toHaveAttribute("aria-pressed", "false");
  await under(interact);
  await page.keyboard.press("v");
  await expect(select).toHaveAttribute("aria-pressed", "true");
  await under(select);
  // A click moves it too.
  await interact.click();
  await expect(interact).toHaveAttribute("aria-pressed", "true");
  await under(interact);
  await select.click();
  await under(select);
  // With the input focused, I is a letter.
  await page.getByTestId("composer-input").click();
  await page.keyboard.type("i");
  await expect(page.getByTestId("composer-input")).toHaveValue("i");
  await expect(select).toHaveAttribute("aria-pressed", "true");
});

test("#1310 tools: after R one tool is pressed (Rectangle), not Draw and Rectangle both filled", async ({ page }) => {
  await open(page);
  await page.mouse.click(700, 60);
  await page.keyboard.press("r");
  const strip = page.getByTestId("composer-draw-strip");
  await expect(strip).toBeVisible();
  await expect(strip.locator('[aria-pressed="true"]')).toHaveCount(1);
  await expect(page.getByTestId("composer-draw-rect")).toHaveAttribute("aria-pressed", "true");
  // Exactly one key in the strip is filled: the picked tool's.
  const filled = await strip.locator(".v-ib").evaluateAll((els) =>
    els
      .filter((el) => {
        const bg = getComputedStyle(el).backgroundColor;
        return bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent";
      })
      .map((el) => el.getAttribute("data-testid")),
  );
  expect(filled).toEqual(["composer-draw-rect"]);
  await page.keyboard.press("Escape");
});

test('T-CM-10 (#1310): "/st" narrows to /states, ≤ 6 rows, Tab inserts it; no row repeats the prompt', async ({ page }) => {
  await open(page);
  const input = page.getByTestId("composer-input");
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("/");
  const sugg = page.getByTestId("composer-sugg");
  await expect(sugg).toBeVisible();
  expect(await sugg.locator('[role="option"]').count()).toBeLessThanOrEqual(6);
  for (const name of ["tidy", "states", "a11y"]) await expect(page.getByTestId(`composer-row-command-${name}`)).toBeVisible();
  await page.keyboard.type("st");
  await expect(sugg.locator('[role="option"]')).toHaveCount(1);
  await expect(page.getByTestId("composer-row-command-states")).toHaveAttribute("aria-selected", "true");
  await expect(input).toHaveAttribute("aria-activedescendant", "composer-row-0");
  await page.keyboard.press("Tab");
  await expect(input).toHaveValue("/states ");
  await expect(input).toBeFocused();
  // Plain words list no row that repeats them.
  await input.fill("");
  await page.keyboard.type("Make the table denser");
  await expect(page.getByTestId("composer-row-prompt")).toHaveCount(0);
  await expect(page.getByTestId("composer-sugg")).toHaveCount(0);
});

test("T-CM-10 (#1310): the / list is 300 px, grows from the caret's x, and one highlight pill glides with ↓ and hover", async ({ page }) => {
  await open(page);
  const input = page.getByTestId("composer-input");
  await page.keyboard.press("ControlOrMeta+k");
  // A leading space: the / (commands start the prompt) sits past the field's left edge, so the anchor is the caret.
  await page.keyboard.type(" /");
  const sugg = page.getByTestId("composer-sugg");
  await expect(sugg).toBeVisible();
  // Settled: the card's morph and the list's enter are done.
  await page.waitForTimeout(700);
  const caretX = await input.evaluate((el: HTMLTextAreaElement) => {
    // Where the / is drawn: the text before it, measured in a span set in the field's font.
    const css = getComputedStyle(el);
    const probe = document.createElement("span");
    probe.style.font = css.font;
    probe.style.letterSpacing = css.letterSpacing;
    probe.style.position = "absolute";
    probe.style.visibility = "hidden";
    probe.style.whiteSpace = "pre";
    probe.textContent = el.value.slice(0, el.value.indexOf("/"));
    document.body.appendChild(probe);
    const w = probe.getBoundingClientRect().width;
    probe.remove();
    return el.getBoundingClientRect().left + parseFloat(css.paddingLeft) + parseFloat(css.borderLeftWidth) + w;
  });
  const box = (await sugg.boundingBox())!;
  expect(Math.abs(box.x - caretX)).toBeLessThanOrEqual(4);
  expect(Math.round(box.width)).toBe(300);
  expect(await sugg.locator('[role="option"]').count()).toBeLessThanOrEqual(6);
  // One pill, on the highlighted row; ↓ moves aria-activedescendant and the pill follows.
  const pill = sugg.locator('[data-glide="list-hover"]');
  await expect(pill).toHaveCount(1);
  const onRow = async () => {
    const id = await input.getAttribute("aria-activedescendant");
    return (await page.locator(`#${id}`).boundingBox())!;
  };
  await expect.poll(async () => Math.abs((await pill.boundingBox())!.y - (await onRow()).y)).toBeLessThanOrEqual(2);
  const before = await input.getAttribute("aria-activedescendant");
  await page.keyboard.press("ArrowDown");
  await expect(input).not.toHaveAttribute("aria-activedescendant", before ?? "");
  await expect.poll(async () => Math.abs((await pill.boundingBox())!.y - (await onRow()).y)).toBeLessThanOrEqual(2);
  // Hover highlights the row under the pointer: still one pill, on that row.
  const third = sugg.locator('[role="option"]').nth(2);
  await third.hover();
  await expect(third).toHaveAttribute("aria-selected", "true");
  await expect.poll(async () => Math.abs((await pill.boundingBox())!.y - (await third.boundingBox())!.y)).toBeLessThanOrEqual(2);
  await expect(sugg.locator('[data-glide="list-hover"]')).toHaveCount(1);
  // Narrowing keeps the list where the / was typed.
  await page.keyboard.type("st");
  await expect(sugg.locator('[role="option"]')).toHaveCount(1);
  expect(Math.abs((await sugg.boundingBox())!.x - box.x)).toBeLessThanOrEqual(1);
  // A row hovered before narrowing never leaves the list without its highlight: /states is it, and Tab inserts it.
  await expect(page.getByTestId("composer-row-command-states")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Tab");
  await expect(input).toHaveValue("/states ");
});

test("#1310: Ctrl+A then Backspace empties the input; a cleared /st never prefixes the next prompt", async ({ page }) => {
  await open(page);
  const input = page.getByTestId("composer-input");
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("/st");
  await expect(input).toHaveValue("/st");
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Backspace");
  await expect(input).toHaveValue("");
  await expect(page.getByTestId("composer-sugg")).toHaveCount(0);
  await page.keyboard.type("calmer header");
  await expect(input).toHaveValue("calmer header");
  // And with the platform's own select-all key too.
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await expect(input).toHaveValue("");
});

test("#1310 controls row: sans chips, ×3 on is an ink fill and the hint says ↵ 3 options; mode words as drawn", async ({ page }) => {
  await open(page);
  await page.keyboard.press("ControlOrMeta+k");
  const x3 = page.getByTestId("composer-x3");
  await expect(x3).toBeVisible();
  const font = await x3.evaluate((el) => getComputedStyle(el).fontFamily);
  expect(font).not.toMatch(/mono/i);
  await x3.click();
  await expect(x3).toHaveAttribute("aria-pressed", "true");
  const [bg, ink] = await x3.evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el).getPropertyValue("--ink").trim()]);
  expect(bg).not.toBe("rgba(0, 0, 0, 0)");
  expect(ink.length).toBeGreaterThan(0);
  await expect(page.getByTestId("composer-hint")).toHaveText("↵ 3 options");
  await page.getByTestId("composer-mode").click();
  const menu = page.getByTestId("composer-mode-menu");
  for (const [m, word] of [
    ["visual", "Visual only"],
    ["ask", "Ask first"],
    ["auto", "Anything"],
  ] as const)
    await expect(menu.getByTestId(`composer-mode-${m}`)).toContainText(word);
  // CM-8: top to bottom as drawn; MO-CM-8: one highlight pill glides to the row under the pointer.
  const rows = menu.locator('[role="menuitemradio"]');
  expect(await rows.evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")))).toEqual([
    "composer-mode-visual",
    "composer-mode-ask",
    "composer-mode-auto",
  ]);
  const pill = menu.locator('[data-glide="list-hover"]');
  await expect(pill).toHaveCount(1);
  await rows.nth(1).hover();
  await expect(pill).toHaveAttribute("data-on", "");
  await expect(async () => {
    const [p, r] = await Promise.all([pill.boundingBox(), rows.nth(1).boundingBox()]);
    expect(Math.abs(p!.y - r!.y)).toBeLessThanOrEqual(1);
  }).toPass({ timeout: 3000 });
});

test.describe("motion on", () => {
  test.use({ reducedMotion: "no-preference" });

  test("T-CM-08: ⌘K rises into the card (opening → open), its bottom edge stays; Esc sinks it back and gives keys to the canvas", async ({ page }) => {
    await open(page);
    const composer = page.getByTestId("composer");
    const card = page.getByTestId("composer-box");
    const before = await box(composer);
    const seen = page.evaluate(
      () =>
        new Promise<string[]>((resolve) => {
          const out: string[] = [];
          const t0 = performance.now();
          const tick = () => {
            const el = document.querySelector<HTMLElement>('[data-testid="composer-box"]');
            const s = `${el?.dataset.state}/${el?.dataset.motion}`;
            if (out.at(-1) !== s) out.push(s);
            if (el?.dataset.state === "open" || performance.now() - t0 > 10_000) return resolve(out);
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }),
    );
    await page.keyboard.press("ControlOrMeta+k");
    const states = await seen;
    expect(states, states.join(" ")).toContain("opening/glide");
    await expect(card).toHaveAttribute("data-state", "open");
    await expect(composer).toHaveAttribute("data-state", "open");
    const after = await box(composer);
    expect(Math.abs(after.y + after.height - (before.y + before.height))).toBeLessThanOrEqual(1);
    expect(after.width).toBeGreaterThan(before.width);
    // The tools step aside inside the card.
    await expect(page.getByTestId("composer-tools-island")).toHaveAttribute("data-hidden", "");
    await page.keyboard.press("Escape");
    await expect(composer).toHaveAttribute("data-state", "rest");
    await expect(card).toHaveAttribute("data-state", "closed");
    await expect(page.getByTestId("composer-tools-island")).not.toHaveAttribute("data-hidden", "");
    expect(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="composer"]'))).toBe(false);
  });

  test("T-CM-12: ↵ with a selection flies one drop to it, the composer rests with focus in the input, and a run starts", async ({ page }) => {
    await open(page);
    await selectPill(page);
    const input = page.getByTestId("composer-input");
    await input.click();
    await page.keyboard.type("make overdue impossible to miss, but calm");
    await page.evaluate(() => {
      const w = window as unknown as { __flights: number; __shapes: string[]; __live: boolean };
      w.__flights = 0;
      w.__shapes = [];
      w.__live = false;
      new MutationObserver((ms) => {
        for (const m of ms) {
          for (const n of Array.from(m.addedNodes)) if ((n as HTMLElement).dataset?.testid === "composer-flight") w.__flights++;
          if (m.type === "attributes" && (m.target as HTMLElement).dataset.testid === "composer")
            w.__shapes.push((m.target as HTMLElement).dataset.state ?? "");
        }
        // The run is born: the target's frame wears the aura (or the runs live region announces it).
        if (
          document.querySelector('[data-testid="editing-live"][data-state="open"]') ||
          document.querySelector('[data-testid="runs-live"]')?.textContent?.trim()
        ) {
          w.__live = true;
        }
      }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["data-state"] });
    });
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("composer-flight")).toHaveCount(1);
    await expect(page.getByTestId("composer-flight")).toHaveCount(0, { timeout: 5000 });
    const { flights, shapes } = await page.evaluate(() => {
      const w = window as unknown as { __flights: number; __shapes: string[] };
      return { flights: w.__flights, shapes: w.__shapes };
    });
    expect(flights, "exactly one drop").toBe(1);
    expect(shapes).toContain("sending");
    await expect(page.getByTestId("composer")).toHaveAttribute("data-state", "rest");
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("");
    // The run was born: the target was edited live (the aura's live region named it), even if the fake run has landed since.
    await expect.poll(() => page.evaluate(() => (window as unknown as { __live: boolean }).__live), { timeout: 15_000 }).toBe(true);
  });
});

test("T-CM-12 (reduced motion): no drop is ever created; the composer still rests after the send", async ({ page }) => {
  await open(page);
  await selectPill(page);
  await page.evaluate(() => {
    const w = window as unknown as { __flights: number };
    w.__flights = 0;
    new MutationObserver((ms) => {
      for (const m of ms) for (const n of Array.from(m.addedNodes)) if ((n as HTMLElement).dataset?.testid === "composer-flight") w.__flights++;
    }).observe(document.body, { subtree: true, childList: true });
  });
  await page.getByTestId("composer-input").click();
  await page.keyboard.type("bolder pill");
  await page.keyboard.press("Enter");
  // "rest" follows the "landed" event, which comes after the drop (if any) has flown: by now any flight was created.
  await expect(page.getByTestId("composer")).toHaveAttribute("data-state", "rest");
  expect(await page.evaluate(() => (window as unknown as { __flights: number }).__flights)).toBe(0);
});

test("T-CM-17: axe finds nothing on the composer at rest and open; every button has a name", async ({ page }) => {
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await open(page);
    const rest = await new AxeBuilder({ page }).include('[data-testid="composer"]').analyze();
    expect(rest.violations.map((v) => `${scheme} rest ${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
    await page.keyboard.press("ControlOrMeta+k");
    await expect(page.getByTestId("composer")).toHaveAttribute("data-state", "open");
    await page.keyboard.type("x");
    const opened = await new AxeBuilder({ page }).include('[data-testid="composer"]').analyze();
    expect(opened.violations.map((v) => `${scheme} open ${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
    const unnamed = await page
      .getByTestId("composer")
      .locator("button")
      .evaluateAll((bs) => bs.filter((b) => !(b.getAttribute("aria-label") || b.textContent?.trim())).length);
    expect(unnamed).toBe(0);
  }
});

// ---- P6b: deciding (MO-CM-12..15) ----

/** Selects a StatusPill and asks for three options with ⌘↵ (the fake agent's /api/variants); waits for the decide strip. */
async function askForThree(page: Page, prompt: string) {
  await selectPill(page);
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type(prompt);
  await page.keyboard.press("ControlOrMeta+Enter");
  const strip = page.getByTestId("composer-decide");
  await expect(strip).toBeVisible({ timeout: 180_000 });
  return strip;
}

test("T-CM-13: ⌘↵ makes three options; the composer becomes the decide strip; 2 previews B, centred; ↵ picks B", async ({ page }) => {
  test.setTimeout(300_000);
  await open(page);
  const strip = await askForThree(page, "Three takes on a denser table");
  await expect(page.getByTestId("composer")).toHaveAttribute("data-state", "deciding");
  await expect(strip).toHaveAttribute("role", "radiogroup");
  await expect(strip).toHaveAccessibleName("Pick an option");
  const options = strip.getByTestId("composer-decide-option");
  await expect(options).toHaveCount(3);
  expect(await options.evaluateAll((els) => els.map((e) => e.getAttribute("data-letter")))).toEqual(["A", "B", "C"]);
  await expect(strip.getByTestId("run-option-metrics")).toHaveCount(3);
  await expect(options.nth(0)).toHaveAttribute("aria-checked", "true");
  // Three option frames right of the original.
  await expect(page.locator('[data-frame^="option-"]')).toHaveCount(3, { timeout: 60_000 });
  // #1310 (audit #1299 saw "Option A" printed over Settings): no option frame covers another frame, and no frame
  // header's words (name, route, chips) touch another header's.
  const layout = await page.evaluate(() => {
    const rect = (e: Element) => {
      const b = e.getBoundingClientRect();
      return { x: b.left, y: b.top, r: b.right, b: b.bottom };
    };
    const frames = Array.from(document.querySelectorAll<HTMLElement>(".ed-fr[data-frame]")).map((e) => ({ id: e.dataset.frame!, ...rect(e) }));
    const words = Array.from(document.querySelectorAll('[data-testid="editor-frame-header"]')).map((h) =>
      Array.from(h.children)
        .filter((c) => (c.textContent ?? "").trim())
        .map((c) => ({ text: c.textContent!.trim(), ...rect(c) })),
    );
    return { frames, words };
  });
  type R = { x: number; y: number; r: number; b: number };
  const meets = (a: R, b: R) => a.x < b.r && b.x < a.r && a.y < b.b && b.y < a.b;
  for (const o of layout.frames.filter((f) => f.id.startsWith("option-")))
    for (const f of layout.frames) if (f.id !== o.id) expect(meets(o, f), `${o.id} covers ${f.id}`).toBe(false);
  expect(layout.words.length).toBeGreaterThanOrEqual(4);
  layout.words.forEach((hw, i) =>
    layout.words.forEach((other, j) => {
      if (j <= i) return;
      for (const a of hw) for (const b of other) expect(meets(a, b), `"${a.text}" overprints "${b.text}"`).toBe(false);
    }),
  );
  // 2 previews B: B checked, its frame selected and the others dimmed; the ring glides onto B.
  await page.mouse.click(5, 450);
  await page.keyboard.press("2");
  await expect(options.nth(1)).toHaveAttribute("aria-checked", "true");
  const bFrame = await page.locator('[data-frame^="option-"]').evaluateAll((els) => {
    const xs = els.map((e) => (e as HTMLElement).dataset.frame!);
    return xs;
  });
  expect(bFrame).toHaveLength(3);
  await expect(page.locator('[data-frame^="option-"][data-dim]')).toHaveCount(2);
  const previewed = page.locator('[data-frame^="option-"]:not([data-dim])');
  await expect(previewed).toHaveCount(1);
  await expect(previewed).toHaveAttribute("data-selected", "");
  await expect(page.getByTestId("composer-decide-live")).toHaveText(/^Previewing B/);
  await expect(async () => {
    const [ring, card] = await Promise.all([box(strip.locator('[data-glide="decide-ring"]')), box(options.nth(1))]);
    expect(Math.abs(ring.x - card.x)).toBeLessThanOrEqual(1);
  }).toPass({ timeout: 3000 });
  // The camera brought B into the canvas, centred in the free canvas (±8 px) once it settles.
  await expect(async () => {
    const b = await box(previewed);
    const f = await freeCanvas(page);
    expect(Math.abs(b.x + b.width / 2 - (f.left + f.right) / 2)).toBeLessThanOrEqual(8);
  }).toPass({ timeout: 5000 });
  // ↵ picks B: the host's pick goes out, the strip sinks back into the capsule, and the toast says what was kept.
  const continued = page.waitForResponse((r) => r.url().endsWith("/api/variants/continue") && r.request().method() === "POST", { timeout: 180_000 });
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("composer")).toHaveAttribute("data-state", "rest");
  await expect(page.getByTestId("composer-decide")).toHaveCount(0);
  await expect(page.getByTestId("editor-toast").filter({ hasText: "Picked B. 2 kept as explore drafts" })).toBeVisible();
  // The pick lands on the server (the server holds one variants request at a time, so the next ×3 waits for this).
  expect((await continued).ok()).toBe(true);
});

test("T-CM-14: Esc while deciding keeps all three as explore drafts and leaves the original", async ({ page }) => {
  test.setTimeout(300_000);
  await open(page);
  await askForThree(page, "Three takes on the header");
  await expect(page.locator('[data-frame^="option-"]')).toHaveCount(3, { timeout: 60_000 });
  await page.mouse.click(5, 450);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("composer")).toHaveAttribute("data-state", "rest");
  await expect(page.getByTestId("composer-decide")).toHaveCount(0);
  await expect(page.getByTestId("editor-toast").filter({ hasText: "Kept 3 as explore drafts" })).toBeVisible();
  // Nothing was picked: the original is there and the three options stay on the canvas as drafts.
  await expect(page.locator('[data-frame="s1"]')).toHaveCount(1);
  await expect(page.locator('[data-frame^="option-"]')).toHaveCount(3);
  await expect(page.locator("[data-frame][data-dim]")).toHaveCount(0);
});
