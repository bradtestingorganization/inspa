// @vitest-environment happy-dom
// Component proposals (Ink's Scratch rule): a dashed "proposed <Name>" outline on the element a proposal came from.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OVERLAY_ATTRIBUTE, installOverlay, type OverlayHandle } from "../src/overlay/client.js";
import { findProposedElement } from "../src/overlay/features/proposed.js";

describe("proposed markers", () => {
  let overlay: OverlayHandle;
  const send = (data: unknown) => window.dispatchEvent(new MessageEvent("message", { data: { version: 1, ...(data as object) }, source: window.parent, origin: "http://localhost:4400" }));
  const flush = () => new Promise((r) => requestAnimationFrame(() => r(null)));
  const shown = () =>
    [...document.querySelectorAll(`[${OVERLAY_ATTRIBUTE}="proposed-marker"]`)].filter((b) => (b as HTMLElement).style.display === "block") as HTMLElement[];

  beforeEach(() => {
    document.body.innerHTML = `
      <table><tbody><tr>
        <td id="cell" data-inspa-src="src/billing/InvoiceTable.tsx:31:13">paid</td>
        <td><span id="pill" data-inspa-src="src/components/StatusPill.tsx:3:10" data-inspa-usage="src/billing/InvoiceTable.tsx:40:15">x</span></td>
      </tr></tbody></table>`;
    overlay = installOverlay({ post: () => undefined });
  });
  afterEach(() => overlay.destroy());

  it("finds the element by its source or its call site", () => {
    expect(findProposedElement(document, "src/billing/InvoiceTable.tsx:31:13")?.id).toBe("cell");
    expect(findProposedElement(document, "src/billing/InvoiceTable.tsx:31")?.id).toBe("cell");
    expect(findProposedElement(document, "src/billing/InvoiceTable.tsx:40:15")?.id).toBe("pill");
    expect(findProposedElement(document, "src/billing/InvoiceTable.tsx:99:1")).toBeNull();
  });

  it("outlines each origin, dashed and tagged, and clears on an empty list", async () => {
    send({
      type: "inspa:proposed-markers",
      proposals: [
        { src: "src/billing/InvoiceTable.tsx:31:13", name: "StatusCell" },
        { src: "src/Gone.tsx:1:1", name: "Gone" },
        { src: 42, name: "Bad" },
      ],
    });
    await flush();
    const boxes = shown();
    expect(boxes.map((b) => b.getAttribute("data-proposed"))).toEqual(["StatusCell"]);
    expect(boxes[0]!.textContent).toBe("proposed StatusCell");
    expect(boxes[0]!.style.borderStyle || boxes[0]!.style.border).toContain("dashed");
    expect(boxes[0]!.style.pointerEvents).toBe("none");
    send({ type: "inspa:proposed-markers", proposals: [] });
    await flush();
    expect(shown()).toEqual([]);
  });
});
