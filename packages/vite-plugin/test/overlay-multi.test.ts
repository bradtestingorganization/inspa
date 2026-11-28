// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installOverlay, OVERLAY_ATTRIBUTE, type OverlayHandle } from "../src/overlay/client.js";
import {
  isInspaMessage,
  MAX_SELECTION,
  type OverlayToUiMessage,
  type SelectMessage,
  type TreeMessage,
} from "../src/overlay/protocol.js";

const PAGE = `
  <main id="page" data-inspa-src="src/Page.tsx:10:5" data-inspa-component="Page">
    <button id="a" data-inspa-src="src/ui/Button.tsx:5:3" data-inspa-component="Button" data-inspa-usage="src/Page.tsx:12:7">Save</button>
    <button id="b" data-inspa-src="src/ui/Button.tsx:5:3" data-inspa-component="Button" data-inspa-usage="src/Page.tsx:13:7">Cancel</button>
    <h1 id="title" data-inspa-src="src/Page.tsx:11:7" data-inspa-component="Page">Invoices</h1>
  </main>`;

describe("overlay multi-select (#257)", () => {
  let messages: { msg: OverlayToUiMessage; origin?: string }[];
  let overlay: OverlayHandle;
  const $ = (id: string) => document.getElementById(id)!;
  const click = (id: string, shiftKey = false) =>
    $(id).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey }));
  const send = (data: unknown, origin = "http://localhost:4400") =>
    window.dispatchEvent(new MessageEvent("message", { data: { version: 1, ...(data as object) }, source: window.parent, origin }));
  const selects = () => messages.filter((m) => m.msg.type === "inspa:select").map((m) => m.msg as SelectMessage);
  const lastSelect = () => selects().at(-1)!;
  const types = () => messages.map((m) => m.msg.type);
  const flush = () => new Promise((r) => requestAnimationFrame(() => r(null)));
  // Wait on the overlay's observer/debounce by polling, not by a fixed sleep: the
  // full suite runs under heavy load and a 40ms sleep was flaky (#372).
  const settle = (check: () => void) => vi.waitFor(check, { timeout: 5000, interval: 10 });
  const shownBoxes = () =>
    [...document.querySelectorAll<HTMLElement>(`[${OVERLAY_ATTRIBUTE}="select"]`)].filter((b) => b.style.display === "block");

  beforeEach(() => {
    sessionStorage.clear();
    document.body.innerHTML = PAGE;
    messages = [];
    overlay = installOverlay({ post: (msg, origin) => messages.push({ msg, origin }), mode: "edit", settleMs: 5 });
  });
  afterEach(() => overlay.destroy());

  it("shift-click adds elements; inspa:select carries multi (oldest first, primary last)", async () => {
    click("a");
    expect(lastSelect().multi).toBeUndefined(); // a single selection is unchanged on the wire
    click("b", true);
    expect(overlay.selected).toBe($("b"));
    expect(overlay.selection).toEqual([$("a"), $("b")]);
    const msg = lastSelect();
    expect(isInspaMessage(msg)).toBe(true);
    expect(msg.usage).toBe("src/Page.tsx:13:7"); // flat fields: the primary
    expect(msg.multi?.map((m) => m.usage)).toEqual(["src/Page.tsx:12:7", "src/Page.tsx:13:7"]);
    expect(msg.multi?.every((m) => typeof m.nodeId === "string")).toBe(true);
    await flush();
    expect(shownBoxes()).toHaveLength(2); // every selected element is outlined
  });

  it("posts computed styles for every selected element before the select", () => {
    click("a");
    messages = [];
    click("title", true);
    const computed = messages.filter((m) => m.msg.type === "inspa:computed-style").map((m) => (m.msg as { src: string }).src);
    expect(computed).toEqual(["src/ui/Button.tsx:5:3", "src/Page.tsx:11:7"]);
    expect(types().at(-1)).toBe("inspa:select");
  });

  it("select-src with srcs selects every instance of those call sites at once (#338)", () => {
    send({ type: "inspa:select-src", src: "src/Page.tsx:12:7", srcs: ["src/Page.tsx:12:7", "src/Page.tsx:13:7", "src/Other.tsx:1:1"] });
    expect(overlay.selection).toEqual([$("a"), $("b")]);
    expect(lastSelect().multi?.map((m) => m.usage)).toEqual(["src/Page.tsx:12:7", "src/Page.tsx:13:7"]);
    messages = [];
    send({ type: "inspa:select-src", src: "src/Other.tsx:1:1", srcs: ["src/Other.tsx:1:1"] });
    expect(types()).toEqual(["inspa:select-missing"]);
    expect(overlay.selection).toEqual([$("a"), $("b")]); // nothing here: the selection is kept
  });

  it("shift-click on a selected element removes it; removing the last one deselects", () => {
    click("a");
    click("b", true);
    click("title", true);
    click("b", true); // an extra: removed, primary stays
    expect(overlay.selection).toEqual([$("a"), $("title")]);
    expect(lastSelect().multi?.map((m) => m.tag)).toEqual(["button", "h1"]);
    click("title", true); // the primary: the previous one becomes primary
    expect(overlay.selected).toBe($("a"));
    expect(overlay.selection).toEqual([$("a")]);
    expect(lastSelect().multi).toBeUndefined();
    click("a", true);
    expect(overlay.selected).toBeNull();
    expect(types().at(-1)).toBe("inspa:deselect");
  });

  it("a plain click goes back to a single selection, Esc and inspa:clear clear everything", async () => {
    click("a");
    click("b", true);
    click("title");
    expect(overlay.selection).toEqual([$("title")]);
    expect(lastSelect().multi).toBeUndefined();
    await flush();
    expect(shownBoxes()).toHaveLength(1);

    click("a", true);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(overlay.selection).toEqual([]);
    expect(types().at(-1)).toBe("inspa:deselect");

    click("a");
    click("b", true);
    send({ type: "inspa:clear" });
    expect(overlay.selection).toEqual([]);
  });

  it("select-node with toggle adds from the Layers panel; the tree lists selectedIds", async () => {
    send({ type: "inspa:get-tree" });
    const tree = () => messages.filter((m) => m.msg.type === "inspa:tree").map((m) => m.msg as TreeMessage);
    const [a, b] = tree()[0]!.nodes[0]!.children;
    send({ type: "inspa:select-node", id: a!.id });
    send({ type: "inspa:select-node", id: b!.id, toggle: true });
    expect(overlay.selection).toEqual([$("a"), $("b")]);
    await settle(() => expect(tree().at(-1)!.selectedIds).toEqual([a!.id, b!.id]));
    send({ type: "inspa:select-node", id: a!.id }); // no toggle: single again
    expect(overlay.selection).toEqual([$("a")]);
  });

  it("comment mode ignores shift-click selection", () => {
    overlay.setMode("comment");
    overlay.toggle($("a"));
    expect(overlay.selection).toEqual([]);
  });

  it(`stops at ${MAX_SELECTION} elements`, () => {
    const page = $("page");
    for (let i = 0; i < MAX_SELECTION + 2; i++) {
      const p = document.createElement("p");
      p.id = `p${i}`;
      p.setAttribute("data-inspa-src", `src/Page.tsx:${30 + i}:5`);
      p.setAttribute("data-inspa-component", "Page");
      page.append(p);
    }
    click("p0");
    for (let i = 1; i < MAX_SELECTION + 2; i++) click(`p${i}`, true);
    expect(overlay.selection).toHaveLength(MAX_SELECTION);
  });

  it("hot reload: re-finds a replaced extra and re-sends the multi-selection; drops one that is gone", async () => {
    click("a");
    click("title", true);
    // React replaces the first button's node (same stamp).
    const fresh = $("a").cloneNode(true) as HTMLElement;
    $("a").replaceWith(fresh);
    await settle(() => {
      expect(overlay.selection).toEqual([fresh, $("title")]);
      expect(lastSelect().restored).toBe("kept");
      expect(lastSelect().multi).toHaveLength(2);
    });

    $("a").remove();
    await settle(() => {
      expect(overlay.selection).toEqual([$("title")]);
      expect(lastSelect().multi).toBeUndefined();
    });
  });
});
