// @vitest-environment happy-dom
// Saved review threads (#941): Cloud sends their anchors, the overlay re-attaches numbered pins
// (src > component > text, #178) and answers which threads it found and which are missing.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OVERLAY_ATTRIBUTE, findThreadElements, installOverlay, type OverlayHandle } from "../src/overlay/client.js";
import type { AnchorsResultMessage, OverlayToUiMessage } from "../src/overlay/protocol.js";

function fixture() {
  document.body.innerHTML = `
    <main id="app">
      <h1 id="title" data-inspa-src="src/layout/PageHeader.tsx:8:7" data-inspa-component="PageHeader">Invoices</h1>
      <table data-inspa-src="src/billing/InvoiceTable.tsx:30:5" data-inspa-component="InvoiceTable"><tbody>
        <tr><td id="r1" data-inspa-src="src/billing/InvoiceTable.tsx:50:9" data-inspa-component="InvoiceTable">INV-001</td></tr>
        <tr><td id="r2" data-inspa-src="src/billing/InvoiceTable.tsx:50:9" data-inspa-component="InvoiceTable">INV-002</td></tr>
      </tbody></table>
    </main>`;
  return (id: string) => document.getElementById(id)!;
}

const ORIGIN = "https://cloud.inspa.test";
const title = { id: "t1", n: 1, src: "src/layout/PageHeader.tsx:8:7", component: "PageHeader", cssPath: "main#app > h1", text: "Invoices", position: { x: 0.5, y: 0.5 } };
const row2 = { id: "t2", n: 2, src: "src/billing/InvoiceTable.tsx:50:9", component: "InvoiceTable", cssPath: null, text: "INV-002", position: null };
const gone = { id: "t3", n: 3, src: "src/Gone.tsx:1:1", component: "Gone", cssPath: null, text: "Nothing like it", position: null };

describe("saved thread pins (#941)", () => {
  let messages: { msg: OverlayToUiMessage; origin?: string }[];
  let overlay: OverlayHandle;
  let $: (id: string) => HTMLElement;
  const send = (data: unknown, origin = ORIGIN) =>
    window.dispatchEvent(new MessageEvent("message", { data: { version: 1, ...(data as object) }, source: window.parent, origin }));
  const flush = () => new Promise((r) => requestAnimationFrame(() => r(null)));
  const pins = () => [...document.querySelectorAll(`[${OVERLAY_ATTRIBUTE}="thread-pin"]`)].filter((b) => (b as HTMLElement).style.display === "block") as HTMLElement[];
  const results = () => messages.filter((m) => m.msg.type === "inspa:anchors-result") as { msg: AnchorsResultMessage; origin?: string }[];

  beforeEach(() => {
    sessionStorage.clear();
    $ = fixture();
    messages = [];
    overlay = installOverlay({ post: (msg, origin) => messages.push({ msg, origin }) });
  });
  afterEach(() => overlay.destroy());

  it("finds each thread's element: exact src, repeated rows told apart by text, missing → null", () => {
    const found = findThreadElements(document, [title, row2, gone]);
    expect(found[0]).toMatchObject({ el: $("title"), by: "src", confidence: 1 });
    expect(found[1]).toMatchObject({ el: $("r2"), by: "src" });
    expect(found[2]).toBeNull();
  });

  it("re-finds an element whose line moved (same file + component) and one that moved file (text)", () => {
    $("title").setAttribute("data-inspa-src", "src/layout/PageHeader.tsx:11:7");
    // The rows moved to their own component file (the table stays in InvoiceTable.tsx, but as <InvoiceList>).
    document.querySelector("table")!.setAttribute("data-inspa-component", "InvoiceList");
    for (const id of ["r1", "r2"]) {
      $(id).setAttribute("data-inspa-src", "src/billing/InvoiceRow.tsx:4:3");
      $(id).setAttribute("data-inspa-component", "InvoiceRow");
    }
    const found = findThreadElements(document, [title, row2]);
    expect(found[0]).toMatchObject({ el: $("title"), by: "component" });
    expect(found[1]).toMatchObject({ el: $("r2"), by: "text" });
  });

  it("draws a numbered pin per found thread and answers found/missing to the asking origin only", async () => {
    send({ type: "inspa:anchors", anchors: [title, row2, gone] });
    await flush();
    expect(pins().map((p) => [p.textContent, p.getAttribute("data-thread-id")])).toEqual([
      ["1", "t1"],
      ["2", "t2"],
    ]);
    expect(pins()[0]!.style.pointerEvents).toBe("none");
    expect(results()).toHaveLength(1);
    expect(results()[0]!.origin).toBe(ORIGIN);
    expect(results()[0]!.msg.found.map((f) => [f.id, f.by])).toEqual([
      ["t1", "src"],
      ["t2", "src"],
    ]);
    expect(results()[0]!.msg.missing).toEqual(["t3"]);
    // Pins never select anything.
    expect(overlay.selected).toBeNull();
  });

  it("ignores an opaque origin and malformed anchors", async () => {
    send({ type: "inspa:anchors", anchors: [title] }, "null");
    send({ type: "inspa:anchors", anchors: [title] }, "file://x");
    await flush();
    expect(results()).toHaveLength(0);
    send({ type: "inspa:anchors", anchors: [null, { n: 1 }, { id: "", n: 2 }, { id: "x", n: "nope" }, title] });
    await flush();
    expect(results()[0]!.msg.found.map((f) => f.id)).toEqual(["t1"]);
  });

  it("follows the page: a thread whose element appears later is reported found, and [] removes the pins", async () => {
    send({ type: "inspa:anchors", anchors: [title, gone] });
    await flush();
    expect(results().at(-1)!.msg.missing).toEqual(["t3"]);
    const p = document.createElement("p");
    p.setAttribute("data-inspa-src", "src/Gone.tsx:1:1");
    p.textContent = "Back again";
    $("app").append(p);
    await vi.waitFor(() => expect(results().at(-1)!.msg.missing).toEqual([]), { timeout: 3000 });
    expect(results().at(-1)!.msg.found.map((f) => f.id)).toEqual(["t1", "t3"]);
    send({ type: "inspa:anchors", anchors: [] });
    await flush();
    expect(pins()).toHaveLength(0);
  });
});
