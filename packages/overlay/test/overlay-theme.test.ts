// @vitest-environment happy-dom
// Theme preview (#289): detecting the app's theme mechanisms and forcing a theme in
// the canvas (attribute / class on <html>, prefers-color-scheme rules rewritten in
// place), without touching source.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installOverlay, type OverlayHandle } from "../src/client.js";
import { currentTheme, detectThemes, firstCompound, forceSchemeMedia, ThemeForcer, type ThemeElement } from "../src/theme.js";
import type { ComputedStyleMessage, OverlayToUiMessage, ThemesMessage } from "../src/protocol.js";

const rule = (selectorText: string, cssText = "color: red;") => ({ selectorText, style: { cssText } });
const media = (mediaText: string, cssRules: unknown[]) => ({ media: { mediaText }, cssRules });

/** A minimal `<html>` for ThemeForcer. */
function fakeEl(attrs: Record<string, string> = {}, classes: string[] = []): ThemeElement & { attrs: Record<string, string>; classes: Set<string> } {
  const a = { ...attrs };
  const c = new Set(classes);
  return {
    attrs: a,
    classes: c,
    getAttribute: (n) => (n in a ? a[n]! : null),
    setAttribute: (n, v) => void (a[n] = v),
    removeAttribute: (n) => void delete a[n],
    classList: { contains: (x) => c.has(x), add: (x) => void c.add(x), remove: (x) => void c.delete(x) },
  };
}

describe("theme detection (#289)", () => {
  it("finds prefers-color-scheme media rules", () => {
    const d = detectThemes([{ cssRules: [rule(":root", "--bg: #fff;"), media("(prefers-color-scheme: dark)", [rule(":root", "--bg: #000;")])] }]);
    expect(d.mechanisms).toEqual([{ kind: "media", values: ["dark"] }]);
    expect(d.themes).toEqual(["light", "dark"]);
    expect(d.properties).toEqual(["--bg"]);
  });

  it("finds theme attributes and classes on the root, with the values the stylesheets use", () => {
    const d = detectThemes([
      {
        cssRules: [
          rule(':root[data-theme="dark"]', "--bg: #000;"),
          rule("[data-theme='dim'] .card"),
          rule("html[data-color-mode=light]"),
          rule("body.dark"),
          rule(".dark .text-white, .btn"),
          rule(".card.dark-ish, .x [data-theme=sepia]"), // not a theme class; not on the root
        ],
      },
    ]);
    expect(d.mechanisms).toEqual([
      { kind: "attribute", name: "data-theme", target: "html", values: ["dark", "dim"] },
      { kind: "attribute", name: "data-color-mode", target: "html", values: ["light"] },
      { kind: "class", target: "body", values: ["dark"] },
      { kind: "class", target: "html", values: ["dark"] },
    ]);
    expect(d.themes).toEqual(["light", "dark", "dim"]);
  });

  it("includes an attribute the live document already sets", () => {
    const d = detectThemes([], { html: fakeEl({ "data-theme": "ocean" }) });
    expect(d.mechanisms).toEqual([{ kind: "attribute", name: "data-theme", target: "html", values: ["ocean"] }]);
    expect(d.themes).toEqual(["light", "ocean"]);
  });

  it("finds nothing in an app without themes", () => {
    const d = detectThemes([{ cssRules: [rule(".a"), media("(min-width: 600px)", [rule(".b")])] }]);
    expect(d.mechanisms).toEqual([]);
    expect(d.themes).toEqual([]);
  });

  it("takes the first compound selector only", () => {
    expect(firstCompound(':root[data-theme="a b"] .card')).toBe(':root[data-theme="a b"]');
    expect(firstCompound(":where(.dark, .dark *) > p")).toBe(":where(.dark, .dark *)");
  });
});

describe("the theme the app shows by itself", () => {
  const cls = { kind: "class", target: "html", values: ["dark"] } as const;
  const attr = { kind: "attribute", name: "data-theme", target: "html", values: ["dark", "dim"] } as const;
  const med = { kind: "media", values: ["dark"] } as const;
  it("is the class or attribute the app set, else light", () => {
    expect(currentTheme([{ ...cls, values: ["dark"] }], { html: fakeEl({}, ["dark"]) }, () => false)).toBe("dark");
    expect(currentTheme([{ ...cls, values: ["dark"] }], { html: fakeEl() }, () => true)).toBe("light");
    expect(currentTheme([{ ...attr, values: ["dark", "dim"] }], { html: fakeEl({ "data-theme": "dim" }) }, () => false)).toBe("dim");
  });
  it("follows the scheme the media rules see when no marker is set, and is null with no mechanism", () => {
    expect(currentTheme([{ ...med, values: ["dark"] }], { html: fakeEl() }, () => true)).toBe("dark");
    expect(
      currentTheme(
        [
          { ...cls, values: ["dark"] },
          { ...med, values: ["dark"] },
        ],
        { html: fakeEl() },
        () => true,
      ),
    ).toBe("dark");
    expect(currentTheme([], { html: fakeEl({}, ["dark"]) }, () => true)).toBeNull();
  });
});

describe("forcing a theme (#289)", () => {
  it("rewrites prefers-color-scheme to always/never match", () => {
    expect(forceSchemeMedia("(prefers-color-scheme: dark)", "dark")).toBe("(min-width: 0px)");
    expect(forceSchemeMedia("(prefers-color-scheme:dark)", "light")).toBe("(max-width: -1px)");
    expect(forceSchemeMedia("screen and (prefers-color-scheme: light), print", "light")).toBe("screen and (min-width: 0px), print");
  });

  it("forces the media rules and the attribute, and clear() puts everything back", () => {
    const dark = media("(prefers-color-scheme: dark)", [rule(":root", "--bg: #000;")]);
    const sheets = [{ cssRules: [rule(':root[data-theme="dark"]'), dark] }];
    const html = fakeEl({ "data-theme": "light" });
    const { mechanisms } = detectThemes(sheets, { html });
    const f = new ThemeForcer();

    f.apply("dark", mechanisms, { html }, sheets);
    expect(html.attrs["data-theme"]).toBe("dark");
    expect(dark.media.mediaText).toBe("(min-width: 0px)");

    f.apply("light", mechanisms, { html }, sheets);
    expect(html.attrs["data-theme"]).toBe("light");
    expect(dark.media.mediaText).toBe("(max-width: -1px)");

    f.clear();
    expect(html.attrs["data-theme"]).toBe("light");
    expect(dark.media.mediaText).toBe("(prefers-color-scheme: dark)");
  });

  it("forcing light removes a dark-only attribute or class; System restores it", () => {
    const sheets = [{ cssRules: [rule('[data-theme="dark"]'), rule("html.dark")] }];
    const html = fakeEl({ "data-theme": "dark" }, ["dark", "app"]);
    const { mechanisms } = detectThemes(sheets, { html });
    const f = new ThemeForcer();
    f.apply("light", mechanisms, { html }, sheets);
    expect(html.attrs["data-theme"]).toBeUndefined();
    expect([...html.classes]).toEqual(["app"]);
    f.apply(null, mechanisms, { html }, sheets);
    expect(html.attrs["data-theme"]).toBe("dark");
    expect(html.classes.has("dark")).toBe(true);
  });
});

const fromParent = (data: unknown) => window.dispatchEvent(new MessageEvent("message", { data, source: window.parent, origin: "http://localhost:4000" }));

describe("overlay inspa:themes / inspa:force-theme (#289)", () => {
  let overlay: OverlayHandle;
  let messages: OverlayToUiMessage[];
  const themesMsgs = () => messages.filter((m): m is ThemesMessage => m.type === "inspa:themes");
  const $ = (id: string) => document.getElementById(id)! as HTMLElement;

  beforeEach(() => {
    document.documentElement.removeAttribute("data-theme");
    document.head.innerHTML = `
      <style>
        :root { --color-surface: #ffffff; }
        :root[data-theme="dark"] { --color-surface: #17191e; }
        .card { background-color: var(--color-surface); }
      </style>`;
    document.body.innerHTML = `<section id="c" class="card" data-inspa-src="src/Card.tsx:4:10" data-inspa-component="Card">Hi</section>`;
    messages = [];
    overlay = installOverlay({ post: (m) => messages.push(m), mode: "edit", storage: null });
  });
  afterEach(() => {
    overlay.destroy();
    window.name = "";
    document.documentElement.removeAttribute("data-theme");
  });

  it("reports the theme mechanisms to the hello origin only", () => {
    expect(themesMsgs()).toEqual([]);
    fromParent({ type: "inspa:hello", version: 1 });
    const msg = themesMsgs().at(-1)!;
    expect(msg.themes).toEqual(["light", "dark"]);
    expect(msg.mechanisms).toEqual([{ kind: "attribute", name: "data-theme", target: "html", values: ["dark"] }]);
    expect(msg.forced).toBeNull();
  });

  it("forces dark on <html>, re-reports computed styles and the dark property values, and System clears it", () => {
    fromParent({ type: "inspa:hello", version: 1 });
    overlay.select($("c"));
    messages = [];
    fromParent({ type: "inspa:force-theme", version: 1, theme: "dark" });
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    const t = themesMsgs().at(-1)!;
    expect(t.forced).toBe("dark");
    expect(t.properties["--color-surface"]).toBe("#17191e");
    const cs = messages.filter((m): m is ComputedStyleMessage => m.type === "inspa:computed-style").at(-1)!;
    expect(cs.style["background-color"]).toMatch(/rgb\(23, 25, 30\)|#17191e/);

    fromParent({ type: "inspa:force-theme", version: 1, theme: null });
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
    expect(themesMsgs().at(-1)!.forced).toBeNull();
    // System reads nothing off the page: the UI only uses property values while a theme is forced.
    expect(themesMsgs().at(-1)!.properties).toEqual({});
  });

  it("System mode leaves a hot reload alone: no stylesheet rewrite, no attribute, no re-detect (#289 QA)", async () => {
    fromParent({ type: "inspa:hello", version: 1 });
    expect(themesMsgs().at(-1)!.themes).toEqual(["light", "dark"]);
    messages = [];
    // Vite swaps in a new <style> (HMR), one with a prefers-color-scheme rule.
    const style = document.createElement("style");
    style.textContent = "@media (prefers-color-scheme: dark) { .card { color: white; } }";
    document.head.appendChild(style);
    await new Promise((r) => setTimeout(r, 120)); // intentional: proves nothing is re-detected within 120ms
    expect(themesMsgs()).toEqual([]);
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
    const rules = (style.sheet as CSSStyleSheet).cssRules;
    expect((rules[0] as CSSMediaRule).media.mediaText).toMatch(/prefers-color-scheme/);
  });

  it("with a theme forced, a hot-reloaded stylesheet is forced too", async () => {
    fromParent({ type: "inspa:hello", version: 1 });
    fromParent({ type: "inspa:force-theme", version: 1, theme: "dark" });
    const style = document.createElement("style");
    style.textContent = "@media (prefers-color-scheme: dark) { .card { color: white; } }";
    document.head.appendChild(style);
    // Poll for the rewrite instead of sleeping a fixed time (#539).
    await vi.waitFor(() => expect(((style.sheet as CSSStyleSheet).cssRules[0] as CSSMediaRule).media.mediaText).not.toMatch(/prefers-color-scheme/), {
      timeout: 5000,
      interval: 10,
    });
    const rules = (style.sheet as CSSStyleSheet).cssRules;
    fromParent({ type: "inspa:force-theme", version: 1, theme: null });
    expect((rules[0] as CSSMediaRule).media.mediaText).toMatch(/prefers-color-scheme/);
  });

  it("reports the theme the app shows by itself, and again when the app switches it (a toggle it keeps itself)", async () => {
    fromParent({ type: "inspa:hello", version: 1 });
    expect(themesMsgs().at(-1)!.current).toBe("light");
    messages = [];
    document.documentElement.setAttribute("data-theme", "dark");
    await vi.waitFor(() => expect(themesMsgs().at(-1)?.current).toBe("dark"), { timeout: 2000, interval: 5 });
    expect(themesMsgs().at(-1)!.forced).toBeNull();
  });

  it("puts the forced theme back when the app writes its own, unless the person just used the app's switch", async () => {
    fromParent({ type: "inspa:hello", version: 1 });
    fromParent({ type: "inspa:force-theme", version: 1, theme: "dark" });
    const root = document.documentElement;
    expect(root.getAttribute("data-theme")).toBe("dark");
    root.setAttribute("data-theme", "light");
    await vi.waitFor(() => expect(root.getAttribute("data-theme")).toBe("dark"));

    Object.defineProperty(navigator, "userActivation", { configurable: true, value: { isActive: true } });
    const parent = vi.spyOn(window, "parent", "get").mockReturnValue({} as Window);
    root.setAttribute("data-theme", "light");
    await vi.waitFor(() => expect(themesMsgs().at(-1)).toMatchObject({ picked: true, current: "light", forced: null }));
    expect(root.getAttribute("data-theme")).toBe("light");
    parent.mockRestore();
    Reflect.deleteProperty(navigator, "userActivation");
  });

  it("comes up in the theme the window is named after, as a page that loads again does", () => {
    overlay.destroy();
    window.name = "inspa-theme:dark";
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
    overlay = installOverlay({ post: (m) => messages.push(m), mode: "edit", storage: null });
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("ignores malformed themes and puts the page back on destroy", () => {
    fromParent({ type: "inspa:force-theme", version: 1, theme: 'x"] {}' });
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
    fromParent({ type: "inspa:force-theme", version: 1, theme: "dark" });
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    overlay.destroy();
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
  });
});
