// @vitest-environment jsdom
// The fidelity dial (#447, master doc › Canvas screens › E15 › FR-18): @inspa/kit/fidelity's levels, ⇧F's cycle, the
// per-frame or whole-canvas level, the dial's keys, and applyFidelity drawing a document at Lo-fi, Mid and Real; and
// @inspa/kit/fidelity.css, the layer drawn inside the app: self-contained (no inspa token, no literal colour), never
// reaching the inspa overlay, and still. jsdom has no layout or backdrop-filter: the pixels are e2e/fidelity.spec.ts's.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyFidelity,
  DEFAULT_FIDELITY,
  FIDELITIES,
  FIDELITY_ARIA_SHORTCUT,
  FIDELITY_ATTRIBUTE,
  FIDELITY_LABELS,
  FIDELITY_SHORTCUT,
  fidelityForKey,
  fidelityOf,
  isFidelity,
  isFidelityShortcut,
  nextFidelity,
} from "../fidelity.js";
import { decl, kit, read, rules } from "./css";

const raw = readFileSync(join(kit, "fidelity.css"), "utf8");
const css = read("fidelity.css");
const top = rules(css);
const rule = (sel: string) => {
  const body = top.get(sel);
  if (body === undefined) throw new Error(`no rule ${sel}; have ${[...top.keys()].join(" | ")}`);
  return body;
};

const LOFI = '[data-inspa-fidelity="lo-fi"]';
const APP = ":not([data-inspa-overlay], [data-inspa-overlay] *)";
const GREYS = ':root:is([data-inspa-fidelity="lo-fi"], [data-inspa-fidelity="mid"])';
const TOP_LAYER = `${GREYS} body :is(:modal, :popover-open):not([data-inspa-overlay] *), ${GREYS} body :is(:modal, :popover-open):not([data-inspa-overlay] *)::backdrop`;

afterEach(() => {
  document.documentElement.removeAttribute(FIDELITY_ATTRIBUTE);
  document.head.innerHTML = "";
  document.body.innerHTML = "";
});

describe("@inspa/kit fidelity (#447, FR-18)", () => {
  it("is a public export of the kit, shipped with it: the layer and the module with its types", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as {
      exports: Record<string, unknown>;
      files: string[];
    };
    expect(pkg.exports["./fidelity.css"]).toBe("./fidelity.css");
    expect(pkg.exports["./fidelity"]).toEqual({ types: "./fidelity.d.ts", default: "./fidelity.js" });
    for (const f of ["fidelity.css", "fidelity.js", "fidelity.d.ts"]) expect(pkg.files).toContain(f);
  });

  it("three levels in the dial's order, Lo-fi, Mid and Real; Real when nobody picked one", () => {
    expect(FIDELITIES).toEqual(["lo-fi", "mid", "real"]);
    expect(FIDELITIES.map((f) => FIDELITY_LABELS[f])).toEqual(["Lo-fi", "Mid", "Real"]);
    expect(DEFAULT_FIDELITY).toBe("real");
    expect(FIDELITIES.every(isFidelity)).toBe(true);
    for (const v of ["", "Lo-fi", "hifi", null, undefined, 1]) expect(isFidelity(v)).toBe(false);
  });

  it("⇧F cycles Lo-fi → Mid → Real → Lo-fi; anything else counts as Real", () => {
    expect(nextFidelity("lo-fi")).toBe("mid");
    expect(nextFidelity("mid")).toBe("real");
    expect(nextFidelity("real")).toBe("lo-fi");
    expect(nextFidelity("sketch")).toBe("lo-fi");
    // Three presses come back to where they started.
    expect(nextFidelity(nextFidelity(nextFidelity("mid")))).toBe("mid");
  });

  it("per frame or for the whole canvas: a frame's own level wins, else the canvas's, else Real; unknowns are ignored", () => {
    // Spelled as @inspa/protocol's explore.ts spells it (PR #471): "lo-fi", not "lofi".
    expect(fidelityOf("lo-fi")).toBe("lo-fi");
    expect(isFidelity("lofi")).toBe(false);
    expect(fidelityOf("mid", "lo-fi")).toBe("mid");
    expect(fidelityOf(undefined, "lo-fi")).toBe("lo-fi");
    expect(fidelityOf(null, "real")).toBe("real");
    expect(fidelityOf(undefined, undefined)).toBe("real");
    expect(fidelityOf("wireframe", "mid")).toBe("mid");
    expect(fidelityOf("wireframe", "hifi")).toBe("real");
  });

  it("isFidelityShortcut: Shift+F alone, not a repeat, never while typing (E14 › SY-1)", () => {
    const base = { key: "F", shiftKey: true, metaKey: false, ctrlKey: false, altKey: false };
    expect(FIDELITY_SHORTCUT).toBe("⇧F");
    expect(FIDELITY_ARIA_SHORTCUT).toBe("Shift+F");
    expect(isFidelityShortcut({ ...base, target: document.body })).toBe(true);
    expect(isFidelityShortcut({ ...base, key: "f" })).toBe(true); // Caps Lock with Shift
    expect(isFidelityShortcut({ ...base, shiftKey: false, key: "f" })).toBe(false); // F is Focus screen
    expect(isFidelityShortcut({ ...base, metaKey: true })).toBe(false);
    expect(isFidelityShortcut({ ...base, ctrlKey: true })).toBe(false);
    expect(isFidelityShortcut({ ...base, altKey: true })).toBe(false);
    expect(isFidelityShortcut({ ...base, repeat: true })).toBe(false);
    expect(isFidelityShortcut({ ...base, isComposing: true })).toBe(false);
    expect(isFidelityShortcut({ ...base, key: "G" })).toBe(false);
    document.body.innerHTML =
      '<input id="t"><input id="cb" type="checkbox"><textarea id="ta"></textarea><select id="s"></select><div contenteditable="true"><b id="ce">x</b></div><button id="b">ok</button>';
    const at = (id: string) => ({ ...base, target: document.getElementById(id) });
    expect(isFidelityShortcut(at("t"))).toBe(false);
    expect(isFidelityShortcut(at("ta"))).toBe(false);
    expect(isFidelityShortcut(at("s"))).toBe(false);
    expect(isFidelityShortcut(at("ce"))).toBe(false);
    expect(isFidelityShortcut(at("cb"))).toBe(true);
    expect(isFidelityShortcut(at("b"))).toBe(true);
  });

  it("the dial's keys, as a radio group: arrows move and wrap, Home is Lo-fi, End is Real, other keys do nothing", () => {
    expect(fidelityForKey("ArrowRight", "lo-fi")).toBe("mid");
    expect(fidelityForKey("ArrowDown", "mid")).toBe("real");
    expect(fidelityForKey("ArrowRight", "real")).toBe("lo-fi");
    expect(fidelityForKey("ArrowLeft", "lo-fi")).toBe("real");
    expect(fidelityForKey("ArrowUp", "mid")).toBe("lo-fi");
    expect(fidelityForKey("Home", "real")).toBe("lo-fi");
    expect(fidelityForKey("End", "lo-fi")).toBe("real");
    expect(fidelityForKey("Enter", "mid")).toBeNull();
    expect(fidelityForKey("ArrowLeft", "nonsense")).toBe("mid"); // unknown counts as Real
  });

  it("applyFidelity draws Lo-fi and Mid with one <style> and the root attribute; Real puts the document back as it was", () => {
    document.head.innerHTML = '<style id="app">h1 { color: red }</style>';
    document.body.innerHTML = '<main><h1 class="title">Invoices</h1></main>';
    const before = document.documentElement.outerHTML;
    expect(applyFidelity(document, "lo-fi", raw)).toBe("lo-fi");
    expect(document.documentElement.getAttribute(FIDELITY_ATTRIBUTE)).toBe("lo-fi");
    const layers = document.querySelectorAll("style[data-inspa-fidelity-layer]");
    expect(layers).toHaveLength(1);
    expect(layers[0]!.textContent).toBe(raw);
    // After the app's own styles, so its !important rules win ties on order.
    expect(document.head.lastElementChild).toBe(layers[0]);
    // The app's own markup is untouched.
    expect(document.body.innerHTML).toBe('<main><h1 class="title">Invoices</h1></main>');

    expect(applyFidelity(document, "mid", raw)).toBe("mid");
    expect(document.documentElement.getAttribute(FIDELITY_ATTRIBUTE)).toBe("mid");
    expect(document.querySelectorAll("style[data-inspa-fidelity-layer]")).toHaveLength(1);

    expect(applyFidelity(document, "real", raw)).toBe("real");
    expect(document.documentElement.hasAttribute(FIDELITY_ATTRIBUTE)).toBe(false);
    expect(document.querySelector("style[data-inspa-fidelity-layer]")).toBeNull();
    expect(document.documentElement.outerHTML).toBe(before);
  });

  it("applyFidelity is idempotent and treats an unknown level as Real", () => {
    applyFidelity(document, "mid", raw);
    const style = document.querySelector("style[data-inspa-fidelity-layer]");
    let mutations = 0;
    const mo = new MutationObserver((r) => void (mutations += r.length));
    mo.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    applyFidelity(document, "mid", raw);
    mo.takeRecords().forEach(() => mutations++);
    mo.disconnect();
    expect(mutations).toBe(0);
    expect(document.querySelector("style[data-inspa-fidelity-layer]")).toBe(style);
    expect(applyFidelity(document, "blueprint", raw)).toBe("real");
    expect(document.documentElement.hasAttribute(FIDELITY_ATTRIBUTE)).toBe(false);
  });
});

describe("@inspa/kit fidelity.css, the layer drawn inside the app (#447)", () => {
  it("is self-contained: no inspa token and no literal colour (it runs in any app, light or dark)", () => {
    expect(css).not.toMatch(/var\(/);
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/i);
    // Its only colour is the element's own, mixed down.
    expect(css).toMatch(/color-mix\(in srgb, currentColor \d+%, transparent\)/);
  });

  it("matches nothing at Real: every rule is under the root's data-inspa-fidelity", () => {
    expect(top.size).toBeGreaterThan(0);
    for (const sel of top.keys()) {
      for (const part of sel.split(/,(?![^(]*\))/)) {
        expect(part.trim(), sel).toMatch(/^:root(?::is\(\[data-inspa-fidelity="lo-fi"\], \[data-inspa-fidelity="mid"\]\)|\[data-inspa-fidelity="lo-fi"\])/);
      }
    }
    expect(css).not.toMatch(/data-inspa-fidelity="real"/);
  });

  it("greys at Lo-fi and Mid: one still, fixed veil under the overlay (z 2147483646 < 2147483647) that takes no clicks", () => {
    const veil = rule(':root:is([data-inspa-fidelity="lo-fi"], [data-inspa-fidelity="mid"])::after');
    expect(decl(veil, "content")).toBe('""');
    expect(decl(veil, "position")).toBe("fixed");
    expect(decl(veil, "inset")).toBe("0");
    expect(decl(veil, "z-index")).toBe("2147483646");
    expect(decl(veil, "pointer-events")).toBe("none");
    expect(decl(veil, "backdrop-filter")).toBe("grayscale(1)");
    // WebKit (the macOS desktop app) still wants the prefix.
    expect(decl(veil, "-webkit-backdrop-filter")).toBe("grayscale(1)");
    // No filter on <html> or <body>: it would grey the overlay too, and make the app's position: fixed scroll away.
    for (const [sel, body] of top) {
      if (/(?:^|\s)body$|^:root\[[^\]]+\]$/.test(sel)) expect(decl(body, "filter"), sel).toBeUndefined();
    }
  });

  it("Mid keeps real type and layout: its only rules are greys (the veil, and the top layer's own filter)", () => {
    const mid = [...top.keys()].filter((s) => s.includes('"mid"'));
    expect(mid).toEqual([':root:is([data-inspa-fidelity="lo-fi"], [data-inspa-fidelity="mid"])::after', TOP_LAYER]);
    for (const sel of mid) expect(rule(sel), sel).not.toMatch(/font|shadow|object-position|background\s*:/);
  });

  it("greys the top layer at Lo-fi and Mid (#569): a modal dialog, an open popover and their ::backdrop, never the overlay", () => {
    const body = rule(TOP_LAYER);
    expect(decl(body, "filter")).toBe("grayscale(1) !important");
    expect(decl(body, "-webkit-filter")).toBe("grayscale(1) !important");
    // Only a filter: the dialog keeps its size, place and layout.
    expect(body.replace(/\s+/g, " ").trim()).toBe("-webkit-filter: grayscale(1) !important; filter: grayscale(1) !important;");
    const parts = TOP_LAYER.split(/,(?![^(]*\))/).map((s) => s.trim());
    expect(parts).toHaveLength(2);
    expect(parts[1]).toBe(`${parts[0]}::backdrop`);
    expect(parts[0]).toContain(":is(:modal, :popover-open)");
    expect(raw).not.toMatch(/Known limit/);
  });

  it("Lo-fi: system type on the app's elements (not their ::before and ::after, where icon fonts draw)", () => {
    const type = rule(`:root${LOFI} body, :root${LOFI} body ${APP}`);
    expect(decl(type, "font-family")).toBe('system-ui, -apple-system, "Segoe UI", Roboto, sans-serif !important');
    expect(decl(type, "letter-spacing")).toBe("normal !important");
  });

  it("Lo-fi: no shadows on the app's elements and their pseudo-elements", () => {
    const flat = rule(`:root${LOFI} body, :root${LOFI} body ${APP}, :root${LOFI} body ${APP}::before, :root${LOFI} body ${APP}::after`);
    expect(decl(flat, "box-shadow")).toBe("none !important");
    expect(decl(flat, "text-shadow")).toBe("none !important");
  });

  it("Lo-fi: boxes for images, same size and place; canvases and embeds flatten to grey", () => {
    const img = rule(`:root${LOFI} body :is(img, video):not([data-inspa-overlay] *)`);
    expect(decl(img, "object-position")).toBe("-100000px -100000px !important");
    expect(decl(img, "background")).toMatch(/linear-gradient\(\s*to top right/);
    expect(decl(img, "background")).toMatch(/linear-gradient\(\s*to bottom right/);
    expect(decl(img, "background")).toMatch(/color-mix\(in srgb, currentColor 8%, transparent\) !important$/);
    // An inset ring, not a border: the box keeps its size.
    expect(decl(img, "box-shadow")).toBe("inset 0 0 0 1px color-mix(in srgb, currentColor 30%, transparent) !important");
    expect(img).not.toMatch(/\b(?:border|width|height|display|padding|margin)\s*:/);
    const flat = rule(`:root${LOFI} body :is(canvas, iframe, embed, object):not([data-inspa-overlay] *)`);
    expect(decl(flat, "filter")).toBe("contrast(0) brightness(1.75) !important");
  });

  it("never reaches the inspa overlay: every Lo-fi rule is inside body and excludes [data-inspa-overlay] and its subtree", () => {
    for (const sel of top.keys()) {
      if (sel.includes("::after") && sel.startsWith(":root:is(")) continue; // the veil
      for (const part of sel.split(/,(?![^(]*\))/).map((s) => s.trim())) {
        if (part === `:root${LOFI} body`) continue; // body itself: the overlay is appended to <html>, outside it
        expect(part, sel).toMatch(/ body /);
        expect(part, sel).toMatch(/:not\(\[data-inspa-overlay\](?:, \[data-inspa-overlay\] \*)?\)|:not\(\[data-inspa-overlay\] \*\)/);
      }
    }
  });

  it("keeps what the app draws for layout and meaning: no layout, gradient, filter or display reset", () => {
    for (const [sel, body] of top) {
      // The veil is inspa's own box (fixed, out of flow); every other rule styles the app's elements.
      if (!sel.endsWith("::after")) expect(body, sel).not.toMatch(/(?:^|[;\s])(?:display|position|width|height|margin|padding|border|transform)\s*:/);
      expect(body, sel).not.toMatch(/background-image\s*:\s*none/);
      expect(body, sel).not.toMatch(/(?:^|[;\s])filter\s*:\s*none/);
    }
  });

  it("nothing moves: no transition or animation (a level switch is instant, so reduced motion has nothing to drop)", () => {
    expect(css).not.toMatch(/\b(?:transition|animation)\s*:/);
    expect(css).not.toMatch(/@keyframes/);
  });

  it("in jsdom: the attribute switches which rules match, and an overlay node under <html> is never matched", () => {
    document.body.innerHTML = '<main><h1>Invoices</h1><img alt="logo" src="data:,"></main>';
    const overlay = document.createElement("div");
    overlay.setAttribute("data-inspa-overlay", "");
    overlay.innerHTML = '<div data-inspa-overlay="select"><span>Card</span></div>';
    document.documentElement.appendChild(overlay);
    const h1 = document.querySelector("h1")!;
    const img = document.querySelector("img")!;
    const chip = overlay.querySelector("span")!;
    const lofiType = `:root${LOFI} body ${APP}`;
    const lofiImg = `:root${LOFI} body :is(img, video):not([data-inspa-overlay] *)`;
    applyFidelity(document, "lo-fi", raw);
    expect(h1.matches(lofiType)).toBe(true);
    expect(img.matches(lofiImg)).toBe(true);
    for (const el of [overlay, overlay.firstElementChild!, chip]) {
      expect(el.matches(lofiType)).toBe(false);
      expect(el.matches(lofiImg)).toBe(false);
    }
    applyFidelity(document, "mid", raw);
    expect(h1.matches(lofiType)).toBe(false);
    applyFidelity(document, "real", raw);
    expect(h1.matches(lofiType)).toBe(false);
    overlay.remove();
  });
});
