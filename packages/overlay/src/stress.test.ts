// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installOverlay, type OverlayHandle } from "./client.js";
import { PROTOCOL_VERSION, parseStressModes, type OverlayToUiMessage, type SelectMessage, type StressResultMessage } from "./protocol.js";
import {
  LONG_WORD,
  RootStresser,
  TextStresser,
  findBroken,
  pseudoLocalize,
  stressText,
  visibleTextNodes,
  withLongWord,
} from "./stress.js";

const $ = (id: string) => document.getElementById(id)!;

/** Give an element layout numbers jsdom doesn't compute. */
function size(el: Element, box: { left?: number; top?: number; width: number; height: number; scrollWidth?: number; scrollHeight?: number }) {
  const { left = 0, top = 0, width, height } = box;
  const rect = { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) };
  Object.defineProperty(el, "getBoundingClientRect", { configurable: true, value: () => rect });
  Object.defineProperty(el, "clientWidth", { configurable: true, get: () => width });
  Object.defineProperty(el, "clientHeight", { configurable: true, get: () => height });
  Object.defineProperty(el, "scrollWidth", { configurable: true, get: () => box.scrollWidth ?? width });
  Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => box.scrollHeight ?? height });
}

describe("pseudo-localiser (#428)", () => {
  it("accents letters, brackets the text and makes it about 40% longer", () => {
    expect(pseudoLocalize("Invoices")).toBe("[Ïñvóíçéš ····]");
    const long = "New invoice for Acme Corporation";
    const out = pseudoLocalize(long);
    expect(out.length).toBeGreaterThanOrEqual(Math.round(long.length * 1.4));
    expect(out.startsWith("[Ñéw íñvóíçé")).toBe(true);
    expect(out.endsWith("]")).toBe(true);
  });

  it("keeps surrounding whitespace and leaves blank text alone", () => {
    expect(pseudoLocalize("  Paid \n")).toBe("  [Páíd ··] \n");
    expect(pseudoLocalize("   ")).toBe("   ");
    expect(pseudoLocalize("$1,200")).toBe("[$1,200 ···]");
  });

  it("long words add one unbroken 40-character token; empty text wins over everything", () => {
    expect(LONG_WORD).toHaveLength(40);
    expect(LONG_WORD).not.toMatch(/\s/);
    expect(withLongWord(" Due ")).toBe(` Due ${LONG_WORD} `);
    expect(stressText("Due", ["long-text", "long-words"])).toBe(`[Dúé ··] ${LONG_WORD}`);
    expect(stressText("Due", ["long-text", "empty-text"])).toBe("");
    expect(stressText("Due", ["rtl"])).toBe("Due");
  });

  it("parses mode lists from messages", () => {
    expect(parseStressModes(["rtl", "nope", "long-text", "rtl"])).toEqual(["long-text", "rtl"]);
    expect(parseStressModes("rtl")).toEqual([]);
  });
});

describe("text and root stress restore exactly (#428)", () => {
  beforeEach(() => {
    document.body.innerHTML = `<main><h1 id="h">Invoices</h1><p id="p">Due <b>today</b></p><script>var x = 1</script><div data-inspa-overlay><span id="o">overlay</span></div><span id="blank">  </span></main>`;
  });

  it("only touches visible text outside scripts and the overlay", () => {
    const texts = visibleTextNodes(document.body).map((t) => t.data);
    expect(texts).toEqual(["Invoices", "Due ", "today"]);
  });

  it("stresses, switches mode, and restores the original nodes", () => {
    const before = document.body.innerHTML;
    const node = $("h").firstChild as Text;
    const s = new TextStresser();
    s.apply(document.body, ["long-text"]);
    expect($("h").textContent).toBe("[Ïñvóíçéš ····]");
    expect($("o").textContent).toBe("overlay");
    s.apply(document.body, ["empty-text"]);
    expect($("h").textContent).toBe("");
    expect($("p").textContent).toBe("");
    // Emptied nodes are still known: switching back to long text uses the originals.
    s.apply(document.body, ["long-words"]);
    expect($("h").textContent).toBe(`Invoices ${LONG_WORD}`);
    s.apply(document.body, []);
    expect(document.body.innerHTML).toBe(before);
    expect($("h").firstChild).toBe(node); // the same node, not a replacement
  });

  it("keeps the app's own text change as the new original (re-render while stressed)", () => {
    const s = new TextStresser();
    s.apply(document.body, ["long-text"]);
    ($("h").firstChild as Text).data = "Bills"; // React updated the text node
    const added = document.createElement("em");
    added.textContent = "new";
    $("p").append(added);
    s.apply(document.body, ["long-text"]);
    expect($("h").textContent).toBe("[Bíllš ··]");
    expect(added.textContent).toBe("[ñéw ··]");
    s.restore();
    expect($("h").textContent).toBe("Bills");
    expect(added.textContent).toBe("new");
  });

  it("RTL and 200% text set and restore <html> attributes", () => {
    const html = document.documentElement;
    html.setAttribute("dir", "ltr");
    html.style.fontSize = "15px";
    const r = new RootStresser();
    r.apply(html, window, ["rtl", "text-200"]);
    expect(html.getAttribute("dir")).toBe("rtl");
    expect(html.style.getPropertyValue("font-size")).toBe("30px");
    expect(html.style.getPropertyPriority("font-size")).toBe("important");
    r.apply(html, window, ["text-200"]);
    expect(html.getAttribute("dir")).toBe("ltr");
    r.restore(html);
    expect(html.style.fontSize).toBe("15px");
    expect(html.style.getPropertyPriority("font-size")).toBe("");
    html.removeAttribute("dir");
    html.removeAttribute("style");
    r.apply(html, window, ["rtl", "text-200"]);
    r.restore(html);
    expect(html.hasAttribute("dir")).toBe(false);
    expect(html.hasAttribute("style")).toBe(false);
  });
});

describe("overflow detector (#428)", () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <div id="row" data-inspa-src="src/A.tsx:1:1" data-inspa-component="Row">
        <button id="clip" data-inspa-src="src/A.tsx:2:3" data-inspa-component="Button" style="overflow: hidden">Export</button>
        <span id="spill" data-inspa-src="src/A.tsx:3:3">Long label</span>
        <div id="ok" data-inspa-src="src/A.tsx:4:3">fine</div>
        <div id="over" data-inspa-src="src/A.tsx:5:3">overlapping</div>
        <div id="abs" data-inspa-src="src/A.tsx:6:3" style="position: absolute">badge</div>
        <div id="hidden" data-inspa-src="src/A.tsx:7:3" style="display: none">x</div>
      </div>
      <div data-inspa-overlay><span data-inspa-src="overlay:1:1" id="ov">x</span></div>`;
    size($("row"), { width: 300, height: 40 });
    size($("clip"), { left: 0, width: 80, height: 30, scrollWidth: 118 });
    size($("spill"), { left: 250, width: 90, height: 20 });
    size($("ok"), { left: 0, top: 50, width: 100, height: 20 });
    size($("over"), { left: 60, top: 55, width: 100, height: 20 });
    size($("abs"), { left: 0, top: 0, width: 300, height: 40 });
    size($("hidden"), { width: 50, height: 50, scrollWidth: 500 });
    size($("ov"), { width: 10, height: 10, scrollWidth: 100 });
  });

  it("lists clipped, spilling and overlapping elements in document order", () => {
    const { broken, truncated } = findBroken(document, window);
    expect(truncated).toBe(false);
    expect(broken.map((b) => [b.el.id, b.reason])).toEqual([
      ["clip", "clipped"],
      ["spill", "spill"],
      ["over", "overlap"],
    ]);
    expect(broken[0]!.detail).toBe("content clipped by 38px (overflow: hidden)");
    expect(broken[1]!.detail).toBe("text spills past its parent by 40px");
    expect(broken[2]!.detail).toBe("overlaps <div> by 40×15px");
  });

  it("reports visible overflow as overflowing its box, and nothing when everything fits", () => {
    $("clip").style.overflow = "visible";
    expect(findBroken(document, window).broken[0]).toMatchObject({ reason: "overflow", detail: "content overflows its box by 38px" });
    size($("clip"), { width: 80, height: 30 });
    size($("spill"), { left: 200, width: 90, height: 20 });
    size($("over"), { left: 120, top: 55, width: 100, height: 20 });
    expect(findBroken(document, window).broken).toEqual([]);
  });

  it("caps the list", () => {
    expect(findBroken(document, window, 1)).toMatchObject({ truncated: true });
    expect(findBroken(document, window, 1).broken).toHaveLength(1);
  });
});

describe("inspa:stress through the overlay (#428)", () => {
  let overlay: OverlayHandle;
  let messages: OverlayToUiMessage[];
  const fromParent = (data: unknown) => window.dispatchEvent(new MessageEvent("message", { data, source: window.parent }));
  const results = () => messages.filter((m): m is StressResultMessage => m.type === "inspa:stress-result");

  beforeEach(() => {
    document.body.innerHTML = `<main id="main" data-inspa-src="src/App.tsx:3:5" data-inspa-component="App"><h1 id="title" data-inspa-src="src/App.tsx:4:7" data-inspa-component="App" style="overflow: hidden">Invoices</h1></main>`;
    size($("main"), { width: 300, height: 100 });
    size($("title"), { width: 100, height: 30, scrollWidth: 150 });
    messages = [];
    overlay = installOverlay({ post: (m) => messages.push(m), storage: null });
  });
  afterEach(() => {
    overlay.destroy();
    document.documentElement.removeAttribute("dir");
  });

  it("applies, reports, selects a row, re-applies after a re-render, and restores when off", async () => {
    fromParent({ type: "inspa:stress", version: PROTOCOL_VERSION, modes: ["long-text", "rtl"] });
    expect($("title").textContent).toBe("[Ïñvóíçéš ····]");
    expect(document.documentElement.getAttribute("dir")).toBe("rtl");
    // Poll for the measured report instead of sleeping a fixed time, so it holds under load (#539).
    await vi.waitFor(() => {
      const r = results().at(-1)!;
      expect(r.modes).toEqual(["long-text", "rtl"]);
      expect(r.broken).toEqual([
        { id: 1, src: "src/App.tsx:4:7", component: "App", tag: "h1", reason: "clipped", detail: "content clipped by 50px (overflow: hidden)" },
      ]);
    }, { timeout: 5000, interval: 10 });

    fromParent({ type: "inspa:stress-select", version: PROTOCOL_VERSION, id: 1 });
    expect(overlay.selected).toBe($("title"));
    expect(messages.some((m): m is SelectMessage => m.type === "inspa:select" && m.src === "src/App.tsx:4:7")).toBe(true);

    // A hot reload re-renders the heading: the new node is stressed too.
    const fresh = document.createElement("h1");
    fresh.textContent = "Bills";
    $("title").replaceWith(fresh);
    await vi.waitFor(() => expect(fresh.textContent).toBe("[Bíllš ··]"), { timeout: 5000, interval: 10 });

    fromParent({ type: "inspa:stress", version: PROTOCOL_VERSION, modes: [] });
    expect(fresh.textContent).toBe("Bills");
    expect(document.documentElement.hasAttribute("dir")).toBe(false);
    expect(results().at(-1)).toMatchObject({ modes: [], broken: [] });
  });

  it("restores the text exactly when nothing re-rendered, and ignores inline text editing while text is stressed", () => {
    const before = document.body.innerHTML;
    fromParent({ type: "inspa:hello", version: PROTOCOL_VERSION });
    fromParent({ type: "inspa:stress", version: PROTOCOL_VERSION, modes: ["empty-text"] });
    expect($("title").textContent).toBe("");
    fromParent({ type: "inspa:text-begin", version: PROTOCOL_VERSION, src: "src/App.tsx:4:7" });
    expect($("title").isContentEditable || $("title").getAttribute("contenteditable") === "true").toBe(false);
    fromParent({ type: "inspa:stress", version: PROTOCOL_VERSION, modes: [] });
    expect(document.body.innerHTML).toBe(before);
  });

  it("says inspa:ready again when the editor adopts an already loaded frame (inspa:announce)", () => {
    messages.length = 0;
    fromParent({ type: "inspa:announce", version: PROTOCOL_VERSION });
    expect(messages.some((m) => m.type === "inspa:ready")).toBe(true);
  });
});
