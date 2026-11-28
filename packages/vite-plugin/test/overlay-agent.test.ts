// @vitest-environment happy-dom
// The agent working (#63, the master doc's DS-Canvas "Agent working"): the spark comet on the element a run holds,
// and the agent chip naming the agent and the file, from `inspa:glint`.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OVERLAY_ATTRIBUTE, installOverlay, type OverlayHandle } from "../src/overlay/client.js";
import { AGENTCHIP_GAP, AGENTCHIP_HEIGHT, fileOfSrc } from "../src/overlay/features/glint.js";
import { KIT_CSS } from "../src/overlay/kit-css.js";

const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} }) as DOMRect;

describe("the agent comet and chip (#63)", () => {
  let overlay: OverlayHandle;
  const $ = (id: string) => document.getElementById(id)!;
  const one = (kind: string) => document.querySelector(`[${OVERLAY_ATTRIBUTE}="${kind}"]`) as HTMLElement;
  const flush = () => new Promise((r) => requestAnimationFrame(() => r(null)));
  const glint = (src: string | null) =>
    window.dispatchEvent(
      new MessageEvent("message", { data: { type: "inspa:glint", version: 1, src }, source: window.parent, origin: "http://localhost:4400" }),
    );

  beforeEach(() => {
    sessionStorage.clear();
    document.body.innerHTML = `
      <main id="app">
        <section id="detail" data-inspa-src="src/billing/InvoiceDetail.tsx:12:3" data-inspa-component="InvoiceDetail">Detail</section>
      </main>`;
    $("detail").getBoundingClientRect = () => rect(46, 76, 162, 54);
    overlay = installOverlay({ post: () => {} });
  });
  afterEach(() => overlay.destroy());

  it("draws nothing until a run holds an element", async () => {
    await flush();
    expect(one("agent").classList.contains("k-agent")).toBe(true);
    expect(one("agent").style.display).toBe("none");
    expect(one("agentchip").style.display).toBe("none");
  });

  it("puts the comet on the held element and the chip under it, naming the agent and the file; src null clears both", async () => {
    glint("src/billing/InvoiceDetail.tsx:12:3");
    await flush();
    const comet = one("agent");
    expect(comet.style.display).toBe("block");
    expect([comet.style.left, comet.style.top, comet.style.width, comet.style.height]).toEqual(["46px", "76px", "162px", "54px"]);
    // The comet is the kit's: no inline stroke or wash of its own.
    expect(comet.style.background).toBe("");
    expect(comet.style.border).toBe("");
    const chip = one("agentchip");
    expect(chip.classList.contains("k-agentchip")).toBe(true);
    expect(chip.style.display).toBe("");
    expect(chip.querySelector("b")!.textContent).toBe("Agent");
    expect(chip.textContent).toBe("AgentEditing InvoiceDetail.tsx");
    expect(chip.style.transform).toBe(`translate(46px, ${76 + 54 + AGENTCHIP_GAP}px)`);
    glint(null);
    await flush();
    expect(comet.style.display).toBe("none");
    expect(chip.style.display).toBe("none");
  });

  it("matches file:line at any column, and keeps the chip inside the viewport (above the element at the bottom edge)", async () => {
    const vh = window.innerHeight;
    $("detail").getBoundingClientRect = () => rect(10, vh - 40, 100, 40);
    glint("src/billing/InvoiceDetail.tsx:12");
    await flush();
    expect(one("agent").style.display).toBe("block");
    expect(one("agentchip").style.transform).toBe(`translate(10px, ${vh - 40 - AGENTCHIP_GAP - AGENTCHIP_HEIGHT}px)`);
  });

  it("the kit animates the comet only without reduced motion, and draws a still ring with it", () => {
    const noPref = /@media \(prefers-reduced-motion: no-preference\) \{([\s\S]*?)\n\}/.exec(KIT_CSS)![1];
    expect(noPref).toContain(".k-agent::before { animation: k-comet 1.6s linear infinite; }");
    expect(KIT_CSS).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.k-agent::before \{ background: linear-gradient/);
  });

  it("names the file from a src", () => {
    expect(fileOfSrc("src/billing/InvoiceDetail.tsx:12:3")).toBe("InvoiceDetail.tsx");
    expect(fileOfSrc("src/billing/InvoiceDetail.tsx:12")).toBe("InvoiceDetail.tsx");
    expect(fileOfSrc("App.tsx")).toBe("App.tsx");
  });
});
