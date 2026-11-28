// @vitest-environment happy-dom
// The overlay draws the canvas kit (#63): @inspa/kit/canvas.css and the inspa tokens it reads are injected into the
// overlay's layer (the app's origin cannot read the editor's sheets), and the selection, hover, selection chip and
// comment pins are the kit's `k-*` elements, not inline styles of their own.
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MOTION_CSS, OVERLAY_ATTRIBUTE, REDLINE, THREAD_ACCENT, installOverlay, type OverlayHandle } from "../src/overlay/client.js";
import { SELCHIP_ABOVE } from "../src/overlay/constants.js";
import { KIT_CSS } from "../src/overlay/kit-css.js";
import { createSheet, sheetKind } from "../src/overlay/sheets.js";

const pkg = join(dirname(fileURLToPath(import.meta.url)), "..");
const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} }) as DOMRect;
const token = (name: string) => new RegExp(`\\[data-inspa-overlay=""\\] \\{[^}]*\\n  ${name}: ([^;]+);`).exec(KIT_CSS)?.[1];

describe("the canvas kit's sheet in the overlay (#63)", () => {
  it("src/overlay/kit-css.ts is generated from @inspa/kit/canvas.css and tokens.css, and up to date", () => {
    // Throws (exit 1) when either source changed and the module was not regenerated.
    expect(() => execFileSync(process.execPath, [join(pkg, "scripts", "kit-css.mjs"), "--check"], { stdio: "pipe" })).not.toThrow();
  });

  it("carries every k-* rule, and defines every token they read on the layer with the master doc's values", () => {
    for (const cls of [".k-sel", ".k-sel > i", ".k-selchip", ".k-hover", ".k-measure", ".k-agent::before", ".k-agentchip", ".k-cursor", ".k-pin"]) {
      expect(KIT_CSS, cls).toContain(`${cls} {`);
    }
    const read = new Set([...KIT_CSS.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]!).filter((n) => !n.startsWith("--k-")));
    for (const name of read) expect(token(name), name).toBeTruthy();
    expect(token("--sel")).toBe("#2f5bff");
    expect(token("--measure")).toBe("#e2366f");
    expect(token("--note")).toBe("#c2410c");
    expect(["--person-1", "--person-2", "--person-3", "--person-4"].map(token)).toEqual(["#0e9f6e", "#0e7490", "#b45309", "#6d28d9"]);
  });

  it("the overlay's constants for what is still drawn inline match the tokens: measure and Note orange", () => {
    expect(REDLINE.toLowerCase()).toBe(token("--measure"));
    expect(THREAD_ACCENT.toLowerCase()).toBe(token("--note"));
  });
});

describe("the overlay draws the kit (#63)", () => {
  let overlay: OverlayHandle;
  const $ = (id: string) => document.getElementById(id)!;
  const flush = () => new Promise((r) => requestAnimationFrame(() => r(null)));
  const one = (kind: string) => document.querySelector(`[${OVERLAY_ATTRIBUTE}="${kind}"]`) as HTMLElement;
  const click = (el: Element) => el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

  beforeEach(() => {
    sessionStorage.clear();
    document.body.innerHTML = `
      <main id="app">
        <button id="pay" data-inspa-src="src/ui/Button.tsx:2:3" data-inspa-component="Button">Pay</button>
        <section id="card" data-inspa-src="src/billing/Card.tsx:4:5" data-inspa-component="InvoiceCard">Card</section>
      </main>`;
    $("pay").getBoundingClientRect = () => rect(40, 100, 80, 30);
    $("card").getBoundingClientRect = () => rect(40, 200, 300, 120);
    overlay = installOverlay({ post: () => {} });
  });
  afterEach(() => overlay.destroy());

  it("adopts the kit's sheet into the document, before the motion sheet, so a strict CSP style-src cannot drop it", () => {
    // A constructable sheet, not a <style> element: CSP blocks inline <style> without 'unsafe-inline', never these.
    expect(document.adoptedStyleSheets.map(sheetKind)).toEqual(["kit", "motion"]);
    expect(document.querySelector(`style[${OVERLAY_ATTRIBUTE}]`)).toBeNull();
    const kit = document.adoptedStyleSheets[0]!;
    expect([...kit.cssRules].some((r) => r.cssText.includes(".k-selchip"))).toBe(true);
  });

  it("puts the kit back when the app replaces document.adoptedStyleSheets, and takes it out on destroy", async () => {
    const app = new CSSStyleSheet();
    document.adoptedStyleSheets = [app];
    overlay.setMode(true);
    click($("pay"));
    await flush();
    expect(document.adoptedStyleSheets.map((s) => sheetKind(s) ?? "app")).toEqual(["app", "kit", "motion"]);
    overlay.destroy();
    expect(document.adoptedStyleSheets).toEqual([app]);
    document.adoptedStyleSheets = [];
    overlay = installOverlay({ post: () => {} });
  });

  it("selection: `.k-sel` with its four handles, no inline stroke; hover: `.k-hover`", () => {
    const sel = one("select");
    expect(sel.classList.contains("k-sel")).toBe(true);
    expect(sel.querySelectorAll(":scope > i")).toHaveLength(4);
    expect(sel.style.border).toBe("");
    expect(sel.style.borderRadius).toBe("");
    expect(one("hover").classList.contains("k-hover")).toBe(true);
    expect(one("hover").children).toHaveLength(0);
  });

  it("the selection chip shows the component's name on the box, follows the selection and goes with it", async () => {
    const chip = one("selchip");
    expect(chip.classList.contains("k-selchip")).toBe(true);
    expect(chip.style.display).toBe("none");
    overlay.setMode(true);
    click($("pay"));
    await flush();
    expect(overlay.selected).toBe($("pay"));
    expect(chip.style.display).toBe("");
    expect(chip.textContent).toBe("Button");
    // On the box's top-left handle (its top 24 px above the box: the master doc's 20 px chip, 4 px clear), placed with
    // a transform so it rides with the box.
    expect(SELCHIP_ABOVE).toBe(24);
    expect(chip.style.transform).toBe("translate(40px, 76px)");
    // From nothing selected the name appears at once: one label, no fade (#76).
    expect(chip.querySelectorAll(`[${OVERLAY_ATTRIBUTE}="chiplabel"]`)).toHaveLength(1);
    expect(chip.querySelector("[data-fade], [data-out]")).toBeNull();
    click($("card"));
    await flush();
    expect(chip.style.transform).toBe("translate(40px, 176px)");
    // One selection followed another: the chip glides with the box.
    expect(chip.hasAttribute("data-glide")).toBe(true);
    expect(one("select").hasAttribute("data-glide")).toBe(true);
    // …and its label crossfades (#76, docs/polish.md: 80 ms, linear): the new name fades in, the old fades out over it.
    const fadeIn = chip.querySelector<HTMLElement>("[data-fade]")!;
    expect(fadeIn.textContent).toBe("InvoiceCard");
    expect(chip.querySelector("[data-out]")!.textContent).toBe("Button");
    expect(chip.querySelector("[data-out]")!.getAttribute("aria-hidden")).toBe("true");
    await new Promise((r) => setTimeout(r, 100));
    expect(chip.querySelector("[data-out]")).toBeNull();
    expect(chip.textContent).toBe("InvoiceCard");
    overlay.select(null);
    await flush();
    expect(chip.style.display).toBe("none");
  });

  it("the chip stays inside the viewport for an element at the top edge: just inside the box", async () => {
    $("pay").getBoundingClientRect = () => rect(40, 0, 80, 30);
    overlay.setMode(true);
    click($("pay"));
    await flush();
    expect(one("selchip").style.transform).toBe("translate(40px, 2px)");
  });
});

describe("the overlay's sheets (#63, ./sheets.ts)", () => {
  afterEach(() => {
    document.adoptedStyleSheets = [];
  });

  it("fall back to a <style> for the layer where the browser has no constructable sheets", () => {
    const win = { CSSStyleSheet: undefined } as unknown as Window;
    const sheet = createSheet(win, document, "kit", KIT_CSS);
    expect(sheet.adopted).toBe(false);
    expect(sheet.node!.tagName).toBe("STYLE");
    expect(sheet.node!.getAttribute(OVERLAY_ATTRIBUTE)).toBe("kit");
    expect(sheet.node!.textContent).toBe(KIT_CSS);
    expect(document.adoptedStyleSheets).toHaveLength(0);
    document.body.append(sheet.node!);
    sheet.remove();
    expect(sheet.node!.isConnected).toBe(false);
  });

  it("fall back to a <style> when the engine refuses the text", () => {
    class Refusing extends CSSStyleSheet {
      override replaceSync(): void {
        throw new DOMException("refused", "NotAllowedError");
      }
    }
    const sheet = createSheet({ CSSStyleSheet: Refusing } as unknown as Window, document, "motion", MOTION_CSS);
    expect(sheet.adopted).toBe(false);
    expect(sheet.node!.textContent).toBe(MOTION_CSS);
    expect(document.adoptedStyleSheets).toHaveLength(0);
  });

  it("are adopted when the browser has them, once, and leave the app's own adopted sheets alone", () => {
    const app = new CSSStyleSheet();
    document.adoptedStyleSheets = [app];
    const sheet = createSheet(window, document, "kit", KIT_CSS);
    expect(sheet.adopted).toBe(true);
    expect(sheet.node).toBeNull();
    sheet.ensure();
    expect(document.adoptedStyleSheets.map((s) => sheetKind(s) ?? "app")).toEqual(["app", "kit"]);
    sheet.remove();
    expect(document.adoptedStyleSheets).toEqual([app]);
    // A late render of a destroyed overlay does not bring its sheet back.
    sheet.ensure();
    expect(document.adoptedStyleSheets).toEqual([app]);
  });
});
