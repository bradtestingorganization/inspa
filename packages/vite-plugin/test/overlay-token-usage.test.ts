// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installOverlay, OVERLAY_ATTRIBUTE, type OverlayHandle } from "../src/overlay/client.js";
import { type OverlayToUiMessage, type SelectMessage, type TokenUsageResultMessage } from "../src/overlay/protocol.js";
import { matchTokenUsage, meaningful, normalizeValue, type StyleLike } from "../src/overlay/tokenUsage.js";

const styleOf = (m: Record<string, string>): StyleLike => ({ getPropertyValue: (p) => m[p] ?? "" });

describe("matchTokenUsage (#356)", () => {
  const tree = () => {
    document.body.innerHTML = `<main id="m"><button id="b"><span id="s">x</span></button><p id="p">y</p></main>`;
    return ["m", "b", "s", "p"].map((id) => document.getElementById(id)!);
  };

  it("matches non-inherited properties on every element that has them", () => {
    const els = tree();
    const styles = new Map<Element, StyleLike>([
      [els[0]!, styleOf({ "background-color": "rgb(255, 255, 255)" })],
      [els[1]!, styleOf({ "background-color": "rgb(43, 89, 255)", "padding-top": "8px" })],
      [els[2]!, styleOf({ "background-color": "rgba(0, 0, 0, 0)" })],
      [els[3]!, styleOf({ "background-color": "rgb(43, 89, 255)" })],
    ]);
    const m = matchTokenUsage(els, (el) => styles.get(el) ?? null, { "background-color": "rgb(43, 89, 255)" });
    expect(m.map((x) => x.el.id)).toEqual(["b", "p"]);
    expect(m[0]!.properties).toEqual(["background-color"]);
  });

  it("an inherited property counts only where it changes", () => {
    const els = tree();
    const styles = new Map<Element, StyleLike>([
      [els[0]!, styleOf({ color: "rgb(26, 29, 36)" })],
      [els[1]!, styleOf({ color: "rgb(255, 255, 255)" })],
      [els[2]!, styleOf({ color: "rgb(255, 255, 255)" })], // inherited from the button
      [els[3]!, styleOf({ color: "rgb(26, 29, 36)" })], // inherited from main
    ]);
    const read = (el: Element) => styles.get(el) ?? null;
    expect(matchTokenUsage(els, read, { color: "rgb(255, 255, 255)" }).map((x) => x.el.id)).toEqual(["b"]);
    expect(matchTokenUsage(els, read, { color: "rgb(26, 29, 36)" }).map((x) => x.el.id)).toEqual(["m"]);
  });

  it("border/outline colours count only where the border or outline is drawn (QA on #358)", () => {
    const els = tree();
    const white = "rgb(255, 255, 255)";
    const styles = new Map<Element, StyleLike>([
      // Sets color; border/outline colours follow currentColor but nothing is drawn.
      [els[1]!, styleOf({ color: white, "border-top-color": white, "border-top-style": "none", "border-top-width": "0px", "outline-color": white, "outline-style": "none", "outline-width": "3px" })],
      // A real 1px solid top border in the token colour.
      [els[3]!, styleOf({ "border-top-color": white, "border-top-style": "solid", "border-top-width": "1px", "outline-color": white, "outline-style": "solid", "outline-width": "0px" })],
    ]);
    const targets = { color: white, "border-top-color": white, "outline-color": white };
    const m = matchTokenUsage(els, (el) => styles.get(el) ?? null, targets);
    expect(m.map((x) => [x.el.id, x.properties])).toEqual([
      ["b", ["color"]],
      ["p", ["border-top-color"]],
    ]);
  });

  it("no targets, no matches; values compare loosely", () => {
    expect(matchTokenUsage(tree(), () => styleOf({}), {})).toEqual([]);
    expect(normalizeValue(` "Geist",  sans-serif `)).toBe("geist, sans-serif");
    expect(meaningful("0px")).toBe(false);
    expect(meaningful("rgba(0, 0, 0, 0)")).toBe(false);
    expect(meaningful("8px")).toBe(true);
  });
});

describe("overlay inspa:token-usage (#356)", () => {
  let messages: OverlayToUiMessage[];
  let overlay: OverlayHandle;
  const send = (data: unknown) =>
    window.dispatchEvent(
      new MessageEvent("message", { data: { version: 1, ...(data as object) }, source: window.parent, origin: "http://localhost:4400" }),
    );
  const results = () => messages.filter((m): m is TokenUsageResultMessage => m.type === "inspa:token-usage-result");
  const flush = () => new Promise((r) => requestAnimationFrame(() => r(null)));
  const outlines = () =>
    [...document.querySelectorAll<HTMLElement>(`[${OVERLAY_ATTRIBUTE}="token-usage"]`)].filter((b) => b.style.display === "block");

  beforeEach(() => {
    sessionStorage.clear();
    document.head.innerHTML = `<style>:root { --color-accent: #2b59ff; }</style>`;
    document.body.innerHTML = `
      <main id="page" data-inspa-src="src/Page.tsx:10:5">
        <button id="a" data-inspa-src="src/Button.tsx:5:3" data-inspa-usage="src/Page.tsx:12:7" style="background-color: #2b59ff">New</button>
        <button id="b" data-inspa-src="src/Button.tsx:5:3" data-inspa-usage="src/Page.tsx:13:7" style="background-color: #2b59ff">Save</button>
        <p id="c" data-inspa-src="src/Page.tsx:14:7" style="background-color: #fff">Text</p>
      </main>`;
    messages = [];
    overlay = installOverlay({ post: (msg) => messages.push(msg), mode: "edit", settleMs: 5 });
  });
  afterEach(() => {
    overlay.destroy();
    document.head.innerHTML = "";
  });

  it("outlines the elements that resolve to the token and reports them", async () => {
    send({ type: "inspa:token-usage", name: "--color-accent", value: "#2b59ff", properties: ["background-color", "color", "bogus"] });
    const r = results().at(-1)!;
    expect(r.name).toBe("--color-accent");
    expect(r.count).toBe(2);
    expect(r.srcs).toEqual(["src/Button.tsx:5:3", "src/Button.tsx:5:3"]);
    expect(r.properties).toEqual(["background-color"]);
    await flush();
    expect(outlines()).toHaveLength(2);
    expect(overlay.selection).toEqual([]); // outlining is not selecting
    expect(document.querySelector(`[${OVERLAY_ATTRIBUTE}="token-probe"]`)).toBeNull(); // the probe is gone
  });

  it("select: true turns the matches into one multi-selection; name null clears the outlines", async () => {
    send({ type: "inspa:token-usage", name: "--color-accent", value: "#2b59ff", properties: ["background-color"], select: true });
    expect(overlay.selection.map((e) => e.id)).toEqual(["a", "b"]);
    const sel = messages.filter((m): m is SelectMessage => m.type === "inspa:select").at(-1)!;
    expect(sel.multi?.map((m) => m.usage)).toEqual(["src/Page.tsx:12:7", "src/Page.tsx:13:7"]);
    send({ type: "inspa:token-usage", name: null });
    await flush();
    expect(outlines()).toHaveLength(0);
  });

  it("falls back to the token's value when the page doesn't define it", () => {
    document.head.innerHTML = "";
    send({ type: "inspa:token-usage", name: "color.accent", value: "#2b59ff", properties: ["background-color"] });
    expect(results().at(-1)!.count).toBe(2);
  });
});
