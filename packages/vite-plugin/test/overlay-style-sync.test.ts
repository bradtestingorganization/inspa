// @vitest-environment happy-dom
// #1363: after a hot update, an inline style React patched into a state a fresh render would not
// give is put right. React's props on a node are faked with the key React DOM uses.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clientModuleSource } from "../src/index.js";
import { HOT_UPDATE_EVENT, installStyleSync, reactStyle, syncElementStyle, syncInlineStyles } from "../src/overlay/style-sync.js";

const PROPS = "__reactProps$abc123";

function el(html: string, props?: Record<string, unknown>): HTMLElement {
  const host = document.createElement("div");
  host.innerHTML = html;
  const node = host.firstElementChild as HTMLElement;
  document.body.append(node);
  if (props) (node as unknown as Record<string, unknown>)[PROPS] = props;
  return node;
}

describe("inline styles after hot reload (#1363)", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("reads the style React rendered an element with", () => {
    expect(reactStyle(el("<p></p>"))).toBeUndefined();
    expect(reactStyle(el("<p></p>", { className: "x" }))).toBeNull();
    expect(reactStyle(el("<p></p>", { style: { marginTop: 12 } }))).toEqual({ marginTop: 12 });
  });

  it("sets a longhand again after React cleared its shorthand (drop a Tidy up)", () => {
    // style={{ marginTop: 12, margin: "0px" }} → style={{ marginTop: 12 }}: React cleared `margin`, and `margin-top` with it.
    const p = el('<p data-inspa-src="src/A.tsx:3:5" style=""></p>', { style: { marginTop: 12 } });
    expect(syncInlineStyles(document)).toEqual([p]);
    expect(p.style.marginTop).toBe("12px");
    // Nothing left to do the second time.
    expect(syncInlineStyles(document)).toEqual([]);
  });

  it("applies the style in React's order when a shorthand and a longhand both stay", () => {
    // Rendered fresh, { margin: 0, marginTop: 12 } ends with a 12px top margin; the patched node has 0.
    const p = el('<p data-inspa-src="src/A.tsx:3:5" style="margin: 0px;"></p>', { style: { margin: "0px", marginTop: 12 } });
    expect(syncElementStyle(document, p)).toBe(true);
    expect(p.style.marginTop).toBe("12px");
    expect(p.style.marginBottom).toBe("0px");
  });

  it("writes numbers like React: px, except unitless properties, zero and custom properties", () => {
    const p = el('<p data-inspa-src="src/A.tsx:3:5" style=""></p>', {
      style: { width: 40, opacity: 0.5, lineHeight: 2, zIndex: 3, top: 0, "--gap": 8, color: " red ", display: null, float: "left" },
    });
    expect(syncElementStyle(document, p)).toBe(true);
    expect(p.style.width).toBe("40px");
    expect(p.style.opacity).toBe("0.5");
    expect(p.style.lineHeight).toBe("2");
    expect(p.style.zIndex).toBe("3");
    expect(p.style.top).toBe("0px");
    expect(p.style.getPropertyValue("--gap")).toBe("8");
    expect(p.style.color).toBe("red");
    expect(p.style.display).toBe("");
    expect(p.style.cssFloat).toBe("left");
  });

  it("leaves a style that already matches, and properties React doesn't name", () => {
    const p = el('<p data-inspa-src="src/A.tsx:3:5" style="margin-top: 12px; transform: scale(2);"></p>', { style: { marginTop: 12 } });
    const before = p.getAttribute("style");
    expect(syncElementStyle(document, p)).toBe(false);
    expect(p.getAttribute("style")).toBe(before);
    // The app's own code moved it: React's property is put back, the other one stays.
    p.style.marginTop = "0px";
    expect(syncElementStyle(document, p)).toBe(true);
    expect(p.style.marginTop).toBe("12px");
    expect(p.style.transform).toBe("scale(2)");
  });

  it("removes the empty style attribute React leaves when its last property goes away", () => {
    const p = el('<p data-inspa-src="src/A.tsx:3:5" style=""></p>', { className: "x" });
    expect(syncInlineStyles(document)).toEqual([p]);
    expect(p.hasAttribute("style")).toBe(false);
    // A style the app's own code set on an element React gives none is kept.
    const q = el('<p data-inspa-src="src/A.tsx:4:5" style="height: 20px;"></p>', { className: "x" });
    expect(syncElementStyle(document, q)).toBe(false);
    expect(q.style.height).toBe("20px");
  });

  it("skips elements React doesn't own, elements without a source stamp, and the overlay's own", () => {
    const plain = el('<p data-inspa-src="src/A.tsx:3:5" style=""></p>');
    const unstamped = el('<p style=""></p>', { style: { marginTop: 12 } });
    const layer = el('<div data-inspa-overlay="layer"><p data-inspa-src="x" style=""></p></div>');
    (layer.firstElementChild as unknown as Record<string, unknown>)[PROPS] = { style: { marginTop: 12 } };
    expect(syncInlineStyles(document)).toEqual([]);
    expect(plain.getAttribute("style")).toBe("");
    expect(unstamped.style.marginTop).toBe("");
  });

  describe("after a hot update", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it("syncs once React Refresh has had time to commit, and again later", () => {
      const p = el('<p data-inspa-src="src/A.tsx:3:5" style=""></p>', { style: { marginTop: 12 } });
      const fixed: Element[][] = [];
      const stop = installStyleSync(window, (els) => fixed.push(els));
      window.dispatchEvent(new Event(HOT_UPDATE_EVENT));
      expect(p.style.marginTop).toBe(""); // not before React has re-rendered
      vi.advanceTimersByTime(50);
      expect(p.style.marginTop).toBe("12px");
      expect(fixed).toEqual([[p]]);
      // A late commit is caught by the second pass.
      p.setAttribute("style", "");
      vi.advanceTimersByTime(400);
      expect(p.style.marginTop).toBe("12px");
      stop();
      p.setAttribute("style", "");
      window.dispatchEvent(new Event(HOT_UPDATE_EVENT));
      vi.advanceTimersByTime(1000);
      expect(p.style.marginTop).toBe("");
    });
  });

  it("the injected client module fires the event after Vite's hot updates, with the overlay only", () => {
    const src = clientModuleSource({ root: "/app", overlay: true });
    expect(src).toContain(`import.meta.hot.on("vite:afterUpdate"`);
    expect(src).toContain(JSON.stringify(HOT_UPDATE_EVENT));
    expect(clientModuleSource({ root: "/app" })).not.toContain("import.meta.hot");
  });
});
