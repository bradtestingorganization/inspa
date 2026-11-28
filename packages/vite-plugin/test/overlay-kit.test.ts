// @vitest-environment happy-dom
// The overlay draws the canvas kit (#63): @inspa/kit/canvas.css and the inspa tokens it reads are injected into the
// overlay's layer (the app's origin cannot read the editor's sheets), and the selection, hover, selection chip and
// comment pins are the kit's `k-*` elements, not inline styles of their own.
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OVERLAY_ATTRIBUTE, REDLINE, THREAD_ACCENT, installOverlay, type OverlayHandle } from "../src/overlay/client.js";
import { KIT_CSS } from "../src/overlay/kit-css.js";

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

  it("injects the kit's sheet into the layer, before the motion sheet", () => {
    const layer = document.querySelector(`[${OVERLAY_ATTRIBUTE}=""]`)!;
    const kit = one("kit");
    expect(kit.tagName).toBe("STYLE");
    expect(kit.parentElement).toBe(layer);
    expect(kit.textContent).toBe(KIT_CSS);
    const order = [...layer.children];
    expect(order.indexOf(kit)).toBe(order.indexOf(one("motion")) - 1);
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
    // Above the box's top-left handle, placed with a transform so it rides with the box.
    expect(chip.style.transform).toBe("translate(40px, 74px)");
    click($("card"));
    await flush();
    expect(chip.textContent).toBe("InvoiceCard");
    expect(chip.style.transform).toBe("translate(40px, 174px)");
    // One selection followed another: the chip glides with the box.
    expect(chip.hasAttribute("data-glide")).toBe(true);
    expect(one("select").hasAttribute("data-glide")).toBe(true);
    overlay.select(null);
    await flush();
    expect(chip.style.display).toBe("none");
  });

  it("the chip stays inside the viewport for an element at the top edge", async () => {
    $("pay").getBoundingClientRect = () => rect(40, 0, 80, 30);
    overlay.setMode(true);
    click($("pay"));
    await flush();
    const m = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(one("selchip").style.transform)!;
    expect(Number(m[2])).toBeGreaterThanOrEqual(0);
  });
});
