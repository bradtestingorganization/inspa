// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { collectMarkBoxes } from "../src/boxes.js";
import { installOverlay, type OverlayHandle } from "../src/client.js";
import { PROTOCOL_VERSION, type BoxesMessage, type OverlayToUiMessage } from "../src/protocol.js";

const PAGE = `
  <main id="main" data-inspa-src="src/App.tsx:3:5" data-inspa-component="App">
    <h2 id="th" data-inspa-src="src/Table.tsx:15:11" data-inspa-component="Table">Customer</h2>
    <button id="btn" data-inspa-src="src/ui/Button.tsx:5:3" data-inspa-component="Button" data-inspa-usage="src/App.tsx:9:7">Pay</button>
    <span id="empty" data-inspa-src="src/App.tsx:10:7"></span>
    <span id="off" data-inspa-src="src/App.tsx:11:7">below the fold</span>
    <div data-inspa-overlay="layer"><span id="ov" data-inspa-src="overlay:1:1">x</span></div>
  </main>`;

const RECTS: Record<string, [number, number, number, number]> = {
  main: [0, 0, 800, 600],
  th: [10, 20, 100, 30],
  btn: [200, 40, 80, 32],
  empty: [5, 5, 0, 0],
  off: [10, 5000, 100, 20],
  ov: [0, 0, 10, 10],
};

function fakeRects() {
  for (const [id, [x, y, w, h]] of Object.entries(RECTS)) {
    const el = document.getElementById(id)!;
    el.getBoundingClientRect = () => ({ x, y, left: x, top: y, width: w, height: h, right: x + w, bottom: y + h, toJSON: () => ({}) }) as DOMRect;
  }
}

describe("collectMarkBoxes (#734)", () => {
  beforeEach(() => {
    document.body.innerHTML = PAGE;
    fakeRects();
  });

  it("lists visible stamped elements in document order with their viewport rects", () => {
    const { boxes, truncated } = collectMarkBoxes(document);
    expect(truncated).toBe(false);
    expect(boxes).toEqual([
      { src: "src/App.tsx:3:5", tag: "main", component: "App", x: 0, y: 0, width: 800, height: 600 },
      { src: "src/Table.tsx:15:11", tag: "h2", component: "Table", x: 10, y: 20, width: 100, height: 30 },
      { src: "src/ui/Button.tsx:5:3", tag: "button", component: "Button", usage: "src/App.tsx:9:7", x: 200, y: 40, width: 80, height: 32 },
    ]);
  });

  it("stops at the cap and says so", () => {
    expect(collectMarkBoxes(document, 1)).toMatchObject({ truncated: true, boxes: [{ tag: "main" }] });
  });
});

describe("inspa:get-boxes (#734)", () => {
  let overlay: OverlayHandle;
  let messages: Array<{ msg: OverlayToUiMessage; origin: string }>;

  beforeEach(() => {
    document.body.innerHTML = PAGE;
    fakeRects();
    messages = [];
    overlay = installOverlay({ post: (msg, origin) => messages.push({ msg, origin }), storage: null });
  });
  afterEach(() => overlay.destroy());

  it("answers the asking origin with the boxes and the request id", () => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "inspa:get-boxes", version: PROTOCOL_VERSION, requestId: "r1" },
        source: window.parent,
        origin: "http://127.0.0.1:4400",
      }),
    );
    const answer = messages.find((m) => m.msg.type === "inspa:boxes");
    expect(answer?.origin).toBe("http://127.0.0.1:4400");
    const msg = answer!.msg as BoxesMessage;
    expect(msg.requestId).toBe("r1");
    expect(msg.boxes.map((b) => b.src)).toContain("src/Table.tsx:15:11");
  });

  it("ignores an opaque origin", () => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "inspa:get-boxes", version: PROTOCOL_VERSION, requestId: "r1" },
        source: window.parent,
        origin: "null",
      }),
    );
    expect(messages.some((m) => m.msg.type === "inspa:boxes")).toBe(false);
  });

  it("once asked, sends the boxes again when the page changed them, and only then", async () => {
    const wait = () => new Promise((r) => setTimeout(r, 150));
    const sent = () => messages.filter((m) => m.msg.type === "inspa:boxes").map((m) => m.msg as BoxesMessage);
    document.getElementById("btn")!.textContent = "Before anyone asked";
    await wait();
    expect(sent()).toEqual([]);
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "inspa:get-boxes", version: PROTOCOL_VERSION, requestId: "r1" },
        source: window.parent,
        origin: "http://127.0.0.1:4400",
      }),
    );
    document.getElementById("btn")!.setAttribute("title", "same box");
    await wait();
    expect(sent()).toHaveLength(1);
    document.getElementById("btn")!.remove();
    await wait();
    expect(sent()).toHaveLength(2);
    expect(sent()[1]!.requestId).toBe("");
    expect(sent()[1]!.boxes.map((b) => b.tag)).toEqual(["main", "h2"]);
    expect(messages.at(-1)!.origin).toBe("http://127.0.0.1:4400");
  });

  it("in an editor's frame (Select mode off) it draws no selection of its own: the editor draws it", async () => {
    const parent = Object.getOwnPropertyDescriptor(window, "parent");
    const editor = { postMessage: () => undefined };
    Object.defineProperty(window, "parent", { configurable: true, value: editor });
    try {
      overlay.destroy();
      overlay = installOverlay({ post: (msg, origin) => messages.push({ msg, origin }), storage: null });
      const say = (data: object) =>
        window.dispatchEvent(
          new MessageEvent("message", { data: { version: PROTOCOL_VERSION, ...data }, source: editor as unknown as Window, origin: "http://127.0.0.1:4400" }),
        );
      const drawn = async () => {
        await new Promise((r) => setTimeout(r, 50));
        return [...document.querySelectorAll<HTMLElement>('[data-inspa-overlay="select"]')].filter((e) => e.style.display !== "none").length;
      };
      say({ type: "inspa:select-src", src: "src/ui/Button.tsx:5:3" });
      expect(messages.some((m) => m.msg.type === "inspa:select")).toBe(true);
      expect(await drawn()).toBe(0);
      say({ type: "inspa:mode", on: true });
      expect(await drawn()).toBe(1);
    } finally {
      if (parent) Object.defineProperty(window, "parent", parent);
    }
  });
});
