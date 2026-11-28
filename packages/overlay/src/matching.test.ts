// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installOverlay, type OverlayHandle } from "./client.js";
import { findMatching, parseMatchScope } from "./matching.js";
import { MAX_SELECTION, PROTOCOL_VERSION, type OverlayToUiMessage, type SelectMessage } from "./protocol.js";

const ROW = "src/InvoiceTable.tsx:20:9";
const PILL = "src/StatusPill.tsx:16:10";
const BTN = "src/ui/Button.tsx:5:3";

/** A table whose rows come from one `.map`, pills inside, Buttons from two call sites, and a nested tree. */
const PAGE = `
  <main id="page" data-inspa-src="src/Page.tsx:10:5" data-inspa-component="Page">
    <table data-inspa-src="src/InvoiceTable.tsx:12:5" data-inspa-component="InvoiceTable"><tbody>
      <tr id="r1" data-inspa-src="${ROW}" data-inspa-component="InvoiceTable"><td><span id="p1" data-inspa-src="${PILL}" data-inspa-component="StatusPill">Paid</span></td></tr>
      <tr id="r2" data-inspa-src="${ROW}" data-inspa-component="InvoiceTable"><td><span id="p2" data-inspa-src="${PILL}" data-inspa-component="StatusPill">Due</span></td></tr>
      <tr id="r3" data-inspa-src="${ROW}" data-inspa-component="InvoiceTable" style="display:none"><td><span id="p3" data-inspa-src="${PILL}" data-inspa-component="StatusPill">Overdue</span></td></tr>
    </tbody></table>
    <button id="b1" data-inspa-src="${BTN}" data-inspa-component="Button" data-inspa-usage="src/Page.tsx:30:7">Save</button>
    <button id="b2" data-inspa-src="${BTN}" data-inspa-component="Button" data-inspa-usage="src/Page.tsx:30:7">Save too</button>
    <button id="b3" data-inspa-src="${BTN}" data-inspa-component="Button" data-inspa-usage="src/Page.tsx:41:7">Cancel</button>
    <ul id="t1" data-inspa-src="src/Tree.tsx:4:3" data-inspa-component="Tree" data-inspa-usage="src/Page.tsx:50:5">
      <li><ul id="t2" data-inspa-src="src/Tree.tsx:4:3" data-inspa-component="Tree" data-inspa-usage="src/Tree.tsx:7:9"><li>leaf</li></ul></li>
    </ul>
    <h1 id="lonely" data-inspa-src="src/Page.tsx:11:7" data-inspa-component="Page">Invoices</h1>
    <div data-inspa-overlay><span data-inspa-src="${PILL}">overlay copy</span></div>
  </main>`;

const $ = (id: string) => document.getElementById(id)!;
const ids = (els: Element[]) => els.map((e) => e.id);

describe("findMatching (#445)", () => {
  beforeEach(() => {
    document.body.innerHTML = PAGE;
  });

  it("line: the same source location — every row of one .map, hidden ones included", () => {
    expect(ids(findMatching($("r2")))).toEqual(["r1", "r2", "r3"]);
    expect(ids(findMatching($("p1"), "line"))).toEqual(["p1", "p2", "p3"]); // never the overlay's own copy
  });

  it("line keeps to one call site; component widens to every instance", () => {
    expect(ids(findMatching($("b1"), "line"))).toEqual(["b1", "b2"]);
    expect(ids(findMatching($("b3"), "line"))).toEqual(["b3"]);
    expect(ids(findMatching($("b3"), "component"))).toEqual(["b1", "b2", "b3"]);
    // Not a component instance: component is the same set as line.
    expect(ids(findMatching($("r1"), "component"))).toEqual(["r1", "r2", "r3"]);
  });

  it("nested instances: an instance inside another counts once each, in page order", () => {
    expect(ids(findMatching($("t1"), "line"))).toEqual(["t1"]);
    expect(ids(findMatching($("t2"), "component"))).toEqual(["t1", "t2"]);
  });

  it("none found: only the element itself; unstamped or detached elements match nothing", () => {
    expect(ids(findMatching($("lonely")))).toEqual(["lonely"]);
    expect(findMatching(document.querySelector("td")!)).toEqual([]);
    const gone = $("r1");
    gone.remove();
    expect(ids(findMatching($("r2")))).toEqual(["r2", "r3"]); // only what is rendered now
  });

  it("parses the scope (line unless component is asked for)", () => {
    expect(parseMatchScope("component")).toBe("component");
    expect(parseMatchScope("line")).toBe("line");
    expect(parseMatchScope(undefined)).toBe("line");
    expect(parseMatchScope("everything")).toBe("line");
  });
});

describe("inspa:select-matching in the overlay (#445)", () => {
  let messages: OverlayToUiMessage[];
  let overlay: OverlayHandle;
  const send = (data: object) =>
    window.dispatchEvent(new MessageEvent("message", { data: { version: PROTOCOL_VERSION, ...data }, source: window.parent, origin: "http://localhost:4400" }));
  const lastSelect = () => messages.filter((m) => m.type === "inspa:select").at(-1) as SelectMessage | undefined;

  beforeEach(() => {
    sessionStorage.clear();
    document.body.innerHTML = PAGE;
    messages = [];
    overlay = installOverlay({ post: (msg) => messages.push(msg), mode: "edit", settleMs: 5 });
  });
  afterEach(() => overlay.destroy());

  it("selects every match as one multi-selection; the clicked element stays the primary", () => {
    $("p2").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    send({ type: "inspa:select-matching" });
    expect(overlay.selected).toBe($("p2"));
    expect(ids(overlay.selection)).toEqual(["p1", "p3", "p2"]);
    const msg = lastSelect()!;
    expect(msg.matching).toEqual({ scope: "line", total: 3 });
    expect(msg.multi?.map((m) => m.text)).toEqual(["Paid", "Overdue", "Due"]);
  });

  it("component scope widens across call sites; none found keeps the one element", () => {
    $("b3").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    send({ type: "inspa:select-matching", scope: "line" });
    expect(ids(overlay.selection)).toEqual(["b3"]);
    expect(lastSelect()!.matching).toEqual({ scope: "line", total: 1 });
    expect(lastSelect()!.multi).toBeUndefined();
    send({ type: "inspa:select-matching", scope: "component" });
    expect(ids(overlay.selection)).toEqual(["b1", "b2", "b3"]);
    expect(lastSelect()!.matching).toEqual({ scope: "component", total: 3 });
  });

  it("does nothing without a selection, and later selects don't carry matching", () => {
    send({ type: "inspa:select-matching" });
    expect(lastSelect()).toBeUndefined();
    $("r1").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(lastSelect()!.matching).toBeUndefined();
  });

  it("caps the selection at MAX_SELECTION but reports the total", () => {
    const many = Array.from({ length: MAX_SELECTION + 5 }, (_, i) => `<i id="m${i}" data-inspa-src="src/List.tsx:3:5" data-inspa-component="List">${i}</i>`).join("");
    document.body.insertAdjacentHTML("beforeend", `<div>${many}</div>`);
    $("m7").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    send({ type: "inspa:select-matching" });
    expect(overlay.selection).toHaveLength(MAX_SELECTION);
    expect(overlay.selected).toBe($("m7"));
    expect(lastSelect()!.matching).toEqual({ scope: "line", total: MAX_SELECTION + 5 });
  });
});
