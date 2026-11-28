// @vitest-environment happy-dom
// Designer notes (#299): numbered markers on the notes' elements, and the page's srcs for the UI.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OVERLAY_ATTRIBUTE, findNoteElement, installOverlay, pageSrcs, type OverlayHandle } from "../src/overlay/client.js";
import { forwardsKey, type OverlayToUiMessage } from "../src/overlay/protocol.js";

function fixture() {
  document.body.innerHTML = `
    <div id="app">
      <h1 id="title" data-inspa-src="src/layout/PageHeader.tsx:8:7" data-inspa-component="PageHeader">Invoices</h1>
      <table id="table" data-inspa-src="src/billing/InvoiceTable.tsx:42:5" data-inspa-component="InvoiceTable">
        <tbody><tr><td id="a" data-inspa-src="src/billing/InvoiceTable.tsx:50:9">A</td><td id="b" data-inspa-src="src/billing/InvoiceTable.tsx:50:9">B</td></tr></tbody>
      </table>
    </div>`;
  return (id: string) => document.getElementById(id)!;
}

describe("designer note markers (#299)", () => {
  let messages: { msg: OverlayToUiMessage; origin?: string }[];
  let overlay: OverlayHandle;
  let $: (id: string) => HTMLElement;
  const send = (data: unknown, origin = "http://localhost:4400") =>
    window.dispatchEvent(new MessageEvent("message", { data: { version: 1, ...(data as object) }, source: window.parent, origin }));
  const flush = () => new Promise((r) => requestAnimationFrame(() => r(null)));
  const markers = () =>
    [...document.querySelectorAll(`[${OVERLAY_ATTRIBUTE}="note-marker"]`)].filter((b) => (b as HTMLElement).style.display === "flex") as HTMLElement[];
  const srcsPosts = () => messages.filter((m) => m.msg.type === "inspa:page-srcs");

  beforeEach(() => {
    sessionStorage.clear();
    $ = fixture();
    messages = [];
    overlay = installOverlay({ post: (msg, origin) => messages.push({ msg, origin }) });
  });
  afterEach(() => overlay.destroy());

  it("finds a note's element by src (file:line matches any column) and lists the page's srcs once each", () => {
    expect(findNoteElement(document, "src/layout/PageHeader.tsx:8:7")).toBe($("title"));
    expect(findNoteElement(document, "src/layout/PageHeader.tsx:8")).toBe($("title"));
    expect(findNoteElement(document, "src/layout/PageHeader.tsx:80")).toBeNull();
    expect(findNoteElement(document, "src/billing/InvoiceTable.tsx:50:9")).toBe($("a"));
    expect(pageSrcs(document)).toEqual(["src/layout/PageHeader.tsx:8:7", "src/billing/InvoiceTable.tsx:42:5", "src/billing/InvoiceTable.tsx:50:9"]);
  });

  it("draws one numbered marker per note and answers inspa:page-srcs to the asker", async () => {
    send({
      type: "inspa:note-markers",
      notes: [
        { id: "a1", n: 1, src: "src/layout/PageHeader.tsx:8:7" },
        { id: "b2", n: 3, src: "src/billing/InvoiceTable.tsx:42:5" },
        { id: "gone", n: 4, src: "src/Gone.tsx:1:1" },
      ],
    });
    await flush();
    expect(markers().map((m) => [m.textContent, m.getAttribute("data-note-id")])).toEqual([
      ["1", "a1"],
      ["3", "b2"],
    ]);
    // Not clickable: clicks still select the element underneath.
    expect(markers()[0]!.style.pointerEvents).toBe("none");
    expect(srcsPosts()).toHaveLength(1);
    expect(srcsPosts()[0]!.origin).toBe("http://localhost:4400");
    expect((srcsPosts()[0]!.msg as { srcs: string[] }).srcs).toContain("src/billing/InvoiceTable.tsx:42:5");
    expect(overlay.selected).toBeNull();
  });

  it("draws each marker as the kit's Note-orange pin (#63), its square corner on the element's top-left corner", async () => {
    $("title").getBoundingClientRect = () =>
      ({ left: 40, top: 100, width: 200, height: 30, right: 240, bottom: 130, x: 40, y: 100, toJSON() {} }) as DOMRect;
    send({ type: "inspa:note-markers", notes: [{ id: "a1", n: 1, src: "src/layout/PageHeader.tsx:8:7" }] });
    await flush();
    const pin = markers()[0]!;
    expect(pin.className).toBe("k-pin");
    expect([pin.style.left, pin.style.top]).toEqual(["40px", "78px"]);
    // Colour, size and shape come from the kit's sheet (--note), not inline styles of the marker's own.
    expect(pin.style.background).toBe("");
    expect(pin.style.borderRadius).toBe("");
  });

  it("follows the element through a re-render and re-sends the srcs only when they change", async () => {
    send({ type: "inspa:note-markers", notes: [{ id: "a1", n: 1, src: "src/layout/PageHeader.tsx:8:7" }] });
    await flush();
    expect(srcsPosts()).toHaveLength(1);
    // Hot reload: the heading is replaced by a new node with the same stamp, plus a new element.
    const h = document.createElement("h1");
    h.setAttribute("data-inspa-src", "src/layout/PageHeader.tsx:8:7");
    $("title").replaceWith(h);
    const extra = document.createElement("p");
    extra.setAttribute("data-inspa-src", "src/layout/PageHeader.tsx:12:7");
    $("app").append(extra);
    // Poll instead of a fixed sleep so the test holds under full-suite load (#372).
    await vi.waitFor(
      () => {
        expect(markers()).toHaveLength(1);
        expect(srcsPosts()).toHaveLength(2);
        expect((srcsPosts()[1]!.msg as { srcs: string[] }).srcs).toContain("src/layout/PageHeader.tsx:12:7");
      },
      { timeout: 5000, interval: 10 },
    );
    // A DOM change that doesn't change the srcs posts nothing.
    $("a").textContent = "changed";
    await new Promise((r) => setTimeout(r, 250)); // intentional: proves nothing is posted within 250ms
    expect(srcsPosts()).toHaveLength(2);
    // The element goes away: the marker hides.
    h.remove();
    await vi.waitFor(
      () => {
        expect(markers()).toHaveLength(0);
        expect((srcsPosts().at(-1)!.msg as { srcs: string[] }).srcs).not.toContain("src/layout/PageHeader.tsx:8:7");
      },
      { timeout: 5000, interval: 10 },
    );
  });

  it("notes: [] removes the markers; an opaque origin gets nothing", async () => {
    send({ type: "inspa:note-markers", notes: [{ id: "a1", n: 1, src: "src/layout/PageHeader.tsx:8:7" }] });
    await flush();
    send({ type: "inspa:note-markers", notes: [] });
    await flush();
    expect(markers()).toHaveLength(0);
    messages = [];
    send({ type: "inspa:note-markers", notes: [{ id: "a1", n: 1, src: "src/layout/PageHeader.tsx:8:7" }] }, "null");
    await flush();
    expect(srcsPosts()).toHaveLength(0);
  });

  it("forwards the bare N key (Note tool) only while selecting", () => {
    const ev = { key: "n", metaKey: false, ctrlKey: false, altKey: false };
    expect(forwardsKey(ev, true)).toBe(true);
    expect(forwardsKey(ev, false)).toBe(false);
  });

  it("forwards ⌥⌘C / ⌥⌘V (copy / paste style, #306) but no other Alt combos", () => {
    const k = (key: string, mods: Partial<{ metaKey: boolean; ctrlKey: boolean }>) => ({ key, metaKey: false, ctrlKey: false, altKey: true, ...mods });
    expect(forwardsKey(k("ç", { metaKey: true }), false)).toBe(true);
    expect(forwardsKey(k("v", { ctrlKey: true }), false)).toBe(true);
    expect(forwardsKey(k("c", {}), true)).toBe(false);
    expect(forwardsKey(k("z", { metaKey: true }), true)).toBe(false);
  });
});
