// @vitest-environment happy-dom
// Inline text editing in the overlay (#236): double-click → ask the UI → edit in place → commit / cancel / revert.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installOverlay, type OverlayHandle } from "../src/client.js";
import type { OverlayToUiMessage } from "../src/protocol.js";

const UI = "http://127.0.0.1:4318";
let overlay: OverlayHandle;
let messages: OverlayToUiMessage[];
let targets: (string | undefined)[];

const $ = (id: string) => document.getElementById(id)!;
const fromParent = (data: unknown, origin = UI) =>
  window.dispatchEvent(new MessageEvent("message", { data: { version: 1, ...(data as object) }, origin, source: window.parent }));
function mouse(target: Element, type: string) {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true });
  target.dispatchEvent(e);
  return e;
}
function key(target: Element, k: string) {
  const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true });
  target.dispatchEvent(e);
  return e;
}
const sent = (type: string) => messages.filter((m) => m.type === type);

beforeEach(() => {
  document.body.innerHTML = `
    <main>
      <h1 id="title" data-inspa-src="src/App.tsx:4:7" data-inspa-component="App">Invoices</h1>
      <button id="pay" data-inspa-src="src/ui/Button.tsx:2:40" data-inspa-component="Button"
        data-inspa-usage="src/App.tsx:9:9">Pay</button>
    </main>`;
  messages = [];
  targets = [];
  overlay = installOverlay({
    mode: "edit",
    storage: null,
    post: (m, t) => {
      messages.push(m);
      targets.push(t);
    },
  });
});
afterEach(() => overlay.destroy());

/** Select #title, double-click it, and (optionally) let the UI say "go". */
function startEditing(id = "title", begin = true) {
  fromParent({ type: "inspa:hello" });
  mouse($(id), "click");
  mouse($(id), "dblclick");
  if (begin) fromParent({ type: "inspa:text-begin", src: $(id).getAttribute("data-inspa-src") });
}

describe("inline text editing (#236)", () => {
  it("double-clicking the selection asks the UI (hello origin only), and begins only when told", () => {
    startEditing("title", false);
    const [req] = sent("inspa:text-request");
    expect(req).toEqual({ type: "inspa:text-request", version: 1, src: "src/App.tsx:4:7", text: "Invoices", count: 1 });
    expect(targets[messages.indexOf(req!)]).toBe(UI);
    expect($("title").hasAttribute("contenteditable")).toBe(false);
    fromParent({ type: "inspa:text-begin", src: "src/Other.tsx:1:1" }); // not what was asked
    expect($("title").hasAttribute("contenteditable")).toBe(false);
    fromParent({ type: "inspa:text-begin", src: "src/App.tsx:4:7" });
    expect($("title").getAttribute("contenteditable")).toMatch(/plaintext-only|true/);
    expect($("title").hasAttribute("data-inspa-editing")).toBe(true);
  });

  it("goes on from what was typed before it could take the keys, and commits it if Enter came too", () => {
    startEditing("title", false);
    fromParent({ type: "inspa:text-begin", src: "src/App.tsx:4:7", typed: "My t" });
    expect($("title").textContent).toBe("My t");
    expect($("title").hasAttribute("data-inspa-editing")).toBe(true);
    key($("title"), "Enter");
    expect(sent("inspa:text-commit")[0]).toMatchObject({ text: "My t", before: "Invoices" });
    fromParent({ type: "inspa:text-revert", src: "src/App.tsx:4:7" });

    mouse($("title"), "dblclick");
    fromParent({ type: "inspa:text-begin", src: "src/App.tsx:4:7", typed: "My tasks", done: true });
    expect($("title").hasAttribute("data-inspa-editing")).toBe(false);
    expect(sent("inspa:text-commit")[1]).toMatchObject({ text: "My tasks", before: "Invoices" });
  });

  it("sends no text request before hello, or for an element that isn't selected", () => {
    mouse($("title"), "click");
    mouse($("title"), "dblclick");
    expect(sent("inspa:text-request")).toHaveLength(0);
    fromParent({ type: "inspa:hello" });
    mouse($("pay"), "dblclick"); // #title is selected, not #pay
    expect(sent("inspa:text-request")).toHaveLength(0);
  });

  it("Enter commits the new text with the old one, keeps the app out of the keys, and keeps React's text node", () => {
    const node = $("title").firstChild as Text;
    let appKeys = 0;
    $("title").addEventListener("keydown", () => appKeys++);
    startEditing();
    node.data = "Billing history"; // what typing does to the text node
    const e = key($("title"), "Enter");
    expect(e.defaultPrevented).toBe(true);
    expect(appKeys).toBe(0);
    const [commit] = sent("inspa:text-commit");
    expect(commit).toEqual({ type: "inspa:text-commit", version: 1, src: "src/App.tsx:4:7", text: "Billing history", before: "Invoices" });
    expect(targets[messages.indexOf(commit!)]).toBe(UI);
    expect($("title").hasAttribute("contenteditable")).toBe(false);
    expect($("title").firstChild).toBe(node);
    expect($("title").textContent).toBe("Billing history"); // until hot reload brings the real change
  });

  it("goes on in the new element, with the words typed so far, when a hot update replaces it", async () => {
    const swap = () => {
      const next = $("title").cloneNode(false) as HTMLElement;
      for (const a of ["contenteditable", "data-inspa-editing"]) next.removeAttribute(a);
      next.textContent = "Invoices";
      $("title").dispatchEvent(new FocusEvent("focusout", { bubbles: true })); // Chrome sends it before the removal
      $("title").replaceWith(next);
    };
    startEditing("title", false);
    swap(); // while the words are looked up
    fromParent({ type: "inspa:text-begin", src: "src/App.tsx:4:7" });
    expect($("title").hasAttribute("contenteditable")).toBe(true);
    $("title").textContent = "Billing hist";
    swap(); // while typing
    await expect.poll(() => $("title").hasAttribute("contenteditable")).toBe(true);
    expect($("title").textContent).toBe("Billing hist");
    expect(sent("inspa:text-commit")).toHaveLength(0);
    key($("title"), "Enter");
    expect(sent("inspa:text-commit")).toMatchObject([{ text: "Billing hist", before: "Invoices" }]);
  });

  it("says typing is over when its element is gone, so the editor isn't left waiting", () => {
    startEditing("title", false);
    $("title").remove();
    fromParent({ type: "inspa:text-begin", src: "src/App.tsx:4:7" });
    expect(sent("inspa:text-cancel")).toMatchObject([{ src: "src/App.tsx:4:7" }]);
  });

  it("puts React's own nodes back even when typing replaced them, and revert restores the old text", () => {
    const node = $("title").firstChild as Text;
    startEditing();
    $("title").replaceChildren(document.createTextNode("Bills"));
    key($("title"), "Enter");
    expect($("title").firstChild).toBe(node);
    expect(node.data).toBe("Bills");
    fromParent({ type: "inspa:text-revert", src: "src/App.tsx:4:7" });
    expect(node.data).toBe("Invoices");
  });

  it("undone before React rendered the new text: the typed words go; once it has rendered them, React's own render decides", () => {
    const title = $("title") as HTMLElement & { __reactProps$t?: unknown };
    const undone = () => fromParent({ type: "inspa:text-revert", src: "src/App.tsx:4:7", undone: true });
    const type = (text: string) => {
      startEditing();
      title.textContent = text;
      key(title, "Enter");
    };
    title.__reactProps$t = { children: "Invoices" };
    type("Bills");
    undone();
    expect(title.textContent).toBe("Invoices");

    type("Bills");
    title.__reactProps$t = { children: "Bills" };
    undone();
    expect(title.textContent).toBe("Bills");
    delete title.__reactProps$t;
  });

  it("Space inside a <button> types a space instead of activating it (#374)", () => {
    let clicks = 0;
    $("pay").addEventListener("click", () => clicks++);
    startEditing("pay");
    clicks = 0;
    const node = $("pay").firstChild as Text;
    node.data = "Add";
    const range = document.createRange();
    range.setStart(node, 3);
    range.collapse(true);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    const e = key($("pay"), " ");
    expect(e.defaultPrevented).toBe(true);
    expect($("pay").textContent).toBe("Add ");
    node.data += "customer"; // the rest of the typing
    key($("pay"), "Enter");
    const [commit] = sent("inspa:text-commit");
    expect(commit).toMatchObject({ src: "src/ui/Button.tsx:2:40", text: "Add customer", before: "Pay" });
    expect(clicks).toBe(0);
  });

  it("no handles while typing (OV-9): the selection keeps its outline, its corner squares and design knobs hide", async () => {
    const flush = () => new Promise((r) => requestAnimationFrame(() => r(null)));
    fromParent({ type: "inspa:mode", mode: "design" });
    fromParent({ type: "inspa:hello" });
    mouse($("title"), "click");
    await flush();
    const box = document.querySelector<HTMLElement>('[data-inspa-overlay="select"]')!;
    const corners = () => Array.from(box.querySelectorAll("i")).map((i) => (i as HTMLElement).style.display);
    const knobs = () => Array.from(document.querySelectorAll<HTMLElement>('[data-inspa-overlay="handle"]')).filter((k) => k.style.display !== "none");
    expect(box.style.display).toBe("block");
    expect(corners()).toEqual(["", "", "", ""]);
    expect(knobs().length).toBeGreaterThan(0);
    mouse($("title"), "dblclick");
    fromParent({ type: "inspa:text-begin", src: "src/App.tsx:4:7" });
    await flush();
    expect(box.style.display).toBe("block");
    expect(box.hasAttribute("data-typing")).toBe(true);
    expect(corners()).toEqual(["none", "none", "none", "none"]);
    expect(knobs()).toHaveLength(0);
    key($("title"), "Escape");
    await flush();
    expect(corners()).toEqual(["", "", "", ""]);
    expect(knobs().length).toBeGreaterThan(0);
  });

  it("Space in a non-button element is left to the browser", () => {
    startEditing();
    expect(key($("title"), " ").defaultPrevented).toBe(false);
  });

  it("Escape keeps the typed text without deselecting (OV-9); unchanged or empty text cancels", () => {
    startEditing();
    ($("title").firstChild as Text).data = "Paid";
    const e = key($("title"), "Escape");
    expect(e.defaultPrevented).toBe(true);
    expect($("title").textContent).toBe("Paid");
    expect($("title").hasAttribute("contenteditable")).toBe(false);
    expect(overlay.selected).toBe($("title"));
    expect(sent("inspa:text-commit")).toHaveLength(1);
    expect(sent("inspa:text-commit")[0]).toMatchObject({ src: "src/App.tsx:4:7", text: "Paid", before: "Invoices" });
    expect(sent("inspa:text-cancel")).toHaveLength(0);
    fromParent({ type: "inspa:text-revert", src: "src/App.tsx:4:7" }); // ⌘Z (or a failed write) puts it back
    expect($("title").textContent).toBe("Invoices");

    mouse($("title"), "dblclick");
    fromParent({ type: "inspa:text-begin", src: "src/App.tsx:4:7" });
    key($("title"), "Escape"); // nothing typed: nothing to keep
    expect($("title").textContent).toBe("Invoices");
    expect(sent("inspa:text-cancel")).toHaveLength(1);

    mouse($("title"), "dblclick");
    fromParent({ type: "inspa:text-begin", src: "src/App.tsx:4:7" });
    ($("title").firstChild as Text).data = "   ";
    key($("title"), "Enter");
    expect($("title").textContent).toBe("Invoices");
    expect(sent("inspa:text-cancel")).toHaveLength(2);
  });

  it("a canvas mode switch cancels the edit without committing; the same mode leaves it alone (#523)", () => {
    startEditing();
    ($("title").firstChild as Text).data = "Changed";
    fromParent({ type: "inspa:mode", mode: "edit" }); // already on: nothing happens
    expect($("title").hasAttribute("data-inspa-editing")).toBe(true);
    fromParent({ type: "inspa:mode", mode: "design" });
    fromParent({ type: "inspa:clear" }); // what the UI sends next
    expect($("title").textContent).toBe("Invoices");
    expect($("title").hasAttribute("data-inspa-editing")).toBe(false);
    expect(sent("inspa:text-cancel")).toHaveLength(1);
    expect(sent("inspa:text-commit")).toHaveLength(0);
  });

  it("clicks inside the text don't reach the app; a click elsewhere commits", () => {
    let appClicks = 0;
    $("title").addEventListener("click", () => appClicks++);
    startEditing();
    const inside = mouse($("title"), "click");
    expect(appClicks).toBe(0);
    expect(inside.defaultPrevented).toBe(true);
    expect(overlay.selected).toBe($("title"));
    ($("title").firstChild as Text).data = "Paid invoices";
    mouse($("pay"), "mousedown");
    expect(sent("inspa:text-commit")).toHaveLength(1);
    expect($("title").hasAttribute("contenteditable")).toBe(false);
  });

  it("a composite's usage goes along with the request and the commit", () => {
    startEditing("pay");
    expect(sent("inspa:text-request")[0]).toMatchObject({ src: "src/ui/Button.tsx:2:40", usage: "src/App.tsx:9:9", text: "Pay" });
    ($("pay").firstChild as Text).data = "Pay now";
    key($("pay"), "Enter");
    expect(sent("inspa:text-commit")[0]).toMatchObject({ usage: "src/App.tsx:9:9", text: "Pay now", before: "Pay" });
  });
});

describe("the element bar's Edit text (inspa:text-ask)", () => {
  it("makes the request a double-click makes, for the selection only, and then begins as usual", () => {
    fromParent({ type: "inspa:hello" });
    fromParent({ type: "inspa:text-ask", src: "src/App.tsx:4:7" }); // nothing selected yet
    expect(sent("inspa:text-request")).toHaveLength(0);
    mouse($("title"), "click");
    fromParent({ type: "inspa:text-ask", src: "src/ui/Button.tsx:2:40" }); // not the selection
    expect(sent("inspa:text-request")).toHaveLength(0);
    fromParent({ type: "inspa:text-ask", src: "src/App.tsx:4:7" });
    expect(sent("inspa:text-request")).toEqual([{ type: "inspa:text-request", version: 1, src: "src/App.tsx:4:7", text: "Invoices", count: 1 }]);
    fromParent({ type: "inspa:text-begin", src: "src/App.tsx:4:7" });
    expect($("title").getAttribute("contenteditable")).toMatch(/plaintext-only|true/);
  });
});
