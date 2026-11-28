// @vitest-environment happy-dom
// #442: an element is selected by clicking it, so its first computed style is read in
// its :hover state. When the pointer moves off it, the overlay re-posts the style.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installOverlay, type OverlayHandle } from "../src/overlay/client.js";
import type { ComputedStyleMessage, OverlayToUiMessage } from "../src/overlay/protocol.js";

const PAGE = `
  <main id="page" data-inspa-src="src/Page.tsx:10:5" data-inspa-component="Page">
    <button id="a" data-inspa-src="src/Page.tsx:12:7" data-inspa-component="Page">Export</button>
    <p id="b" data-inspa-src="src/Page.tsx:13:7" data-inspa-component="Page">Other</p>
  </main>`;

describe("overlay re-reads the selection's style when the pointer leaves it (#442)", () => {
  let messages: OverlayToUiMessage[];
  let overlay: OverlayHandle;
  const $ = (id: string) => document.getElementById(id)!;
  const computed = () => messages.filter((m): m is ComputedStyleMessage => m.type === "inspa:computed-style");

  beforeEach(() => {
    document.body.innerHTML = PAGE;
    messages = [];
    overlay = installOverlay({ post: (msg) => messages.push(msg), mode: "edit", settleMs: 5 });
  });
  afterEach(() => overlay.destroy());

  it("posts the resting style once the pointer is off the element, and nothing when it didn't change", async () => {
    // "Hovered" while it is clicked.
    $("a").style.backgroundColor = "rgb(244, 245, 247)";
    $("a").dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    $("a").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(computed().at(-1)?.style["background-color"]).toBe("rgb(244, 245, 247)");
    const before = computed().length;

    // Pointer moves to another element; the :hover rule no longer applies.
    $("a").style.backgroundColor = "rgb(255, 255, 255)";
    $("b").dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    await vi.waitFor(() => expect(computed().length).toBe(before + 1), { timeout: 2000, interval: 10 });
    const msg = computed().at(-1)!;
    expect(msg.src).toBe("src/Page.tsx:12:7");
    expect(msg.style["background-color"]).toBe("rgb(255, 255, 255)");

    // More pointer movement with no style change posts nothing.
    $("page").dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    $("b").dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 50));
    expect(computed().length).toBe(before + 1);
  });

  it("re-reads when the pointer leaves the page", async () => {
    $("a").style.color = "rgb(1, 2, 3)";
    $("a").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    const before = computed().length;
    $("a").style.color = "rgb(4, 5, 6)";
    $("a").dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: null }));
    await vi.waitFor(() => expect(computed().at(-1)?.style.color).toBe("rgb(4, 5, 6)"), { timeout: 2000, interval: 10 });
    expect(computed().length).toBe(before + 1);
  });

  it("re-posts after hot reload restyles the selected node in place, with no pointer event (#768)", async () => {
    $("a").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    const before = computed().length;
    // Fast Refresh patches only the style attribute of the same DOM node.
    $("a").setAttribute("style", "width: 120px; color: rgb(1, 2, 3)");
    await vi.waitFor(() => expect(computed().length).toBe(before + 1), { timeout: 2000, interval: 10 });
    expect(computed().at(-1)?.src).toBe("src/Page.tsx:12:7");
    expect(computed().at(-1)?.style.width).toBe("120px");
    // A class change too.
    $("a").className = "x";
    $("a").style.color = "rgb(7, 8, 9)";
    await vi.waitFor(() => expect(computed().at(-1)?.style.color).toBe("rgb(7, 8, 9)"), { timeout: 2000, interval: 10 });
  });

  it("stops watching an element once it is no longer selected (#768)", async () => {
    $("a").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    $("b").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 30));
    const before = computed().length;
    $("a").style.color = "rgb(9, 9, 9)";
    await new Promise((r) => setTimeout(r, 50));
    expect(computed().length).toBe(before);
  });
});
