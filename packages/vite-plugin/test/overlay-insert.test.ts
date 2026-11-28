// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installOverlay, OVERLAY_ATTRIBUTE, type OverlayHandle } from "../src/overlay/client.js";
import { dropTarget, indicatorBox, insertWhere, instanceUsage } from "../src/overlay/insert.js";
import type { InsertDropMessage, OverlayToUiMessage } from "../src/overlay/protocol.js";

const PAGE = `
  <main id="page" data-inspa-src="src/Page.tsx:10:5" data-inspa-component="Page">
    <header id="header" data-inspa-src="src/PageHeader.tsx:11:5" data-inspa-component="PageHeader"><h1 id="title" data-inspa-src="src/PageHeader.tsx:12:7" data-inspa-component="PageHeader">Invoices</h1></header>
    <button id="a" data-inspa-src="src/ui/Button.tsx:5:3" data-inspa-component="Button" data-inspa-usage="src/Page.tsx:12:7">Save</button>
    <input id="field" data-inspa-src="src/Page.tsx:14:7" data-inspa-component="Page" />
  </main>`;

describe("insert placement (#339)", () => {
  const box = { left: 0, top: 100, width: 200, height: 100 };
  it("top quarter before, bottom quarter after, the middle inside", () => {
    expect(insertWhere(box, 50, 105, { horizontal: false, canInside: true })).toBe("before");
    expect(insertWhere(box, 50, 150, { horizontal: false, canInside: true })).toBe("inside");
    expect(insertWhere(box, 50, 195, { horizontal: false, canInside: true })).toBe("after");
    expect(insertWhere(box, 10, 150, { horizontal: true, canInside: true })).toBe("before");
    expect(insertWhere(box, 190, 150, { horizontal: true, canInside: true })).toBe("after");
  });
  it("halves when the element can't hold children", () => {
    expect(insertWhere(box, 50, 140, { horizontal: false, canInside: false })).toBe("before");
    expect(insertWhere(box, 50, 160, { horizontal: false, canInside: false })).toBe("after");
  });
  it("draws a line on the edge, or the box for inside", () => {
    expect(indicatorBox(box, "after", false)).toMatchObject({ left: 0, width: 200, height: 3 });
    expect(indicatorBox(box, "after", false).top).toBeGreaterThan(198);
    expect(indicatorBox(box, "before", true)).toMatchObject({ top: 100, width: 3, height: 100 });
    expect(indicatorBox(box, "inside", false)).toEqual(box);
  });
  it("finds a component root's call site from React's fiber", () => {
    document.body.innerHTML = PAGE;
    const header = document.getElementById("header")!;
    const title = document.getElementById("title")!;
    const pageHeader = { type: function PageHeader() {}, memoizedProps: { "data-inspa-usage": "src/Page.tsx:11:7" }, return: null };
    const headerFiber = { type: "header", return: pageHeader };
    Object.assign(header, { __reactFiber$x: headerFiber });
    Object.assign(title, { __reactFiber$x: { type: "h1", return: headerFiber } });
    expect(instanceUsage(header)).toBe("src/Page.tsx:11:7");
    expect(instanceUsage(title)).toBeUndefined(); // nested inside the header: not the instance's root
    expect(dropTarget(header)).toMatchObject({ src: "src/PageHeader.tsx:11:5", usage: "src/Page.tsx:11:7", component: "PageHeader", site: "src/Page.tsx:11:7" });
    expect(dropTarget(title).site).toBe("src/PageHeader.tsx:12:7");
    expect(dropTarget(document.getElementById("a")!).site).toBe("src/Page.tsx:12:7");
  });
});

describe("overlay insert mode (#339)", () => {
  let messages: OverlayToUiMessage[];
  let overlay: OverlayHandle;
  const $ = (id: string) => document.getElementById(id)!;
  const send = (data: unknown) =>
    window.dispatchEvent(new MessageEvent("message", { data: { version: 1, ...(data as object) }, source: window.parent, origin: "http://localhost:4400" }));
  const mouse = (id: string, type: string, y = 0) =>
    $(id).dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 1, clientY: y }));
  const flush = () => new Promise((r) => requestAnimationFrame(() => r(null)));
  const mark = () => document.querySelector<HTMLElement>(`[${OVERLAY_ATTRIBUTE}="insert"]`)!;
  const label = () => document.querySelector<HTMLElement>(`[${OVERLAY_ATTRIBUTE}="insert-label"]`)!;

  beforeEach(() => {
    sessionStorage.clear();
    document.body.innerHTML = PAGE;
    messages = [];
    overlay = installOverlay({ post: (msg) => messages.push(msg), mode: "off", settleMs: 5 });
  });
  afterEach(() => overlay.destroy());

  it("shows where it goes on hover, and a click posts insert-drop (the app sees no click)", async () => {
    let appClicks = 0;
    $("a").addEventListener("click", () => appClicks++);
    send({ type: "inspa:insert-begin", label: "<Button>" });
    mouse("a", "mousemove");
    await flush();
    expect(mark().style.display).toBe("block");
    expect(label().textContent).toMatch(/^Insert <Button> (before|after|inside) <Button>$/);
    mouse("a", "click");
    expect(appClicks).toBe(0);
    const drop = messages.find((m) => m.type === "inspa:insert-drop") as InsertDropMessage;
    expect(drop.target).toMatchObject({ src: "src/ui/Button.tsx:5:3", usage: "src/Page.tsx:12:7", site: "src/Page.tsx:12:7" });
    expect(["before", "after", "inside"]).toContain(drop.where);
    // One drop ends insert mode: the next click is an ordinary (blocked-free, mode off) one.
    await flush();
    expect(mark().style.display).toBe("none");
    mouse("a", "click");
    expect(appClicks).toBe(1);
    expect(messages.filter((m) => m.type === "inspa:insert-drop")).toHaveLength(1);
  });

  it("a void element only takes before/after", () => {
    send({ type: "inspa:insert-begin", label: "<Button>" });
    mouse("field", "click");
    const drop = messages.find((m) => m.type === "inspa:insert-drop") as InsertDropMessage;
    expect(["before", "after"]).toContain(drop.where);
  });

  it("Esc cancels and tells the UI; the UI can cancel too", async () => {
    send({ type: "inspa:insert-begin", label: "<Button>" });
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(messages.map((m) => m.type)).toContain("inspa:insert-cancel");
    mouse("a", "click");
    expect(messages.some((m) => m.type === "inspa:insert-drop")).toBe(false);
    send({ type: "inspa:insert-begin", label: "<Card>" });
    send({ type: "inspa:insert-cancel" });
    mouse("a", "click");
    expect(messages.some((m) => m.type === "inspa:insert-drop")).toBe(false);
  });
});
