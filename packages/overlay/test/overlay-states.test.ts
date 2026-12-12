// @vitest-environment happy-dom
// States preview (#265): forcing :hover / :focus-visible / :active / :disabled on
// the selection by rewriting the app's pseudo-class rules, without touching source.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installOverlay, previewCss, type OverlayHandle } from "../src/client.js";
import { ariaIndex, baseRule, canForce, forceSelector, forcedCss, offeredStates, roleOf, scopeProbe, sheetFile, splitSelectors, statePreviewSelector, type SheetLike } from "../src/states.js";
import { FORCE_ATTRIBUTE, supportsState, type ComputedStyleMessage, type OverlayToUiMessage } from "../src/protocol.js";

describe("forceSelector (#265)", () => {
  it("rewrites the state's pseudo-class to the force attribute", () => {
    expect(forceSelector(".btn--primary:hover", "hover")).toBe('.btn--primary[data-inspa-force~="hover"]');
    expect(forceSelector(".btn:active", "active")).toBe('.btn[data-inspa-force~="active"]');
    expect(forceSelector("button:disabled", "disabled")).toBe('button[data-inspa-force~="disabled"]');
  });

  it("keeps only the parts of a selector list that use the state", () => {
    expect(forceSelector(".a:hover, .b, .c:hover .d", "hover")).toBe(
      '.a[data-inspa-force~="hover"], .c[data-inspa-force~="hover"] .d',
    );
    expect(forceSelector(".a, .b", "hover")).toBeNull();
  });

  it("focus-visible forces :focus and :focus-visible but not :focus-within", () => {
    expect(forceSelector(".btn:focus-visible", "focus-visible")).toBe('.btn[data-inspa-force~="focus-visible"]');
    expect(forceSelector("input:focus", "focus-visible")).toBe('input[data-inspa-force~="focus-visible"]');
    expect(forceSelector("form:focus-within", "focus-visible")).toBeNull();
  });

  it("does not confuse look-alike pseudo-classes or other states", () => {
    expect(forceSelector(".a:hovering", "hover")).toBeNull();
    expect(forceSelector(".a:hover", "active")).toBeNull();
    expect(forceSelector(".a:not(:hover)", "hover")).toBe('.a:not([data-inspa-force~="hover"])');
  });

  it("disabled also turns :enabled off", () => {
    expect(forceSelector("button:enabled:disabled", "disabled")).toBe(
      'button:not([data-inspa-force~="disabled"])[data-inspa-force~="disabled"]',
    );
  });

  it("splits selector lists on top-level commas only", () => {
    expect(splitSelectors(':is(.a, .b):hover, [title="x,y"], .c')).toEqual([':is(.a, .b):hover', '[title="x,y"]', ".c"]);
  });

  it("previews a state's changes only in that state", () => {
    expect(statePreviewSelector("[p]", "hover")).toBe('[p]:hover, [p][data-inspa-force~="hover"]');
    const css = previewCss("p1", [
      { prop: "padding", value: "8px" },
      { prop: "background-color", value: "var(--x)", state: "hover" },
    ]);
    expect(css).toContain('[data-inspa-preview="p1"] { padding: 8px !important; }');
    expect(css).toContain(
      '[data-inspa-preview="p1"]:hover, [data-inspa-preview="p1"][data-inspa-force~="hover"] { background-color: var(--x) !important; }',
    );
  });

  it("offers disabled only where the element can be disabled", () => {
    expect(supportsState("BUTTON", "disabled")).toBe(true);
    expect(supportsState("div", "disabled")).toBe(false);
    expect(supportsState("div", "hover")).toBe(true);
  });

  it("names a dev stylesheet's file relative to the app root", () => {
    const owner = { getAttribute: (n: string) => (n === "data-vite-dev-id" ? "/w/app/src/components/Button.css?direct" : null) };
    expect(sheetFile({ ownerNode: owner }, "/w/app")).toBe("src/components/Button.css");
    expect(sheetFile({ ownerNode: owner }, "/elsewhere")).toBeUndefined();
    expect(sheetFile({ ownerNode: owner })).toBeUndefined();
  });

  it("copies rules inside @media, and reports which ones it copied", () => {
    const sheet = {
      cssRules: [
        { selectorText: ".a", style: { cssText: "color: red;" } },
        { selectorText: ".a:hover", style: { cssText: "color: blue;" } },
        { media: { mediaText: "(min-width: 600px)" }, cssRules: [{ selectorText: ".b:hover", style: { cssText: "color: green;" } }] },
      ],
    };
    const out = forcedCss([sheet], "hover");
    expect(out.css).toBe(
      '.a[data-inspa-force~="hover"] { color: blue; }\n@media (min-width: 600px) { .b[data-inspa-force~="hover"] { color: green; } }',
    );
    expect(out.rules.map((r) => r.original)).toEqual([".a:hover", ".b:hover"]);
  });
});

const fromParent = (data: unknown) => window.dispatchEvent(new MessageEvent("message", { data, source: window.parent }));

describe("overlay inspa:force-state (#265)", () => {
  let overlay: OverlayHandle;
  let messages: OverlayToUiMessage[];
  const $ = (id: string) => document.getElementById(id)! as HTMLElement;
  const computed = () => messages.filter((m): m is ComputedStyleMessage => m.type === "inspa:computed-style");
  const force = (state: string | null) => fromParent({ type: "inspa:force-state", version: 1, state });

  beforeEach(() => {
    (window as unknown as { __INSPA__?: unknown }).__INSPA__ = { version: 1, root: "/w/app" };
    document.head.innerHTML = `
      <style data-vite-dev-id="/w/app/src/components/Button.css">
        .btn { background-color: rgb(0, 0, 255); }
        .btn:hover { background-color: rgb(255, 0, 0); }
        .btn:focus-visible { outline: 2px solid rgb(0, 128, 0); }
        .btn:disabled { opacity: 0.5; }
      </style>`;
    document.body.innerHTML = `
      <button id="b" class="btn" data-inspa-src="src/components/Button.tsx:9:10" data-inspa-component="Button">Save</button>
      <div id="d" class="btn" data-inspa-src="src/App.tsx:3:5" data-inspa-component="App">Box</div>`;
    messages = [];
    overlay = installOverlay({ post: (m) => messages.push(m), mode: "edit", storage: null });
  });
  afterEach(() => {
    overlay.destroy();
    delete (window as unknown as { __INSPA__?: unknown }).__INSPA__;
  });

  it("forces hover on the selection, reports the state's styles and rule, and clears it again", () => {
    overlay.select($("b"));
    expect(getComputedStyle($("b")).backgroundColor).toBe("rgb(0, 0, 255)");
    messages = [];
    force("hover");
    expect($("b").getAttribute(FORCE_ATTRIBUTE)).toBe("hover");
    expect(getComputedStyle($("b")).backgroundColor).toBe("rgb(255, 0, 0)");
    const msg = computed().at(-1)!;
    expect(msg.state).toBe("hover");
    expect(msg.style["background-color"]).toBe("rgb(255, 0, 0)");
    expect(msg.rules).toEqual([{ selector: ".btn:hover", file: "src/components/Button.css" }]);
    // State-scoped edits (#453): the resting class rule a new state rule would go beside.
    expect(msg.base).toEqual({ selector: ".btn", file: "src/components/Button.css" });
    // Not on other elements with the same class.
    expect(getComputedStyle($("d")).backgroundColor).toBe("rgb(0, 0, 255)");

    messages = [];
    force(null);
    expect($("b").hasAttribute(FORCE_ATTRIBUTE)).toBe(false);
    expect(getComputedStyle($("b")).backgroundColor).toBe("rgb(0, 0, 255)");
    expect(computed().at(-1)!.state).toBeUndefined();
    expect(document.querySelector('[data-inspa-overlay="force"]')).toBeNull();
  });

  it("forces the element the UI names when the selection lives in the editor, and follows a rule hot reload adds (#1685)", async () => {
    // Editor 2 keeps the selection itself: the overlay has none, the message names the element by its stamp.
    const forceOn = (state: string | null, src?: string) => fromParent({ type: "inspa:force-state", version: 1, state, ...(src ? { src } : {}) });
    messages = [];
    forceOn("active", "src/App.tsx:3:5");
    expect($("d").getAttribute(FORCE_ATTRIBUTE)).toBe("active");
    expect($("b").hasAttribute(FORCE_ATTRIBUTE)).toBe(false);
    expect(computed().at(-1)).toMatchObject({ src: "src/App.tsx:3:5", state: "active" });
    // A :active rule written while Press is pinned arrives by hot reload (Vite replaces the <style>'s text).
    const sheet = document.querySelector("style[data-vite-dev-id]")!;
    sheet.textContent += "\n.btn:active { opacity: 0.25; }\n";
    await new Promise((r) => setTimeout(r, 120));
    expect($("d").getAttribute(FORCE_ATTRIBUTE)).toBe("active");
    expect(document.querySelector('[data-inspa-overlay="force"]')!.textContent).toContain('.btn[data-inspa-force~="active"] { opacity: 0.25; }');
    expect(getComputedStyle($("d")).opacity).toBe("0.25");
    expect(getComputedStyle($("b")).opacity).not.toBe("0.25");
    // Letting go clears it.
    forceOn(null);
    expect($("d").hasAttribute(FORCE_ATTRIBUTE)).toBe(false);
    expect(getComputedStyle($("d")).opacity).not.toBe("0.25");
  });

  it("forces nothing when nothing is selected and the UI names no element", () => {
    force("active");
    expect(document.querySelectorAll(`[${FORCE_ATTRIBUTE}]`)).toHaveLength(0);
    force(null);
  });

  it("moves the forced state with the selection and drops it on deselect", () => {
    overlay.select($("b"));
    force("hover");
    overlay.select($("d"));
    expect($("b").hasAttribute(FORCE_ATTRIBUTE)).toBe(false);
    expect($("d").getAttribute(FORCE_ATTRIBUTE)).toBe("hover");
    overlay.select(null);
    expect($("d").hasAttribute(FORCE_ATTRIBUTE)).toBe(false);
  });

  it("forces disabled only on elements that can be disabled", () => {
    overlay.select($("d"));
    force("disabled");
    expect($("d").hasAttribute(FORCE_ATTRIBUTE)).toBe(false);
    overlay.select($("b"));
    expect($("b").getAttribute(FORCE_ATTRIBUTE)).toBe("disabled");
    expect(getComputedStyle($("b")).opacity).toBe("0.5");
    expect($("b").hasAttribute("disabled")).toBe(false); // the app's DOM keeps its real state
  });

  it("ignores unknown states", () => {
    overlay.select($("b"));
    force("visited");
    expect($("b").hasAttribute(FORCE_ATTRIBUTE)).toBe(false);
  });

  it("previews a hover change only while hover is forced", () => {
    overlay.select($("b"));
    fromParent({
      type: "inspa:style-preview",
      version: 1,
      src: "src/components/Button.tsx:9:10",
      component: "Button",
      tag: "button",
      changes: [{ prop: "background-color", value: "rgb(0, 255, 0)", state: "hover" }],
    });
    expect(getComputedStyle($("b")).backgroundColor).toBe("rgb(0, 0, 255)");
    force("hover");
    expect(getComputedStyle($("b")).backgroundColor).toBe("rgb(0, 255, 0)");
  });
});

describe("ancestor-driven and ARIA/form states (#368)", () => {
  it("rewrites the ancestor part of a selector too", () => {
    expect(forceSelector(".card:hover .title", "hover")).toBe('.card[data-inspa-force~="hover"] .title');
    expect(forceSelector(".row:focus-visible > td", "focus-visible")).toBe('.row[data-inspa-force~="focus-visible"] > td');
  });

  it("rewrites :checked, :invalid and the aria-* true attributes", () => {
    expect(forceSelector("input:checked + label", "checked")).toBe('input[data-inspa-force~="checked"] + label');
    expect(forceSelector('.switch[aria-checked="true"]', "checked")).toBe('.switch[data-inspa-force~="checked"]');
    expect(forceSelector(".field:invalid, .field:user-invalid", "invalid")).toBe(
      '.field[data-inspa-force~="invalid"], .field[data-inspa-force~="invalid"]',
    );
    expect(forceSelector('[aria-invalid="true"]', "invalid")).toBe('[data-inspa-force~="invalid"]');
    expect(forceSelector('.acc[aria-expanded="true"] .chevron', "expanded")).toBe('.acc[data-inspa-force~="expanded"] .chevron');
    expect(forceSelector(".acc[aria-expanded=true]", "expanded")).toBe('.acc[data-inspa-force~="expanded"]');
    expect(forceSelector("[role=tab][aria-selected='true']", "selected")).toBe('[role=tab][data-inspa-force~="selected"]');
  });

  it("leaves the false/opposite attribute alone and does not mix states up", () => {
    expect(forceSelector('.acc[aria-expanded="false"]', "expanded")).toBeNull();
    expect(forceSelector(".acc[aria-expanded]", "expanded")).toBeNull();
    expect(forceSelector(".field:valid", "invalid")).toBeNull();
    expect(forceSelector(".field:valid:invalid", "invalid")).toBe('.field:not([data-inspa-force~="invalid"])[data-inspa-force~="invalid"]');
    expect(forceSelector("input:checked", "selected")).toBeNull();
    expect(forceSelector(".x:checkedish", "checked")).toBeNull();
  });

  it("previews ARIA state changes with the real attribute or the forced one", () => {
    expect(statePreviewSelector("[p]", "expanded")).toBe('[p][aria-expanded="true"], [p][data-inspa-force~="expanded"]');
    expect(statePreviewSelector("[p]", "checked")).toBe('[p]:checked, [p][data-inspa-force~="checked"]');
  });

  it("puts the forced attribute back as :scope to probe an element", () => {
    expect(scopeProbe('.card[data-inspa-force~="hover"] .title', "hover")).toBe(".card:scope .title");
  });

  it("knows which elements can take which ARIA/form state", () => {
    document.body.innerHTML = `
      <input id="cb" type="checkbox"><input id="txt"><input id="hid" type="hidden">
      <div id="sw" role="switch"></div><div id="plain"></div><button id="btn"></button>
      <a id="link" href="#"></a><a id="noref"></a><div id="tab" role="tab"></div>
      <div id="own" aria-expanded="false"></div><select id="sel"><option id="opt">A</option></select>`;
    const can = (id: string, st: Parameters<typeof canForce>[1]) => canForce(document.getElementById(id)!, st);
    expect(roleOf(document.getElementById("cb")!)).toBe("checkbox");
    expect(can("cb", "checked")).toBe(true);
    expect(can("sw", "checked")).toBe(true);
    expect(can("plain", "checked")).toBe(false);
    expect(can("btn", "checked")).toBe(false);
    expect(can("txt", "invalid")).toBe(true);
    expect(can("hid", "invalid")).toBe(false);
    expect(can("plain", "invalid")).toBe(false);
    expect(can("btn", "expanded")).toBe(true);
    expect(can("link", "expanded")).toBe(true);
    expect(can("noref", "expanded")).toBe(false);
    expect(can("plain", "expanded")).toBe(false);
    expect(can("own", "expanded")).toBe(true); // the app already sets aria-expanded
    expect(can("tab", "selected")).toBe(true);
    expect(can("opt", "selected")).toBe(true);
    expect(can("btn", "selected")).toBe(false);
    expect(can("plain", "hover")).toBe(true);
    expect(can("plain", "disabled")).toBe(false);
  });

  it("offers only the states an element can take and its styles use, as subject or ancestor", () => {
    document.body.innerHTML = `
      <button id="acc" class="acc"><span class="chevron"></span></button>
      <button id="other" class="other"></button>
      <div id="box" class="acc"></div>
      <input id="cb" type="checkbox" class="cb">`;
    const index = ariaIndex([
      {
        cssRules: [
          { selectorText: '.acc[aria-expanded="true"] .chevron', style: { cssText: "rotate: 90deg;" } },
          { selectorText: ".cb:checked", style: { cssText: "outline: 1px solid;" } },
          { selectorText: '.cb[aria-selected="true"]', style: { cssText: "color: red;" } },
        ],
      },
    ]);
    const offer = (id: string) => offeredStates(document.getElementById(id)!, index);
    expect(offer("acc")).toEqual(["expanded"]);
    expect(offer("other")).toEqual([]);
    expect(offer("box")).toEqual([]); // a <div> can't be expanded
    expect(offer("cb")).toEqual(["checked"]); // a checkbox can't be selected
  });
});

describe("overlay forced ancestor and ARIA states (#368)", () => {
  let overlay: OverlayHandle;
  let messages: OverlayToUiMessage[];
  const $ = (id: string) => document.getElementById(id)! as HTMLElement;
  const computed = () => messages.filter((m): m is ComputedStyleMessage => m.type === "inspa:computed-style");
  const force = (state: string | null) => fromParent({ type: "inspa:force-state", version: 1, state });

  beforeEach(() => {
    (window as unknown as { __INSPA__?: unknown }).__INSPA__ = { version: 1, root: "/w/app" };
    document.head.innerHTML = `
      <style data-vite-dev-id="/w/app/src/Card.css">
        .card { background-color: rgb(255, 255, 255); }
        .card:hover { background-color: rgb(240, 240, 240); }
        .title { color: rgb(0, 0, 0); }
        .card:hover .title { color: rgb(0, 0, 255); }
        .toggle .chevron { width: 1px; }
        .toggle[aria-expanded="true"] .chevron { width: 9px; }
        .toggle[aria-expanded="true"] { color: rgb(255, 0, 0); }
      </style>`;
    document.body.innerHTML = `
      <section id="card" class="card" data-inspa-src="src/Card.tsx:3:5" data-inspa-component="Card">
        <h2 id="title" class="title" data-inspa-src="src/Card.tsx:4:7" data-inspa-component="Card">T</h2>
      </section>
      <button id="toggle" class="toggle" aria-expanded="false" data-inspa-src="src/T.tsx:2:3" data-inspa-component="T">
        <span id="chev" class="chevron" data-inspa-src="src/T.tsx:3:5" data-inspa-component="T">›</span>
      </button>`;
    messages = [];
    overlay = installOverlay({ post: (m) => messages.push(m), mode: "edit", storage: null });
  });
  afterEach(() => {
    overlay.destroy();
    delete (window as unknown as { __INSPA__?: unknown }).__INSPA__;
  });

  it("forcing hover on the ancestor styles its descendants, reports those rules as inside, and clears", () => {
    overlay.select($("card"));
    expect(getComputedStyle($("title")).color).toBe("rgb(0, 0, 0)");
    messages = [];
    force("hover");
    expect(getComputedStyle($("title")).color).toBe("rgb(0, 0, 255)");
    expect(computed().at(-1)!.rules).toEqual([
      { selector: ".card:hover", file: "src/Card.css" },
      { selector: ".card:hover .title", file: "src/Card.css", inside: true },
    ]);
    force(null);
    expect(getComputedStyle($("title")).color).toBe("rgb(0, 0, 0)");
  });

  it("offers expanded for an aria-expanded button, forces it without touching aria-expanded, and restores", () => {
    overlay.select($("toggle"));
    expect(computed().at(-1)!.states).toEqual(["expanded"]);
    overlay.select($("chev"));
    expect(computed().at(-1)!.states).toEqual([]); // a <span> can't be expanded
    overlay.select($("toggle"));
    messages = [];
    force("expanded");
    expect($("toggle").getAttribute(FORCE_ATTRIBUTE)).toBe("expanded");
    expect($("toggle").getAttribute("aria-expanded")).toBe("false"); // the app's own state is untouched
    expect(getComputedStyle($("toggle")).color).toBe("rgb(255, 0, 0)");
    expect(getComputedStyle($("chev")).width).toBe("9px");
    const msg = computed().at(-1)!;
    expect(msg.state).toBe("expanded");
    expect(msg.rules?.map((r) => [r.selector, !!r.inside])).toEqual([
      ['.toggle[aria-expanded="true"] .chevron', true],
      ['.toggle[aria-expanded="true"]', false],
    ]);
    force(null);
    expect($("toggle").hasAttribute(FORCE_ATTRIBUTE)).toBe(false);
    expect(getComputedStyle($("chev")).width).toBe("1px");
  });

  it("does not force an ARIA state on an element that can't take it", () => {
    overlay.select($("chev"));
    force("expanded");
    expect($("chev").hasAttribute(FORCE_ATTRIBUTE)).toBe(false);
  });
});

describe("baseRule (#453)", () => {
  const sheet = (file: string | null, css: string) => {
    const style = document.createElement("style");
    if (file) style.setAttribute("data-vite-dev-id", `/w/app/${file}`);
    style.textContent = css;
    document.head.appendChild(style);
    return { cssRules: style.sheet!.cssRules as unknown as SheetLike["cssRules"], ownerNode: style };
  };
  afterEach(() => {
    document.head.innerHTML = "";
    document.body.innerHTML = "";
  });

  it("is the last one-class rule the element matches, in the app's own stylesheets", () => {
    document.body.innerHTML = `<button id="b" class="btn btn--secondary">Export</button>`;
    const sheets = [
      sheet("src/components/Button.css", ".btn { padding: 0; } .btn--secondary { color: red; } .btn--secondary:hover { color: blue; } .other { color: green; }"),
      sheet("node_modules/lib/x.css", ".btn { margin: 0; }"),
      sheet(null, ".btn--secondary { gap: 0; }"),
    ];
    expect(baseRule(document.getElementById("b")!, sheets, "/w/app")).toEqual({ selector: ".btn--secondary", file: "src/components/Button.css" });
  });

  it("is null for an element no class rule styles (inline styles only)", () => {
    document.body.innerHTML = `<button id="b" style="color: red" class="x">Go</button>`;
    const sheets = [sheet("src/app.css", "button { padding: 0; } .btn:hover { color: blue; }")];
    expect(baseRule(document.getElementById("b")!, sheets, "/w/app")).toBeNull();
  });
});
