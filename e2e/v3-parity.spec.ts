// V3-13 Parity pass against V3-Editor (master doc › Canvas screens › V3-13; #1089 P12). Runs T-PAR-01..08 across
// both light and dark themes on examples/ledgerly with FakeAgent (INSPA_AGENT=fake).
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { fakeHold, type FakeHold } from "./fake-hold";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
  ],
  sections: [],
  flows: [],
};
const REL = "src/billing/InvoiceTable.tsx";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";
let hold: FakeHold | undefined;
let selection: { src: string; component: string; tag: string; text: string };

test.describe.configure({ mode: "default" });
test.use({ reducedMotion: "no-preference" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-v3-parity-");
  seedWorkspace(app, WORKSPACE);
  hold = fakeHold(app);
  hold.release();
  const lines = readFileSync(join(app, REL), "utf8").split(/\r?\n/);
  const at = lines.findIndex((l) => l.includes("<th") && l.includes("Status")) + 1;
  expect(at).toBeGreaterThan(0);
  selection = { src: `${REL}:${at}:11`, component: "InvoiceTable", tag: "th", text: "Status" };
  const started = await startInspa(app, hold.env);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  hold?.release();
  if (inspa) await killTree(inspa);
  hold?.remove();
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

const INVOICES_FRAME = `[data-frame="s2"] iframe.ed-app`;

async function open(page: Page, scheme: "light" | "dark") {
  await page.emulateMedia({ colorScheme: scheme });
  await page.addInitScript((s) => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
      // The first-edit hint (#1393) would sit over the canvas top: these pictures are of a project already used.
      localStorage.setItem("inspa.hint.first-edit.ledgerly", "1");
      localStorage.setItem("inspa:chrome-theme", s);
    } catch {
      /* private window */
    }
  }, scheme);
  await page.route("**/api/drafts/file", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ repoLinked: true }) }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.locator("html")).toHaveAttribute("data-theme", scheme, { timeout: 30_000 });
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
  await expect(page.getByTestId("editor-app-state")).toHaveText("Running", { timeout: 30_000 });
}

async function box(l: Locator) {
  const b = await l.boundingBox();
  expect(b, "expected visible bounding box").toBeTruthy();
  return b!;
}

interface Rect {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

function overlaps(a: Rect, b: Rect, tol = 0.5): boolean {
  return a.x < b.x + b.width - tol && a.x + a.width > b.x + tol && a.y < b.y + b.height - tol && a.y + a.height > b.y + tol;
}

async function selectPill(page: Page) {
  await expect(page.locator(INVOICES_FRAME)).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await expect(page.frameLocator(INVOICES_FRAME).locator(".invoice-table .pill--overdue").first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
  await expect(async () => {
    const f = await page.locator(INVOICES_FRAME).evaluate((el: HTMLIFrameElement) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
    });
    const r = await page
      .frameLocator(INVOICES_FRAME)
      .locator(".invoice-table .pill--overdue")
      .first()
      .evaluate((el) => {
        const b = el.getBoundingClientRect();
        return { x: b.left + 8, y: b.top + b.height / 2 };
      });
    const at = { x: f.x + r.x * f.k, y: f.y + r.y * f.k };
    await page.mouse.move(5, 5);
    await page.mouse.move(at.x, at.y);
    await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill", { timeout: 1500 });
  }).toPass({ timeout: 25_000 });
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.getByTestId("editor-inspector")).toHaveAttribute("data-state", "open", { timeout: 15_000 });
}

async function collectChromeBoxes(page: Page): Promise<Rect[]> {
  return page.evaluate(() => {
    const out: Rect[] = [];
    const pick = (name: string, el: Element | null) => {
      if (!el) return;
      if (el.hasAttribute("data-hidden")) return;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) < 0.05) return;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return;
      out.push({ name, x: r.x, y: r.y, width: r.width, height: r.height });
    };
    pick("project-island", document.querySelector('[data-testid="project-island"]'));
    pick("people-island", document.querySelector('[data-testid="people-island"]'));
    pick("editor-side", document.querySelector('[data-testid="editor-side"]'));
    pick("editor-inspector", document.querySelector('[data-testid="editor-inspector"]'));
    const runs = document.querySelector('[data-testid="runs-stack"]');
    if (runs && runs.children.length > 0) pick("runs-stack", runs);
    pick("composer", document.querySelector('[data-testid="composer"]'));
    document.querySelectorAll('[data-testid="editor-toast"]').forEach((t, i) => pick(`editor-toast-${i}`, t));
    pick("editor-selbar", document.querySelector('[data-testid="editor-selbar"]'));
    return out;
  });
}

function assertNoOverlaps(rects: Rect[], context: string) {
  const hits: string[] = [];
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      if (overlaps(rects[i]!, rects[j]!)) {
        hits.push(`${rects[i]!.name} overlaps ${rects[j]!.name}`);
      }
    }
  }
  expect(hits, `${context}: overlapping chrome rects`).toEqual([]);
}

// T-PAR-07: each state is compared against its committed baseline (e2e/v3-parity.spec.ts-snapshots, 12 pictures,
// maxDiffPixelRatio 0.01). The apps inside the frames are hidden, not masked: they load and move on their own, and
// the editor around them is what is under test; a mask would paint over the chrome that sits above the frames.
// The same picture is also written out for the polish evidence.
async function shot(page: Page, scheme: "light" | "dark", state: string, testInfo: import("@playwright/test").TestInfo) {
  const name = `parity-${state}-${scheme}.png`;
  const hideApps = await page.addStyleTag({ content: ":is(iframe.ed-app, .ed-snap) { visibility: hidden !important; }" });
  try {
    // Counts (History, Send to dev, the rail's checks badge) depend on how many runs this worker's app has seen.
    const counts = page.locator('.v-count, [data-testid="editor-steps-count"], [data-testid="editor-handoff-count"]');
    await expect(page).toHaveScreenshot(name, { mask: [counts], animations: "disabled", caret: "hide", maxDiffPixelRatio: 0.01 });
  } finally {
    await hideApps.evaluate((el) => (el as Element).remove());
  }
  const buf = await page.screenshot({ animations: "disabled", caret: "hide" });
  expect(buf.byteLength, `${name} PNG non-empty`).toBeGreaterThan(5000);
  const dir = process.env.INSPA_POLISH_DIR || testInfo.outputPath("parity-shots");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), buf);
}

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} theme`, () => {
    test("T-PAR-01: 1440x900 island, rail, inspector, and composer coordinates & radii", async ({ page }) => {
      test.setTimeout(90_000);
      await open(page, scheme);

      const proj = await box(page.getByTestId("project-island"));
      const people = await box(page.getByTestId("people-island"));
      const comp = await box(page.getByTestId("composer"));

      expect(Math.round(proj.x)).toBe(12);
      expect(Math.round(proj.y)).toBe(12);
      expect(Math.round(proj.height)).toBe(44);

      expect(Math.round(people.y)).toBe(12);
      expect(Math.round(1440 - (people.x + people.width))).toBe(12);
      expect(Math.round(people.height)).toBe(44);

      for (const testid of ["project-island", "people-island", "editor-side"] as const) {
        await expect(page.getByTestId(testid)).toHaveCSS("border-radius", "14px");
      }

      // Select StatusPill first (canvas is at 49% > 40% LOD) -> inspector opens at y=64 to bottom=888.
      await selectPill(page);
      await expect(page.getByTestId("editor-inspector")).toHaveCSS("border-radius", "14px");
      const insp = await box(page.getByTestId("editor-inspector"));
      expect(Math.round(insp.y)).toBe(64);
      expect(Math.round(900 - (insp.y + insp.height))).toBe(12);
      expect(Math.round(1440 - (insp.x + insp.width))).toBe(12);

      // Open Screens (⌘1): at 1440x900 both side island and inspector stay open; side spans y=64..888, composer is centered between them.
      await page.keyboard.press("ControlOrMeta+Digit1");
      await expect(page.getByTestId("editor-side")).toHaveAttribute("data-open", "", { timeout: 10_000 });
      await expect(page.getByTestId("editor-side")).toHaveAttribute("data-state", "open", { timeout: 10_000 });
      const side = await box(page.getByTestId("editor-side"));
      expect(Math.round(side.x)).toBe(12);
      expect(Math.round(side.y)).toBe(64);
      expect(Math.round(900 - (side.y + side.height))).toBe(12);

      const compOpen = await box(page.getByTestId("composer"));
      expect(Math.round(comp.height)).toBe(52);
      expect(Math.round(compOpen.height)).toBe(52);
      expect(Math.round(900 - (compOpen.y + compOpen.height))).toBe(12);
      await expect(async () => {
        const c = await box(page.getByTestId("composer"));
        const s = await box(page.getByTestId("editor-side"));
        const i = await box(page.getByTestId("editor-inspector"));
        const safeMid = (s.x + s.width + i.x) / 2;
        expect(Math.abs(c.x + c.width / 2 - safeMid)).toBeLessThanOrEqual(1);
      }).toPass({ timeout: 5000 });
    });

    test("T-PAR-02 & T-PAR-04: Shift+1 fits all frames inside safe area and every frame header is uncovered", async ({ page }) => {
      test.setTimeout(90_000);
      await open(page, scheme);
      await selectPill(page);
      await page.keyboard.press("ControlOrMeta+Digit1");
      await expect(page.getByTestId("editor-side")).toHaveAttribute("data-state", "open", { timeout: 10_000 });
      await page.evaluate(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "!", code: "Digit1", shiftKey: true, bubbles: true })));

      await expect(async () => {
        const chrome = await collectChromeBoxes(page);
        const result = await page.evaluate((chromeBoxes: Rect[]) => {
          const frames = Array.from(document.querySelectorAll('[data-testid="editor-frame"]')).map((el) => {
            const r = el.getBoundingClientRect();
            const hdr = el.querySelector('[data-testid="editor-frame-header"]');
            const hr = hdr?.getBoundingClientRect() ?? null;
            const appEl = el.querySelector("iframe.ed-app");
            const ar = appEl?.getBoundingClientRect() ?? null;
            let hitOk = false;
            if (hr && hdr) {
              const pt = document.elementFromPoint(hr.x + hr.width / 2, hr.y + hr.height / 2);
              hitOk = !!pt && (pt === hdr || hdr.contains(pt));
            }
            return {
              id: el.getAttribute("data-frame"),
              rect: { x: r.x, y: r.y, width: r.width, height: r.height },
              headerAboveFrame: !!hr && !!ar && hr.bottom <= ar.top + 1,
              hitOk,
              chromeHits: chromeBoxes
                .filter((c) => r.x < c.x + c.width - 1 && r.x + r.width > c.x + 1 && r.y < c.y + c.height - 1 && r.y + r.height > c.y + 1)
                .map((c) => c.name),
            };
          });
          return frames;
        }, chrome);

        expect(result.length).toBe(2);
        for (const f of result) {
          expect(f.chromeHits, `frame ${f.id} inside safe area`).toEqual([]);
          expect(f.headerAboveFrame, `frame ${f.id} header sits above iframe`).toBe(true);
          expect(f.hitOk, `frame ${f.id} header center uncovered`).toBe(true);
        }
      }).toPass({ timeout: 5000 });
    });

    test("T-PAR-05 & T-PAR-06: no raw vars in Inspector; surface & accent tokens match kit", async ({ page }) => {
      test.setTimeout(90_000);
      await open(page, scheme);
      await selectPill(page);
      await expect(page.getByTestId("editor-design-colour-head")).toBeVisible({ timeout: 15_000 });
      for (const s of ["layout", "spacing", "type", "colour", "border"]) {
        const head = page.getByTestId(`editor-design-${s}-head`);
        if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
      }

      const texts = await page.getByTestId("editor-inspector").evaluate((root) => {
        const out: string[] = [];
        const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          const t = n.textContent?.trim();
          if (t) out.push(t);
        }
        for (const i of Array.from(root.querySelectorAll("input, textarea"))) {
          const v = (i as HTMLInputElement).value.trim();
          if (v) out.push(v);
        }
        return out;
      });
      const bad = texts.filter((t) => /--[a-z]|var\(/i.test(t));
      expect(bad, "no -- or var( anywhere in Inspector").toEqual([]);

      const fill = page.getByTestId("editor-field-fill");
      await expect(fill.locator(".ed-tok")).toHaveText(/^[a-z]/);
      await expect(fill.locator(".ed-res")).toHaveText(/^#[0-9a-f]{6}$/i);

      const expectedCanvas = scheme === "light" ? "rgb(230, 230, 228)" : "rgb(20, 19, 17)";
      const expectedFloat = scheme === "light" ? "rgb(250, 250, 250)" : "rgb(41, 39, 36)";
      const expectedPaper = scheme === "light" ? "rgb(250, 250, 250)" : "rgb(33, 31, 28)";
      const expectedSel = scheme === "light" ? "rgb(47, 91, 255)" : "rgb(91, 125, 255)";

      await expect(page.locator(".ed-canvas")).toHaveCSS("background-color", expectedCanvas);
      await expect(page.getByTestId("project-island")).toHaveCSS("background-color", expectedFloat);
      await expect(page.getByTestId("people-island")).toHaveCSS("background-color", expectedFloat);
      await expect(page.getByTestId("editor-side")).toHaveCSS("background-color", expectedFloat);
      await expect(page.getByTestId("editor-inspector")).toHaveCSS("background-color", expectedPaper);

      const accent = await page.evaluate(() => {
        const ring = document.querySelector('[data-testid="editor-sel"]');
        const proj = document.querySelector('[data-testid="project-island"]');
        return {
          ringBorder: ring ? getComputedStyle(ring).borderColor : "",
          projBg: proj ? getComputedStyle(proj).backgroundColor : "",
        };
      });
      expect(accent.ringBorder).toBe(expectedSel);
      expect(accent.projBg).not.toBe(expectedSel);
    });

    test("T-PAR-03, T-PAR-07 & T-PAR-08: 6 states (no overlap, Axe 0 serious/critical, icon names/tips, screenshot baselines)", async ({ page }, testInfo) => {
      test.setTimeout(240_000);
      await open(page, scheme);

      async function auditState(state: string, opts?: { checkChromeOverlap?: boolean }) {
        if (opts?.checkChromeOverlap) {
          assertNoOverlaps(await collectChromeBoxes(page), `${scheme}:${state}`);
        }
        const axe = await new AxeBuilder({ page }).exclude("iframe.ed-app").analyze();
        const serious = axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
        expect(serious, `${scheme}:${state} serious/critical axe violations`).toEqual([]);

        const iconIssues = await page.evaluate(() => {
          const issues: string[] = [];
          const ed = document.querySelector(".ed");
          if (!ed) return ["missing .ed root"];
          for (const btn of Array.from(ed.querySelectorAll("button"))) {
            const cs = getComputedStyle(btn);
            if (cs.display === "none" || cs.visibility === "hidden") continue;
            const r = btn.getBoundingClientRect();
            if (r.width < 1 || r.height < 1) continue;
            const text = btn.textContent?.trim() ?? "";
            const hasSvg = btn.querySelector("svg") !== null;
            if (!hasSvg || text.length > 0) continue;
            const name = btn.getAttribute("aria-label") || btn.getAttribute("title") || "";
            if (!name.trim()) {
              issues.push(`icon button missing accessible name: ${btn.outerHTML.slice(0, 120)}`);
            }
            const hasTip = !!(
              btn.getAttribute("data-tip") ||
              btn.getAttribute("title") ||
              btn.getAttribute("aria-describedby") ||
              btn.getAttribute("aria-haspopup")
            );
            if (!hasTip) {
              issues.push(`icon button missing tooltip (${name || btn.dataset.testid || btn.className}): ${btn.outerHTML.slice(0, 100)}`);
            }
          }
          return issues;
        });
        expect(iconIssues, `${scheme}:${state} icon buttons`).toEqual([]);
        await shot(page, scheme, state, testInfo);
      }

      // 1. Rest
      await auditState("rest", { checkChromeOverlap: true });

      // 2. Selected
      await selectPill(page);
      await auditState("selected", { checkChromeOverlap: true });

      // 3. Composing
      await page.getByTestId("composer-input").click();
      await page.getByTestId("composer-input").fill("Tighten the overdue pill padding");
      await expect(page.getByTestId("composer")).toHaveAttribute("data-state", "open");
      await auditState("composing");

      // 4. Running
      hold!.hold();
      try {
        await page.evaluate(([prompt, sel]) => window.dispatchEvent(new CustomEvent("inspa:prompt", { detail: { prompt, selection: sel } })), [
          "Parity check running edit",
          selection,
        ] as const);
        const runCard = page.getByTestId("runs-stack").locator('[data-status="running"]');
        await expect(runCard).toHaveCount(1, { timeout: 20_000 });
        await expect(runCard.first()).toHaveCSS("opacity", "1", { timeout: 5_000 });
        await auditState("running", { checkChromeOverlap: true });
      } finally {
        hold!.release();
      }

      // 5. Landed
      const landedCard = page.getByTestId("runs-stack").locator('[data-status="landed"]');
      await expect(landedCard).toHaveCount(1, { timeout: 30_000 });
      await expect(landedCard.first()).toHaveCSS("opacity", "1", { timeout: 5_000 });
      // #1147: Send to dev counts the change as its card says Landed, not one session poll (3 s) later; the baseline
      // shows it ready, and a shot taken in that gap was CI's 2% diff. (The dark pass repeats the light pass's edit, which
      // changes nothing more, so this asks for a ready change, not one more than before.)
      await expect(page.getByTestId("editor-handoff"), "Send to dev counts the landed change").toHaveAttribute("data-count", /^[1-9]/, {
        timeout: 1_000,
      });
      await auditState("landed", { checkChromeOverlap: true });

      // Wait briefly so agent isn't busy before asking for 3 options (deciding).
      await expect(page.getByTestId("runs-stack").locator('[data-status="running"], [data-status="queued"]')).toHaveCount(0, {
        timeout: 30_000,
      });

      // 6. Deciding (⌘↵ variants)
      await selectPill(page);
      await page.getByTestId("composer-input").click();
      await page.getByTestId("composer-input").fill("Try three colours on StatusPill");
      await page.keyboard.press("ControlOrMeta+Enter");
      await expect(page.getByTestId("composer-decide")).toBeVisible({ timeout: 45_000 });
      await expect(page.getByTestId("composer-decide-option")).toHaveCount(3, { timeout: 45_000 });
      await auditState("deciding");
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("composer-decide")).toHaveCount(0);
    });
  });
}
