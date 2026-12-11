// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readAudit, readAuditFacts } from "../src/audit.js";
import { AUDIT_SETTLE_MS, installOverlay, type OverlayHandle } from "../src/client.js";
import { PROTOCOL_VERSION, type AuditMessage, type OverlayToUiMessage } from "../src/protocol.js";

const $ = (id: string) => document.getElementById(id)!;

const PAGE = `
  <main id="main" data-inspa-src="src/App.tsx:3:5" data-inspa-component="App" style="background-color: rgb(255, 255, 255); color: rgb(14, 15, 18); padding-top: 13px">
    <h1 id="title" data-inspa-src="src/App.tsx:4:7" data-inspa-component="App" style="color: rgb(255, 0, 0); font-size: 24px">Invoices</h1>
    <p id="inherit" data-inspa-src="src/App.tsx:5:7" data-inspa-component="App">Same colour as main</p>
    <table><tbody>
      <tr><td data-inspa-src="src/Table.tsx:9:11" data-inspa-component="Table" style="padding-left: 10px">a</td></tr>
      <tr><td data-inspa-src="src/Table.tsx:9:11" data-inspa-component="Table" style="padding-left: 10px">a</td></tr>
      <tr><td data-inspa-src="src/Table.tsx:9:11" data-inspa-component="Table" style="padding-left: 10px">a</td></tr>
    </tbody></table>
    <div id="center" data-inspa-src="src/App.tsx:8:7" style="margin-left: 40px; margin-right: 40px"></div>
    <div style="display: none"><span id="gone" data-inspa-src="src/App.tsx:9:9" style="color: rgb(1, 2, 3)">x</span></div>
    <div data-inspa-overlay="layer"><span data-inspa-src="overlay:1:1">x</span></div>
  </main>`;

describe("page audit facts (#351)", () => {
  beforeEach(() => {
    document.body.innerHTML = PAGE;
  });

  it("reads colours, spacing, size and radius, skipping values inherited unchanged", () => {
    const main = readAuditFacts($("main"), window);
    expect(main).toMatchObject({ src: "src/App.tsx:3:5", component: "App", tag: "main" });
    expect(main.values["background-color"]).toBe("rgb(255, 255, 255)");
    expect(main.values["padding-top"]).toBe("13px");
    const title = readAuditFacts($("title"), window);
    expect(title.values).toMatchObject({ color: "rgb(255, 0, 0)", "font-size": "24px" });
    expect(title.contrast).toMatchObject({ color: "rgb(255, 0, 0)", backgrounds: ["rgb(255, 255, 255)"], fontSize: "24px" });
    const inherit = readAuditFacts($("inherit"), window);
    expect(inherit.values.color).toBeUndefined();
    // Still a contrast pair: its text is painted in the inherited colour.
    expect(inherit.contrast?.color).toBe("rgb(14, 15, 18)");
  });

  it("treats equal horizontal margins as auto", () => {
    expect(readAuditFacts($("center"), window).values).toMatchObject({ "margin-left": "auto", "margin-right": "auto" });
  });

  describe("auto margins from the Typed OM (#1464)", () => {
    /** Stub `computedStyleMap` (happy-dom has no Typed OM): `typed` is what it computes per margin side. */
    const typedOm = (el: Element, typed: Record<string, string>) =>
      Object.defineProperty(el, "computedStyleMap", { configurable: true, value: () => ({ get: (prop: string) => typed[prop] ?? "0px" }) });

    it("reports a margin the Typed OM computes as auto as auto, on any side", () => {
      document.body.insertAdjacentHTML(
        "beforeend",
        `<div id="help" data-inspa-src="src/Sidebar.tsx:20:5" style="margin-top: 706px; margin-left: 12px; margin-right: 24px"></div>`,
      );
      typedOm($("help"), { "margin-top": "auto", "margin-left": "auto", "margin-right": "24px" });
      expect(readAuditFacts($("help"), window).values).toMatchObject({
        "margin-top": "auto",
        "margin-left": "auto",
        "margin-right": "24px",
      });
    });

    it("leaves an explicit px margin unchanged", () => {
      document.body.insertAdjacentHTML("beforeend", `<div id="gap" data-inspa-src="src/App.tsx:12:5" style="margin-top: 13px"></div>`);
      typedOm($("gap"), { "margin-top": "13px" });
      expect(readAuditFacts($("gap"), window).values["margin-top"]).toBe("13px");
    });

    it("keeps the computed px when the Typed OM throws", () => {
      document.body.insertAdjacentHTML("beforeend", `<div id="odd" data-inspa-src="src/App.tsx:13:5" style="margin-top: 13px"></div>`);
      Object.defineProperty($("odd"), "computedStyleMap", {
        value: () => {
          throw new Error("no Typed OM");
        },
      });
      expect(readAuditFacts($("odd"), window).values["margin-top"]).toBe("13px");
    });

    it("without the Typed OM, reports the computed px", () => {
      document.body.insertAdjacentHTML("beforeend", `<div id="plain" data-inspa-src="src/App.tsx:14:5" style="margin-top: 13px"></div>`);
      expect("computedStyleMap" in $("plain")).toBe(false);
      expect(readAuditFacts($("plain"), window).values["margin-top"]).toBe("13px");
    });
  });

  it("merges identical elements from one source location, skips hidden and overlay elements", () => {
    const { elements, truncated } = readAudit(document, window);
    expect(truncated).toBe(false);
    const td = elements.filter((e) => e.src === "src/Table.tsx:9:11");
    expect(td).toHaveLength(1);
    expect(td[0]).toMatchObject({ count: 3, values: { "padding-left": "10px" } });
    expect(elements.map((e) => e.src)).not.toContain("src/App.tsx:9:9");
    expect(elements.map((e) => e.src)).not.toContain("overlay:1:1");
  });

  it("stops at the element cap and says so", () => {
    expect(readAudit(document, window, 2)).toMatchObject({ truncated: true });
  });
});

describe("inspa:get-audit (#351)", () => {
  let overlay: OverlayHandle;
  let messages: OverlayToUiMessage[];
  const fromParent = (data: unknown) => window.dispatchEvent(new MessageEvent("message", { data, source: window.parent }));
  const recolor = (color: string) => {
    const h1 = $("title").cloneNode(true) as HTMLElement;
    h1.style.color = color;
    $("title").replaceWith(h1);
  };
  const audits = () => messages.filter((m): m is AuditMessage => m.type === "inspa:audit");
  // Positive checks poll instead of sleeping a fixed AUDIT_SETTLE_MS + slack: under heavy load the
  // debounce timer can fire late (#435). Negative checks still sleep, since there is nothing to wait for.
  const waitForAudits = (n: number) => vi.waitFor(() => expect(audits()).toHaveLength(n), { timeout: 5000, interval: 20 });
  const settle = () => new Promise((r) => setTimeout(r, AUDIT_SETTLE_MS + 60));

  beforeEach(() => {
    document.body.innerHTML = PAGE;
    messages = [];
    overlay = installOverlay({ post: (m) => messages.push(m), storage: null });
  });
  afterEach(() => {
    overlay.destroy();
  });

  it("answers right away, re-sends after DOM changes while on, and stops when off", async () => {
    fromParent({ type: "inspa:get-audit", version: PROTOCOL_VERSION, on: true });
    expect(audits()).toHaveLength(1);
    expect(audits()[0]!.elements.some((e) => e.src === "src/App.tsx:4:7")).toBe(true);
    recolor("rgb(0, 0, 255)"); // what a hot reload does: the element is re-rendered
    await waitForAudits(2);
    expect(audits()[1]!.elements.find((e) => e.src === "src/App.tsx:4:7")?.values.color).toBe("rgb(0, 0, 255)");
    fromParent({ type: "inspa:get-audit", version: PROTOCOL_VERSION, on: false });
    recolor("rgb(0, 128, 0)");
    await settle();
    expect(audits()).toHaveLength(2);
  });

  it("re-sends when Fast Refresh only patches an element's inline style or className", async () => {
    fromParent({ type: "inspa:get-audit", version: PROTOCOL_VERSION, on: true });
    expect(audits()).toHaveLength(1);
    $("title").style.paddingTop = "13px"; // same element, same src: only the style attribute changes
    await waitForAudits(2);
    expect(audits()[1]!.elements.find((e) => e.src === "src/App.tsx:4:7")?.values["padding-top"]).toBe("13px");
    $("title").className = "swapped";
    await waitForAudits(3);
    fromParent({ type: "inspa:get-audit", version: PROTOCOL_VERSION, on: false });
    $("title").style.paddingTop = "14px";
    await settle();
    expect(audits()).toHaveLength(3);
  });

  it("ignores style changes inside the overlay's own layer", async () => {
    fromParent({ type: "inspa:get-audit", version: PROTOCOL_VERSION, on: true });
    (document.querySelector("[data-inspa-overlay] span") as HTMLElement).style.top = "5px";
    await settle();
    expect(audits()).toHaveLength(1);
  });
});
