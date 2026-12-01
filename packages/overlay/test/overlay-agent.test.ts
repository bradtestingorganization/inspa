// @vitest-environment happy-dom
// The agent working (#63, the master doc's DS-Canvas "Agent working"): the spark comet on the element a run holds,
// and the agent chip naming the agent and the file, from `inspa:glint`.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OVERLAY_ATTRIBUTE, installOverlay, type OverlayHandle } from "../src/client.js";
import { AGENTCHIP_GAP, AGENTCHIP_HEIGHT, AGENT_NAME_MAX, agentName, fileOfSrc } from "../src/features/glint.js";
import { KIT_CSS } from "../src/kit-css.js";

const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} }) as DOMRect;

describe("the agent comet and chip (#63)", () => {
  let overlay: OverlayHandle;
  const $ = (id: string) => document.getElementById(id)!;
  const one = (kind: string) => document.querySelector(`[${OVERLAY_ATTRIBUTE}="${kind}"]`) as HTMLElement;
  const flush = () => new Promise((r) => requestAnimationFrame(() => r(null)));
  const send = (data: Record<string, unknown>) =>
    window.dispatchEvent(new MessageEvent("message", { data: { version: 1, ...data }, source: window.parent, origin: "http://localhost:4400" }));
  const glint = (src: string | null, agent?: string) => send({ type: "inspa:glint", src, ...(agent === undefined ? {} : { agent }) });
  const SRC = { detail: "src/billing/InvoiceDetail.tsx:12:3", other: "src/billing/Totals.tsx:4:5" } as const;
  const select = (id: keyof typeof SRC) => send({ type: "inspa:select-src", src: SRC[id] });

  beforeEach(() => {
    sessionStorage.clear();
    document.body.innerHTML = `
      <main id="app">
        <section id="detail" data-inspa-src="${SRC.detail}" data-inspa-usage="src/App.tsx:7:5" data-inspa-component="InvoiceDetail">Detail</section>
        <p id="other" data-inspa-src="${SRC.other}" data-inspa-usage="src/App.tsx:8:5" data-inspa-component="Totals">Totals</p>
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

  // #570 (DS-Canvas, 29 Nov): the comet became an aura; this case changed by design with the kit's canvas.css.
  it("the kit animates the aura only without reduced motion, and keeps a still aura with it", () => {
    const noPref = /@media \(prefers-reduced-motion: no-preference\) \{([\s\S]*?)\n\}/.exec(KIT_CSS)![1];
    expect(noPref).toContain(".k-agent { animation: k-aura 3.2s var(--ease-in-out) infinite alternate; }");
    expect(KIT_CSS).not.toMatch(/k-comet|\.k-agent::before/);
    expect(/\.k-agent \{[^}]*box-shadow:/.test(KIT_CSS)).toBe(true);
  });

  it("names the agent the message names (#63, DS-Canvas 'Claude Code'), and 'Agent' again when the next one names none", async () => {
    glint("src/billing/InvoiceDetail.tsx:12:3", "Claude Code");
    await flush();
    expect(one("agentchip").querySelector("b")!.textContent).toBe("Claude Code");
    expect(one("agentchip").textContent).toBe("Claude CodeEditing InvoiceDetail.tsx");
    glint("src/billing/InvoiceDetail.tsx:12:3");
    await flush();
    expect(one("agentchip").querySelector("b")!.textContent).toBe("Agent");
  });

  it("the blue leaves the element the comet is on, and comes back when the run lets go", async () => {
    $("other").getBoundingClientRect = () => rect(46, 200, 80, 20);
    select("detail");
    await flush();
    const box = one("select");
    const chip = one("selchip");
    expect(box.style.display).toBe("block");
    expect(chip.style.display).toBe("");
    glint("src/billing/InvoiceDetail.tsx:12:3", "Claude Code");
    await flush();
    expect(one("agent").style.display).toBe("block");
    expect(box.style.display).toBe("none");
    expect(chip.style.display).toBe("none");
    // Selecting something else while the run goes on: the blue is on that one, the comet stays where it is.
    select("other");
    await flush();
    expect(box.style.display).toBe("block");
    expect(box.style.transform).toBe("translate(46px, 200px)");
    expect(chip.style.display).toBe("");
    expect(one("agent").style.top).toBe("76px");
    select("detail");
    await flush();
    expect(box.style.display).toBe("none");
    glint(null);
    await flush();
    expect(one("agent").style.display).toBe("none");
    expect(box.style.display).toBe("block");
    expect(box.style.transform).toBe("translate(46px, 76px)");
    expect(chip.style.display).toBe("");
  });

  it("in a multi-selection only the held element loses its blue", async () => {
    $("other").getBoundingClientRect = () => rect(46, 200, 80, 20);
    send({ type: "inspa:select-src", src: "src/App.tsx:7:5", srcs: ["src/App.tsx:7:5", "src/App.tsx:8:5"] });
    await flush();
    expect(overlay.selection).toEqual([$("detail"), $("other")]);
    const shown = () =>
      Array.from(document.querySelectorAll<HTMLElement>(`[${OVERLAY_ATTRIBUTE}="select"]`))
        .filter((b) => b.style.display === "block")
        .map((b) => b.style.transform);
    expect(shown().sort()).toEqual(["translate(46px, 200px)", "translate(46px, 76px)"]);
    glint(SRC.detail);
    await flush();
    expect(shown()).toEqual(["translate(46px, 200px)"]);
    glint(null);
    await flush();
    expect(shown()).toHaveLength(2);
  });

  it("a held element that has no box (not on screen) keeps its blue: there is no comet to take its place", async () => {
    select("detail");
    await flush();
    $("detail").getBoundingClientRect = () => rect(0, 0, 0, 0);
    glint("src/billing/InvoiceDetail.tsx:12:3");
    await flush();
    expect(one("agent").style.display).toBe("none");
    expect(one("select").style.display).toBe("block");
  });

  it("caps a long agent name and keeps it on one line", () => {
    expect(agentName("  Claude\n Code ")).toBe("Claude Code");
    expect(agentName("")).toBe("Agent");
    expect(agentName(undefined)).toBe("Agent");
    expect(agentName(7)).toBe("Agent");
    const long = agentName("x".repeat(100));
    expect(long).toHaveLength(AGENT_NAME_MAX);
    expect(long.endsWith("…")).toBe(true);
  });

  it("names the file from a src", () => {
    expect(fileOfSrc("src/billing/InvoiceDetail.tsx:12:3")).toBe("InvoiceDetail.tsx");
    expect(fileOfSrc("src/billing/InvoiceDetail.tsx:12")).toBe("InvoiceDetail.tsx");
    expect(fileOfSrc("App.tsx")).toBe("App.tsx");
  });
});
