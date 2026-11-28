// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { accessibleName, backgroundLayers, readA11yFacts, roleOf, tabOrder } from "../src/overlay/a11y.js";
import { OVERLAY_ATTRIBUTE, installOverlay, type OverlayHandle } from "../src/overlay/client.js";
import { PROTOCOL_VERSION, type OverlayToUiMessage } from "../src/overlay/protocol.js";

const $ = (id: string) => document.getElementById(id)!;

describe("accessibility facts (#281)", () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <div id="page" style="background-color: rgb(255, 255, 255)">
        <div id="card" style="background-color: rgba(0, 0, 0, 0.5)">
          <button id="pay" style="color: rgb(255, 255, 255); font-size: 14px; font-weight: 600">Pay <img alt="now" /></button>
          <button id="icon"><svg></svg></button>
          <button id="labelled" aria-label="Close dialog">×</button>
        </div>
        <label for="email">Email</label><input id="email" type="email" />
        <input id="bare" type="text" />
        <label>Search <input id="wrapped" type="search" /></label>
        <img id="logo" src="x.png" />
        <img id="deco" src="x.png" alt="" />
        <a id="link" href="/x">Invoices</a>
        <a id="anchor">no href</a>
        <h2 id="title">Billing</h2>
        <div id="tab3" tabindex="3">third</div>
        <div id="tab1" tabindex="1">first</div>
        <button id="off" disabled>Off</button>
        <div id="hidden" style="display: none"><button id="inner">Hidden</button></div>
        <span id="minus" tabindex="-1">skip</span>
      </div>`;
  });

  it("collects backgrounds innermost first, up to the first opaque one", () => {
    expect(backgroundLayers($("pay"), window).layers).toEqual(["rgba(0, 0, 0, 0.5)", "rgb(255, 255, 255)"]);
  });

  it("knows roles from tags and attributes", () => {
    expect(roleOf($("pay"))).toBe("button");
    expect(roleOf($("email"))).toBe("textbox");
    expect(roleOf($("wrapped"))).toBe("searchbox");
    expect(roleOf($("link"))).toBe("link");
    expect(roleOf($("anchor"))).toBe("generic");
    expect(roleOf($("title"))).toBe("heading");
    expect(roleOf($("deco"))).toBe("presentation");
    $("tab1").setAttribute("role", "tab extra");
    expect(roleOf($("tab1"))).toBe("tab");
  });

  it("computes the accessible name and its source", () => {
    expect(accessibleName($("pay"), window)).toEqual({ name: "Pay now", from: "contents" });
    expect(accessibleName($("labelled"), window)).toEqual({ name: "Close dialog", from: "aria-label" });
    expect(accessibleName($("email"), window)).toEqual({ name: "Email", from: "label" });
    expect(accessibleName($("wrapped"), window)).toEqual({ name: "Search", from: "label" });
    expect(accessibleName($("icon"), window)).toEqual({ name: "", from: "none" });
  });

  it("flags controls and images without a name, not decorative images", () => {
    expect(readA11yFacts($("icon"), window).missingLabel).toBe(true);
    expect(readA11yFacts($("bare"), window).missingLabel).toBe(true);
    expect(readA11yFacts($("logo"), window).missingLabel).toBe(true);
    expect(readA11yFacts($("deco"), window).missingLabel).toBe(false);
    expect(readA11yFacts($("pay"), window).missingLabel).toBe(false);
    expect(readA11yFacts($("title"), window).missingLabel).toBe(false);
  });

  it("reports colours, size and focusability", () => {
    const f = readA11yFacts($("pay"), window);
    expect(f).toMatchObject({ color: "rgb(255, 255, 255)", fontSize: "14px", fontWeight: "600", role: "button", focusable: true, tabIndex: 0 });
    expect(readA11yFacts($("title"), window).focusable).toBe(false);
    expect(readA11yFacts($("off"), window).focusable).toBe(false);
    expect(readA11yFacts($("minus"), window).focusable).toBe(false);
  });

  it("orders focusable elements like Tab: positive tabindex first, then document order", () => {
    const ids = tabOrder(document, window).map((el) => el.id);
    expect(ids.slice(0, 2)).toEqual(["tab1", "tab3"]);
    expect(ids.slice(2)).toEqual(["pay", "icon", "labelled", "email", "bare", "wrapped", "link"]);
  });
});

describe("overlay a11y messages (#281)", () => {
  let overlay: OverlayHandle;
  let messages: OverlayToUiMessage[];
  const fromParent = (data: unknown) => window.dispatchEvent(new MessageEvent("message", { data, source: window.parent }));

  beforeEach(() => {
    document.body.innerHTML = `
      <div style="background-color: rgb(43, 89, 255)">
        <button id="pay" data-inspa-src="src/ui/Button.tsx:2:40" data-inspa-component="Button" style="color: rgb(255, 255, 255)">Pay</button>
        <a id="more" href="/more" data-inspa-src="src/ui/Link.tsx:1:1" data-inspa-component="Link">More</a>
      </div>`;
    messages = [];
    overlay = installOverlay({ post: (m) => messages.push(m), storage: null });
  });
  afterEach(() => overlay.destroy());

  it("posts inspa:a11y for the primary just before its computed style and the select", () => {
    overlay.setMode(true);
    $("pay").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    const types = messages.map((m) => m.type);
    expect(types.slice(-3)).toEqual(["inspa:a11y", "inspa:computed-style", "inspa:select"]);
    const msg = messages.find((m) => m.type === "inspa:a11y")!;
    expect(msg).toMatchObject({
      version: PROTOCOL_VERSION,
      src: "src/ui/Button.tsx:2:40",
      facts: { color: "rgb(255, 255, 255)", backgrounds: ["rgb(43, 89, 255)"], name: "Pay", role: "button", focusable: true },
    });
  });

  it("answers inspa:get-a11y for the selection, and nothing without one", () => {
    fromParent({ type: "inspa:get-a11y", version: 1 });
    expect(messages.filter((m) => m.type === "inspa:a11y")).toHaveLength(0);
    overlay.select($("pay"));
    const n = messages.filter((m) => m.type === "inspa:a11y").length;
    $("pay").style.color = "rgb(31, 71, 224)";
    fromParent({ type: "inspa:get-a11y", version: 1 });
    const all = messages.filter((m) => m.type === "inspa:a11y");
    expect(all).toHaveLength(n + 1);
    expect(all.at(-1)).toMatchObject({ facts: { color: "rgb(31, 71, 224)" } });
  });

  it("numbers focusable elements on inspa:focus-order and removes the numbers when off", async () => {
    const badges = () => [...document.querySelectorAll<HTMLElement>(`[${OVERLAY_ATTRIBUTE}="focus-order"]`)].filter((b) => b.style.display !== "none");
    fromParent({ type: "inspa:focus-order", version: 1, on: true });
    expect(badges().map((b) => b.textContent)).toEqual(["1", "2"]);
    fromParent({ type: "inspa:focus-order", version: 1, on: false });
    expect(badges()).toHaveLength(0);
  });
});
