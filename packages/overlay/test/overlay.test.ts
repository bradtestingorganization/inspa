// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ACCENT,
  MOTION_CSS,
  OVERLAY_ATTRIBUTE,
  describeElement,
  findStamped,
  installOverlay,
  labelPosition,
  labelText,
  parseSrc,
  cssPath,
  pinAnchor,
  PIN_TEXT_MAX,
  readComponentProps,
  refindSelection,
  selectionKey,
  serializeProps,
  SELECTION_STORAGE_KEY,
  PREVIEW_ATTRIBUTE,
  previewCss,
  readComputedStyle,
  readGridContext,
  readAuthoredSizes,
  readSizingContext,
  type OverlayHandle,
  findForInspect,
  INSPECT_WAIT_MS,
  readStyles,
} from "../src/client.js";
import { sheetKind } from "../src/sheets.js";
import { PROTOCOL_VERSION, STYLE_PROPERTIES, isInspaMessage, modeOf, type OverlayToUiMessage, type PinMessage } from "../src/protocol.js";

function fixture() {
  document.body.innerHTML = `
    <div id="app">
      <table id="table" data-inspa-src="src/billing/InvoiceTable.tsx:42:5" data-inspa-component="InvoiceTable">
        <tbody><tr><td id="cell"><span id="plain">Acme   Corp</span></td></tr></tbody>
      </table>
      <button id="pay" data-inspa-src="src/ui/Button.tsx:2:40" data-inspa-component="Button"
        data-inspa-usage="src/billing/InvoiceTable.tsx:57:9">Pay</button>
      <p id="unstamped">no source</p>
    </div>`;
  return (id: string) => document.getElementById(id)!;
}

function mouse(target: Element, type: string, init: MouseEventInit = {}) {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(e);
  return e;
}

describe("pure helpers", () => {
  it("parses file:line:col, including paths with colons", () => {
    expect(parseSrc("src/billing/InvoiceTable.tsx:42:5")).toEqual({ file: "src/billing/InvoiceTable.tsx", line: 42, column: 5 });
    expect(parseSrc("C:/app/src/A.tsx:1:2")).toEqual({ file: "C:/app/src/A.tsx", line: 1, column: 2 });
    expect(parseSrc("garbage")).toBeNull();
  });

  it("builds the label `<Component> path:line`", () => {
    expect(labelText("src/billing/InvoiceTable.tsx:42:5", "InvoiceTable")).toBe("<InvoiceTable> src/billing/InvoiceTable.tsx:42");
    expect(labelText("src/main.tsx:3:1", "")).toBe("src/main.tsx:3");
  });

  it("never reads the keys of a promise prop, which Next's `params` and `searchParams` report as an error", () => {
    const params = new Proxy(Promise.resolve({ id: "1" }), {
      ownKeys: () => {
        throw new Error("params are being enumerated");
      },
    });
    expect(serializeProps({ params, id: 1 })).toEqual({ params: "[object]", id: 1 });
  });

  it("serializes props to JSON-safe values", () => {
    const props = serializeProps({
      children: "x",
      onClick: () => {},
      status: "paid",
      amount: 12,
      el: { $$typeof: Symbol.for("react.element") },
      rows: [{ id: 1, deep: { deeper: { deepest: 1 } } }],
      missing: undefined,
      "data-inspa-src": "a:1:1",
    });
    expect(props).toEqual({
      onClick: "[function]",
      status: "paid",
      amount: 12,
      el: "[element]",
      rows: [{ id: 1, deep: "[object]" }],
      missing: null,
    });
    expect(() => JSON.stringify(props)).not.toThrow();
  });
});

describe("labelPosition (#120)", () => {
  const vp = { width: 800, height: 600 };
  const size = { width: 200, height: 18 };
  it("sits just above the element's top-left corner when there's room", () => {
    expect(labelPosition({ left: 100, top: 100 }, size, vp)).toEqual({ left: 100, top: 81 });
  });
  it("goes inside the top edge when there's no room above", () => {
    expect(labelPosition({ left: 100, top: 5 }, size, vp)).toEqual({ left: 100, top: 7 });
    expect(labelPosition({ left: 100, top: -50 }, size, vp)).toEqual({ left: 100, top: 2 });
  });
  it("clamps inside the right edge for an element at the right edge", () => {
    expect(labelPosition({ left: 750, top: 100 }, size, vp)).toEqual({ left: 600, top: 81 });
  });
  it("clamps inside the left and bottom edges", () => {
    expect(labelPosition({ left: -40, top: 100 }, size, vp).left).toBe(0);
    expect(labelPosition({ left: 10, top: 900 }, size, vp).top).toBe(582);
  });
  it("pins to the left when the label is wider than the viewport", () => {
    expect(labelPosition({ left: 300, top: 100 }, { width: 1000, height: 18 }, vp).left).toBe(0);
  });
});

describe("picking", () => {
  it("finds the nearest stamped element from a descendant or text node", () => {
    const $ = fixture();
    expect(findStamped($("plain"))).toBe($("table"));
    expect(findStamped($("plain").firstChild)).toBe($("table"));
    expect(findStamped($("table"))).toBe($("table"));
    expect(findStamped($("pay"))).toBe($("pay"));
    expect(findStamped($("unstamped"))).toBeNull();
    expect(findStamped(null)).toBeNull();
  });

  it("never picks the overlay's own nodes", () => {
    fixture();
    const layer = document.createElement("div");
    layer.setAttribute(OVERLAY_ATTRIBUTE, "");
    layer.setAttribute("data-inspa-src", "x:1:1");
    document.body.append(layer);
    expect(findStamped(layer)).toBeNull();
  });

  it("describes an element with source, usage, tag, text and label", () => {
    const $ = fixture();
    const info = describeElement($("pay"));
    expect(info).toMatchObject({
      src: "src/ui/Button.tsx:2:40",
      source: { file: "src/ui/Button.tsx", line: 2, column: 40 },
      component: "Button",
      usage: "src/billing/InvoiceTable.tsx:57:9",
      tag: "button",
      text: "Pay",
      label: "<Button> src/ui/Button.tsx:2",
      props: {},
    });
    expect(Object.keys(info.rect).sort()).toEqual(["height", "width", "x", "y"]);
    expect(describeElement($("table")).text).toBe("Acme Corp");
  });

  it("reads props from the React fiber named by data-inspa-component", () => {
    const $ = fixture();
    function InvoiceTable() {}
    function Page() {}
    const page = { type: Page, memoizedProps: { title: "x" }, return: null };
    const table = { type: InvoiceTable, memoizedProps: { status: "overdue", onSort: () => {}, children: [] }, return: page };
    const host = { type: "table", memoizedProps: {}, return: table };
    Object.assign($("table"), { __reactFiber$abc123: host });
    expect(readComponentProps($("table"), "InvoiceTable")).toEqual({ status: "overdue", onSort: "[function]" });
    expect(readComponentProps($("table"), "Page")).toEqual({ title: "x" });
    expect(readComponentProps($("table"), "Nope")).toEqual({ status: "overdue", onSort: "[function]" });
    expect(readComponentProps($("pay"), "Button")).toEqual({});
  });
});

describe("installOverlay", () => {
  let messages: OverlayToUiMessage[];
  let overlay: OverlayHandle;
  let $: (id: string) => HTMLElement;

  beforeEach(() => {
    sessionStorage.clear();
    $ = fixture();
    messages = [];
    overlay = installOverlay({ post: (m) => messages.push(m) });
  });
  afterEach(() => overlay.destroy());

  const layer = () => document.querySelector(`[${OVERLAY_ATTRIBUTE}=""]`) as HTMLElement;
  const box = (kind: "hover" | "select") => document.querySelector(`[${OVERLAY_ATTRIBUTE}="${kind}"]`) as HTMLElement;
  const labels = () => [...document.querySelectorAll(`[${OVERLAY_ATTRIBUTE}="label"]`)] as HTMLElement[];
  const flush = () => new Promise((r) => requestAnimationFrame(() => r(null)));

  it("announces itself with a versioned ready message and is idempotent", () => {
    expect(messages[0]).toMatchObject({ type: "inspa:ready", version: PROTOCOL_VERSION });
    expect(isInspaMessage(messages[0])).toBe(true);
    expect(installOverlay()).toBe(overlay);
  });

  it("adds a fixed, pointer-events:none layer outside the app's flow", () => {
    const l = layer();
    expect(l.parentElement).toBe(document.documentElement);
    expect(l.style.position).toBe("fixed");
    expect(l.style.pointerEvents).toBe("none");
    expect(document.getElementById("app")!.contains(l)).toBe(false);
  });

  it("does nothing while select mode is off; app clicks go through", () => {
    let appClicks = 0;
    $("pay").addEventListener("click", () => appClicks++);
    mouse($("pay"), "mouseover");
    mouse($("pay"), "click");
    expect(appClicks).toBe(1);
    expect(overlay.hovered).toBeNull();
    expect(messages.map((m) => m.type)).toEqual(["inspa:ready"]);
  });

  it("hover in select mode: the kit's 1 px dashed outline and the bar-style tag, the name in purple", async () => {
    overlay.setMode(true);
    mouse($("plain"), "mouseover");
    await flush();
    expect(overlay.hovered).toBe($("table"));
    expect(box("hover").style.display).toBe("block");
    // The canvas kit draws it (#63): `.k-hover`, no inline stroke of its own.
    expect(box("hover").classList.contains("k-hover")).toBe(true);
    expect(box("hover").style.border).toBe("");
    expect(box("select").querySelectorAll("[data-inspa-handle]")).toHaveLength(0);
    expect(ACCENT).toBe("#2F5BFF");
    const tag = labels().find((l) => l.textContent === "<InvoiceTable> src/billing/InvoiceTable.tsx:42" && l.style.display === "block");
    expect(tag).toBeTruthy();
    expect((tag!.firstElementChild as HTMLElement).textContent).toBe("<InvoiceTable>");
    expect((tag!.firstElementChild as HTMLElement).style.color).toMatch(/6d28d9|109, 40, 217/i);
    const hover = messages.find((m) => m.type === "inspa:hover");
    expect(hover).toMatchObject({ version: 1, element: { component: "InvoiceTable", src: "src/billing/InvoiceTable.tsx:42:5" } });

    mouse($("unstamped"), "mouseover");
    await flush();
    expect(overlay.hovered).toBeNull();
    expect(box("hover").style.display).toBe("none");
  });

  it("keeps the hover label inside the viewport for an element at the right edge (#120)", async () => {
    const rect = (left: number, top: number, width: number, height: number) =>
      ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} }) as DOMRect;
    $("pay").getBoundingClientRect = () => rect(window.innerWidth - 30, 200, 30, 20);
    const proto = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      return this.getAttribute(OVERLAY_ATTRIBUTE) === "label" ? rect(0, 0, 240, 18) : proto.call(this);
    };
    try {
      overlay.setMode(true);
      mouse($("pay"), "mouseover");
      await flush();
      const label = labels().find((l) => l.style.display === "block")!;
      expect(label.textContent).toBe("<Button> src/ui/Button.tsx:2");
      expect(parseFloat(label.style.left)).toBe(window.innerWidth - 240);
      expect(parseFloat(label.style.top)).toBe(181);
    } finally {
      HTMLElement.prototype.getBoundingClientRect = proto;
    }
  });

  it("places outlines with a transform and glides only transform/opacity, off under reduced motion (#744)", async () => {
    const rect = (left: number, top: number, width: number, height: number) =>
      ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} }) as DOMRect;
    $("pay").getBoundingClientRect = () => rect(120, 64, 30, 20);
    overlay.setMode(true);
    mouse($("pay"), "mouseover");
    await flush();
    const hover = box("hover");
    expect(hover.style.transform).toBe("translate(120px, 64px)");
    expect(hover.style.left).toBe("0px");
    expect(hover.style.width).toBe("30px");

    // The motion sheet is adopted by the document (#63, ./sheets.ts), so a strict CSP style-src cannot drop it.
    expect(document.adoptedStyleSheets.map(sheetKind)).toContain("motion");
    // Every transition is under no-preference; the one rule outside it only hides the old chip label (#76).
    const [outside, inside] = MOTION_CSS.split("@media (prefers-reduced-motion: no-preference)");
    expect(inside).toBeDefined();
    expect(outside).not.toMatch(/transition|animation/);
    // Hover never animates (docs/polish.md): nothing here touches the hover tag (#76).
    expect(MOTION_CSS).not.toMatch(/"label"/);
    // The chip label crossfades in 80 ms, linear; every curve is in the easing family or linear.
    expect(MOTION_CSS).toContain("transition: opacity 80ms linear;");
    expect(MOTION_CSS).not.toMatch(/cubic-bezier\(0\.2, 0, 0, 1\)/);
    // Only transform and opacity move, never width or height.
    const props = [...MOTION_CSS.matchAll(/transition:\s*([^;]+);/g)].flatMap((m) => [...m[1]!.matchAll(/([a-z-]+)\s+\d+ms/g)].map((t) => t[1]));
    expect(props.length).toBeGreaterThan(0);
    for (const p of props) expect(["transform", "opacity"]).toContain(p);
    // The selection's glide is the canvas kit's (140 ms, box and chip together): nothing here may override it.
    expect(MOTION_CSS).not.toMatch(/"select"|selchip|data-glide/);
  });

  it("click selects, blocks the app's handler and posts inspa:select", async () => {
    let appClicks = 0;
    let appMouseDowns = 0;
    $("pay").addEventListener("click", () => appClicks++);
    document.addEventListener("mousedown", () => appMouseDowns++);
    overlay.setMode(true);
    mouse($("pay"), "mousedown");
    const click = mouse($("pay"), "click");
    await flush();
    expect(appClicks).toBe(0);
    expect(appMouseDowns).toBe(0);
    expect(click.defaultPrevented).toBe(true);
    expect(overlay.selected).toBe($("pay"));
    expect(box("select").style.display).toBe("block");
    expect(box("select").classList.contains("k-sel")).toBe(true);

    const sel = messages.find((m) => m.type === "inspa:select")!;
    expect(sel).toMatchObject({
      type: "inspa:select",
      version: 1,
      src: "src/ui/Button.tsx:2:40",
      component: "Button",
      usage: "src/billing/InvoiceTable.tsx:57:9",
      props: {},
    });
    expect(sel).toHaveProperty("rect.width");
    expect(JSON.parse(JSON.stringify(sel))).toEqual(sel); // structured-clone/JSON safe
  });

  it("selection stays until Esc or another click", async () => {
    overlay.setMode(true);
    mouse($("pay"), "click");
    mouse($("plain"), "mouseover");
    expect(overlay.selected).toBe($("pay"));
    mouse($("plain"), "click");
    expect(overlay.selected).toBe($("table"));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(overlay.selected).toBeNull();
    expect(messages.at(-1)).toEqual({ type: "inspa:deselect", version: 1 });
    await flush();
    expect(box("select").style.display).toBe("none");
  });

  it("takes focus on a blocked mousedown so Esc reaches the framed app (#73)", () => {
    let focusCalls = 0;
    let hasFocus = false;
    const origFocus = window.focus;
    const origHasFocus = document.hasFocus;
    window.focus = () => {
      focusCalls++;
      hasFocus = true;
    };
    document.hasFocus = () => hasFocus;
    try {
      // Mode off: the app's own mousedown is untouched, the browser handles focus.
      mouse($("pay"), "mousedown");
      expect(focusCalls).toBe(0);
      overlay.setMode(true);
      const down = mouse($("pay"), "mousedown");
      expect(down.defaultPrevented).toBe(true);
      expect(focusCalls).toBe(1);
      mouse($("pay"), "click");
      expect(overlay.selected).toBe($("pay"));
      // Already focused: no redundant focus() calls.
      mouse($("table"), "mousedown");
      expect(focusCalls).toBe(1);
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(overlay.selected).toBeNull();
    } finally {
      window.focus = origFocus;
      document.hasFocus = origHasFocus;
    }
  });

  it("holding Alt turns select mode on temporarily (app opened outside the UI)", () => {
    let appClicks = 0;
    $("pay").addEventListener("click", () => appClicks++);
    mouse($("pay"), "mouseover", { altKey: true });
    expect(overlay.hovered).toBe($("pay"));
    mouse($("pay"), "click", { altKey: true });
    expect(appClicks).toBe(0);
    expect(overlay.selected).toBe($("pay"));
    // Alt-click on unstamped content is left to the app
    let unstampedClicks = 0;
    $("unstamped").addEventListener("click", () => unstampedClicks++);
    mouse($("unstamped"), "click", { altKey: true });
    expect(unstampedClicks).toBe(1);
    document.dispatchEvent(new KeyboardEvent("keyup", { key: "Alt", bubbles: true }));
    expect(overlay.hovered).toBeNull();
  });

  it("listens for inspa:mode and inspa:clear from the parent only", async () => {
    window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:mode", version: 1, on: true }, source: window.parent }));
    expect(overlay.mode).toBe(true);
    // wrong version or unrelated messages are ignored
    window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:mode", version: 99, on: false }, source: window.parent }));
    window.dispatchEvent(new MessageEvent("message", { data: { type: "other" }, source: window.parent }));
    expect(overlay.mode).toBe(true);
    mouse($("pay"), "click");
    expect(overlay.selected).toBe($("pay"));
    window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:clear", version: 1 }, source: window.parent }));
    expect(overlay.selected).toBeNull();
    window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:mode", version: 1, on: false }, source: window.parent }));
    expect(overlay.mode).toBe(false);
  });

  describe("style inspector previews (#189)", () => {
    const fromParent = (data: unknown) => window.dispatchEvent(new MessageEvent("message", { data, source: window.parent }));
    const computed = () => messages.filter((m) => m.type === "inspa:computed-style");
    const previewStyle = () => document.querySelector(`[${OVERLAY_ATTRIBUTE}="preview"]`);

    it("posts the computed style just before each select, so select stays last", () => {
      $("pay").style.padding = "12px";
      overlay.setMode(true);
      mouse($("pay"), "click");
      const types = messages.map((m) => m.type);
      expect(types.slice(-2)).toEqual(["inspa:computed-style", "inspa:select"]);
      const msg = computed().at(-1)!;
      expect(msg).toMatchObject({ src: "src/ui/Button.tsx:2:40", version: PROTOCOL_VERSION });
      if (msg.type !== "inspa:computed-style") throw new Error("unreachable");
      expect(msg.style.padding).toBe("12px");
      expect(Object.keys(msg.style)).toContain("border-radius");
    });

    it("previews changes with a temporary attribute + !important rule, never the inline style; reset removes it", () => {
      $("pay").style.padding = "4px";
      overlay.setMode(true);
      mouse($("pay"), "click");
      const n = computed().length;
      fromParent({
        type: "inspa:style-preview",
        version: 1,
        src: "src/ui/Button.tsx:2:40",
        changes: [
          { prop: "padding", value: "var(--space-3)", token: "--space-3" },
          { prop: "border-radius", value: "8px" },
        ],
      });
      const id = $("pay").getAttribute(PREVIEW_ATTRIBUTE);
      expect(id).toBeTruthy();
      expect(previewStyle()!.textContent).toBe(`[${PREVIEW_ATTRIBUTE}="${id}"] { padding: var(--space-3) !important; border-radius: 8px !important; }`);
      expect($("pay").style.padding).toBe("4px"); // the app's own inline style is untouched
      expect(computed().length).toBe(n + 1); // answered with a fresh computed style

      // A second preview replaces the first.
      fromParent({ type: "inspa:style-preview", version: 1, src: "src/ui/Button.tsx:2:40", changes: [{ prop: "gap", value: "8px" }] });
      expect(previewStyle()!.textContent).not.toContain("padding");
      expect(document.querySelectorAll(`[${PREVIEW_ATTRIBUTE}]`)).toHaveLength(1);

      // An empty preview drops it.
      fromParent({ type: "inspa:style-preview", version: 1, src: "src/ui/Button.tsx:2:40", changes: [] });
      expect($("pay").hasAttribute(PREVIEW_ATTRIBUTE)).toBe(false);
      expect(previewStyle()).toBeNull();
      expect($("pay").style.padding).toBe("4px");
      expect(computed().length).toBe(n + 3);
    });

    it("inspa:discard-preview drops the inspector's previews too", () => {
      fromParent({ type: "inspa:style-preview", version: 1, src: "src/ui/Button.tsx:2:40", changes: [{ prop: "gap", value: "8px" }] });
      expect($("pay").hasAttribute(PREVIEW_ATTRIBUTE)).toBe(true);
      fromParent({ type: "inspa:discard-preview", version: 1 });
      expect($("pay").hasAttribute(PREVIEW_ATTRIBUTE)).toBe(false);
      expect(previewStyle()).toBeNull();
    });

    it("destroy removes any preview", () => {
      fromParent({ type: "inspa:style-preview", version: 1, src: "src/ui/Button.tsx:2:40", changes: [{ prop: "gap", value: "8px" }] });
      expect($("pay").hasAttribute(PREVIEW_ATTRIBUTE)).toBe(true);
      overlay.destroy();
      expect($("pay").hasAttribute(PREVIEW_ATTRIBUTE)).toBe(false);
      overlay = installOverlay({ post: (m) => messages.push(m) });
    });
  });

  describe("styles (#188)", () => {
    const UI = "http://localhost:4400";
    let targets: (string | undefined)[];
    beforeEach(() => {
      overlay.destroy();
      messages = [];
      targets = [];
      overlay = installOverlay({
        post: (m, target) => {
          messages.push(m);
          targets.push(target);
        },
      });
    });
    const ask = (data: Record<string, unknown>, origin = UI) =>
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { type: "inspa:inspect", version: 1, requestId: "r1", ...data },
          origin,
          source: window.parent,
        }),
      );

    it("inspa:select carries the element's computed styles; hovers don't", () => {
      $("table").style.backgroundColor = "rgb(253, 230, 138)";
      $("table").style.paddingTop = "8px";
      overlay.setMode(true);
      mouse($("table"), "mouseover");
      mouse($("table"), "click");
      const hover = messages.find((m) => m.type === "inspa:hover") as { element: { styles?: unknown } };
      expect(hover.element.styles).toBeUndefined();
      const sel = messages.find((m) => m.type === "inspa:select") as { styles: Record<string, string> };
      expect(sel.styles["background-color"]).toBe("rgb(253, 230, 138)");
      expect(sel.styles["padding-top"]).toBe("8px");
      expect(Object.keys(sel.styles).every((k) => (STYLE_PROPERTIES as readonly string[]).includes(k))).toBe(true);
      expect(readStyles($("table"))).toEqual(sel.styles);
    });

    it("answers inspa:inspect with the stamped element's styles, to the asking origin only", () => {
      $("pay").style.color = "rgb(1, 2, 3)";
      ask({ src: "src/ui/Button.tsx:2:40", usage: "src/billing/InvoiceTable.tsx:57:9" });
      const reply = messages.at(-1) as { type: string; requestId: string; found: boolean; src: string; styles: Record<string, string> };
      expect(reply).toMatchObject({ type: "inspa:styles", requestId: "r1", found: true, src: "src/ui/Button.tsx:2:40" });
      expect(reply.styles["color"]).toBe("rgb(1, 2, 3)");
      expect(targets.at(-1)).toBe(UI);
      // An opaque origin gets nothing.
      const before = messages.length;
      ask({ src: "src/ui/Button.tsx:2:40" }, "null");
      expect(messages.length).toBe(before);
    });

    it("finds the row of a list it names, not the first", () => {
      const rows = ["Paid", "Overdue"].map((t) => {
        const el = document.createElement("i");
        el.setAttribute("data-inspa-src", "src/Pill.tsx:3:3");
        el.textContent = t;
        el.getBoundingClientRect = () => new DOMRect(1, 1, 10, 10);
        document.body.append(el);
        return el;
      });
      expect(findForInspect(document, { src: "src/Pill.tsx:3:3", nth: 1 })).toBe(rows[1]);
      expect(findForInspect(document, { src: "src/Pill.tsx:3:3" })).toBe(rows[0]);
      for (const el of rows) el.remove();
    });

    it("finds a moved element by component + tag near its old line", () => {
      expect(findForInspect(document, { src: "src/billing/InvoiceTable.tsx:44:5", component: "InvoiceTable", tag: "table" })).toBe($("table"));
      expect(findForInspect(document, { src: "src/billing/InvoiceTable.tsx:44:5" })).toBeNull();
    });

    it("waits for the element to render, then reports found: false", async () => {
      vi.useFakeTimers();
      try {
        ask({ src: "src/Late.tsx:1:1", component: "Late", tag: "div" });
        expect(messages.some((m) => m.type === "inspa:styles")).toBe(false);
        const late = document.createElement("div");
        late.setAttribute("data-inspa-src", "src/Late.tsx:1:1");
        late.setAttribute("data-inspa-component", "Late");
        document.body.append(late);
        await vi.advanceTimersByTimeAsync(200);
        expect(messages.at(-1)).toMatchObject({ type: "inspa:styles", found: true, src: "src/Late.tsx:1:1" });
        ask({ requestId: "r2", src: "src/Missing.tsx:1:1" });
        await vi.advanceTimersByTimeAsync(INSPECT_WAIT_MS + 200);
        expect(messages.at(-1)).toEqual({ type: "inspa:styles", version: 1, requestId: "r2", found: false });
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("comment mode (#179)", () => {
    const CLOUD = "https://cloud.inspa.test";
    const fromParent = (data: unknown, origin = CLOUD, source: MessageEventSource | null = window.parent) =>
      window.dispatchEvent(new MessageEvent("message", { data, origin, source }));
    let targets: (string | undefined)[];

    beforeEach(() => {
      overlay.destroy();
      messages = [];
      targets = [];
      overlay = installOverlay({
        post: (m, target) => {
          messages.push(m);
          targets.push(target);
        },
      });
    });

    it("modeOf: `mode` wins, else `on` means edit/off", () => {
      expect(modeOf({ on: true })).toBe("edit");
      expect(modeOf({ on: false })).toBe("off");
      expect(modeOf({ on: true, mode: "comment" })).toBe("comment");
      expect(modeOf({ on: true, mode: "bogus" as never })).toBe("edit");
    });

    it("inspa:mode without `mode` still means edit (local UI unchanged)", () => {
      fromParent({ type: "inspa:mode", version: 1, on: true });
      expect(overlay.overlayMode).toBe("edit");
      mouse($("pay"), "click");
      expect(overlay.selected).toBe($("pay"));
    });

    it("a click pins (to the hello origin only) instead of selecting, and the app never sees it", () => {
      let appClicks = 0;
      $("pay").addEventListener("click", () => appClicks++);
      fromParent({ type: "inspa:hello", version: 1 });
      fromParent({ type: "inspa:mode", version: 1, on: true, mode: "comment" });
      expect(overlay.overlayMode).toBe("comment");
      expect(overlay.parentOrigin).toBe(CLOUD);
      mouse($("plain"), "mouseover");
      mouse($("plain"), "click", { clientX: 10, clientY: 5 });
      expect(appClicks).toBe(0);
      expect(overlay.selected).toBeNull();
      const pins = messages.filter((m): m is PinMessage => m.type === "inspa:pin");
      expect(pins).toHaveLength(1);
      expect(pins[0]!.anchor).toMatchObject({
        src: "src/billing/InvoiceTable.tsx:42:5",
        source: { file: "src/billing/InvoiceTable.tsx", line: 42 },
        component: "InvoiceTable",
        tag: "table",
        path: "table#table",
        text: "Acme Corp",
      });
      expect(pins[0]!.anchor.offset.x).toBeGreaterThanOrEqual(0);
      expect(pins[0]!.anchor.offset.x).toBeLessThanOrEqual(1);
      expect(targets[messages.indexOf(pins[0]!)]).toBe(CLOUD);
      // no hover messages in comment mode
      expect(messages.some((m) => m.type === "inspa:hover")).toBe(false);
    });

    it("sends no pin before the parent says hello", () => {
      fromParent({ type: "inspa:mode", version: 1, on: true, mode: "comment" });
      let appClicks = 0;
      $("pay").addEventListener("click", () => appClicks++);
      mouse($("pay"), "click");
      expect(appClicks).toBe(0); // still blocked: a reviewer click must not drive the app
      expect(messages.some((m) => m.type === "inspa:pin")).toBe(false);
    });

    it("ignores hello and mode from anything but the parent, and hello from an opaque origin", () => {
      const other = { postMessage() {} } as unknown as MessageEventSource;
      fromParent({ type: "inspa:hello", version: 1 }, "https://evil.test", other);
      fromParent({ type: "inspa:mode", version: 1, on: true, mode: "comment" }, "https://evil.test", other);
      expect(overlay.parentOrigin).toBeNull();
      expect(overlay.overlayMode).toBe("off");
      fromParent({ type: "inspa:hello", version: 1 }, "null");
      expect(overlay.parentOrigin).toBeNull();
    });

    it("switching to comment mode clears an edit selection; off lets app clicks through", () => {
      overlay.setMode("edit");
      mouse($("pay"), "click");
      expect(overlay.selected).toBe($("pay"));
      overlay.setMode("comment");
      expect(overlay.selected).toBeNull();
      expect(messages.at(-1)).toMatchObject({ type: "inspa:deselect" });
      overlay.setMode("off");
      let appClicks = 0;
      $("pay").addEventListener("click", () => appClicks++);
      mouse($("pay"), "click");
      expect(appClicks).toBe(1);
    });

    it("cssPath is short and stops at an id; pinAnchor caps text and clamps the offset", () => {
      expect(cssPath($("plain"))).toBe("span#plain");
      expect(cssPath(document.querySelector("tbody")!)).toBe("table#table > tbody");
      document.body.insertAdjacentHTML(
        "beforeend",
        `<ul><li>a</li><li><b data-inspa-src="src/L.tsx:3:1" data-inspa-component="L">${"x ".repeat(200)}</b></li></ul>`,
      );
      const b = document.querySelector("b")!;
      expect(cssPath(b)).toBe("ul > li:nth-of-type(2) > b");
      const a = pinAnchor(b, -50, 1e6);
      expect(a.text.length).toBeLessThanOrEqual(PIN_TEXT_MAX);
      expect(a.offset.x).toBeGreaterThanOrEqual(0);
      expect(a.offset.x).toBeLessThanOrEqual(1);
      expect(a.offset.y).toBeGreaterThanOrEqual(0);
      expect(a.offset.y).toBeLessThanOrEqual(1);
    });
  });

  it("destroy removes the layer and listeners", () => {
    overlay.destroy();
    expect(layer()).toBeNull();
    let appClicks = 0;
    $("pay").addEventListener("click", () => appClicks++);
    mouse($("pay"), "click", { altKey: true });
    expect(appClicks).toBe(1);
    overlay = installOverlay({ post: () => {} }); // for afterEach
  });
});

describe("select parent / child (#129)", () => {
  let messages: OverlayToUiMessage[];
  let overlay: OverlayHandle;
  const $ = (id: string) => document.getElementById(id)!;
  const lastSelect = () => messages.filter((m) => m.type === "inspa:select").at(-1) as Extract<OverlayToUiMessage, { type: "inspa:select" }>;
  const altKey = (key: string, target: EventTarget = document) => {
    const e = new KeyboardEvent("keydown", { key, altKey: true, bubbles: true, cancelable: true });
    target.dispatchEvent(e);
    return e;
  };
  const parentButton = () => document.querySelector(`[${OVERLAY_ATTRIBUTE}="parent"]`);
  const flush = () => new Promise((r) => requestAnimationFrame(() => r(null)));

  beforeEach(() => {
    sessionStorage.clear(); // no selection restored from an earlier test (#128)
    document.body.innerHTML = `
      <section id="table" data-inspa-src="src/billing/InvoiceTable.tsx:42:5" data-inspa-component="InvoiceTable">
        <div id="row" data-inspa-src="src/billing/InvoiceRow.tsx:8:3" data-inspa-component="InvoiceRow">
          <div id="plain-wrapper"><span id="cell" data-inspa-src="src/billing/InvoiceRow.tsx:10:7" data-inspa-component="InvoiceRow">Acme</span></div>
        </div>
      </section>`;
    messages = [];
    overlay = installOverlay({ post: (m) => messages.push(m), mode: true });
  });
  afterEach(() => overlay.destroy());

  it("Alt+ArrowUp selects the nearest stamped ancestor, skipping unstamped wrappers", () => {
    overlay.select($("cell"));
    const e = altKey("ArrowUp");
    expect(e.defaultPrevented).toBe(true);
    expect(overlay.selected).toBe($("row"));
    // Same message shape as a click, so the UI chip/scope update unchanged.
    expect(lastSelect()).toMatchObject({
      type: "inspa:select",
      version: 1,
      src: "src/billing/InvoiceRow.tsx:8:3",
      component: "InvoiceRow",
      label: "<InvoiceRow> src/billing/InvoiceRow.tsx:8",
    });
    altKey("ArrowUp");
    expect(overlay.selected).toBe($("table"));
    expect(lastSelect().component).toBe("InvoiceTable");
  });

  it("Alt+ArrowDown walks back to the previously selected children", () => {
    overlay.select($("cell"));
    altKey("ArrowUp");
    altKey("ArrowUp");
    altKey("ArrowDown");
    expect(overlay.selected).toBe($("row"));
    altKey("ArrowDown");
    expect(overlay.selected).toBe($("cell"));
    expect(lastSelect().src).toBe("src/billing/InvoiceRow.tsx:10:7");
    const n = messages.length;
    expect(overlay.selectChild()).toBe(false); // nothing further down
    expect(overlay.selected).toBe($("cell"));
    expect(messages.length).toBe(n);
  });

  it("a fresh click resets the child trail", () => {
    overlay.select($("cell"));
    altKey("ArrowUp");
    overlay.select($("table"));
    altKey("ArrowDown");
    expect(overlay.selected).toBe($("table"));
  });

  it("at the root it does nothing and doesn't throw", () => {
    overlay.select($("table"));
    const n = messages.length;
    expect(() => altKey("ArrowUp")).not.toThrow();
    expect(overlay.selectParent()).toBe(false);
    expect(overlay.selected).toBe($("table"));
    expect(messages.length).toBe(n);
  });

  it("does nothing without a selection", () => {
    const e = altKey("ArrowUp");
    expect(e.defaultPrevented).toBe(false);
    expect(overlay.selected).toBeNull();
  });

  it("follows inspa:navigate from the parent window (UI forwards the keys)", () => {
    overlay.select($("cell"));
    window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:navigate", version: 1, to: "parent" }, source: window.parent }));
    expect(overlay.selected).toBe($("row"));
    window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:navigate", version: 1, to: "child" }, source: window.parent }));
    expect(overlay.selected).toBe($("cell"));
  });

  it("draws no parent button by the selection label (Select parent is on the UI's element bar): inspa:navigate walks up", async () => {
    overlay.select($("cell"));
    await flush();
    expect(parentButton()).toBeNull();
    window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:navigate", version: 1, to: "parent" }, source: window.parent }));
    expect(overlay.selected).toBe($("row"));
    expect(lastSelect().component).toBe("InvoiceRow");
  });
});

/** Re-render a fragment the way React Fast Refresh does when it remounts: new nodes, maybe new lines. */
function rows(lines: number[], extra = "") {
  return `<div id="app">${extra}<ul>${lines
    .map((line, i) => `<li id="row${i}" data-inspa-src="src/billing/InvoiceTable.tsx:${line}:9" data-inspa-component="InvoiceTable">row ${i}</li>`)
    .join("")}</ul>
    <button data-inspa-src="src/ui/Button.tsx:2:40" data-inspa-component="Button" data-inspa-usage="src/billing/InvoiceTable.tsx:57:9">A</button>
    <button id="b2" data-inspa-src="src/ui/Button.tsx:2:40" data-inspa-component="Button" data-inspa-usage="src/billing/InvoiceTable.tsx:57:9">B</button>
  </div>`;
}

describe("refindSelection", () => {
  beforeEach(() => {
    document.body.innerHTML = rows([42, 42, 42]);
  });

  it("finds the same instance by src + index", () => {
    const k = selectionKey(document.getElementById("row1")!);
    expect(k).toMatchObject({ src: "src/billing/InvoiceTable.tsx:42:9", component: "InvoiceTable", tag: "li", index: 1 });
    document.body.innerHTML = rows([42, 42, 42]);
    expect(refindSelection(document, k)).toEqual({ el: document.getElementById("row1"), how: "kept" });
    expect(selectionKey(document.getElementById("b2")!).index).toBe(1);
  });

  it("falls back to same component + file at the nearest line when lines shifted", () => {
    const k = selectionKey(document.getElementById("row2")!);
    document.body.innerHTML = rows([45, 45, 45]);
    expect(refindSelection(document, k)).toEqual({ el: document.getElementById("row2"), how: "moved" });
    // a composite whose call site moved: same definition, usage line shifted
    document.body.innerHTML = rows([42]);
    const kb = selectionKey(document.getElementById("b2")!);
    document.body.innerHTML = rows([42]).replaceAll("InvoiceTable.tsx:57:9", "InvoiceTable.tsx:60:9");
    expect(refindSelection(document, kb)).toEqual({ el: document.getElementById("b2"), how: "moved" });
  });

  it("returns null when nothing matches (removed, other file, or too far)", () => {
    const k = selectionKey(document.getElementById("row0")!);
    document.body.innerHTML = `<div data-inspa-src="src/billing/InvoiceTable.tsx:42:9" data-inspa-component="Other"></div>`.replace("42", "43");
    expect(refindSelection(document, k)).toBeNull();
    document.body.innerHTML = rows([142]);
    expect(refindSelection(document, k)).toBeNull();
    document.body.innerHTML = "";
    expect(refindSelection(document, k)).toBeNull();
  });
});

describe("keeping the selection across hot reload (#128)", () => {
  let messages: OverlayToUiMessage[];
  let overlay: OverlayHandle;
  const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
  // Positive outcomes (a re-select or selection-lost message) are awaited, not timed: under load the
  // MutationObserver-driven re-check can land after any fixed delay (#520). `wait` stays only for
  // tests asserting that something did NOT happen.
  const settled = (check: () => void) => vi.waitFor(check, { timeout: 5000, interval: 10 });
  const selectBox = () => document.querySelector(`[${OVERLAY_ATTRIBUTE}="select"]`) as HTMLElement;
  const install = (opts: Parameters<typeof installOverlay>[0] = {}) => installOverlay({ post: (m) => messages.push(m), settleMs: 0, lostGraceMs: 0, ...opts });

  beforeEach(() => {
    sessionStorage.clear();
    document.body.innerHTML = rows([42, 50]);
    messages = [];
    overlay = install();
    overlay.setMode(true);
  });
  afterEach(() => overlay.destroy());

  it("kept: the node is replaced at the same line, the selection follows it", async () => {
    mouse(document.getElementById("row1")!, "click");
    document.body.innerHTML = rows([42, 50]);
    await settled(() => {
      const fresh = document.getElementById("row1")!;
      expect(overlay.selected).toBe(fresh);
      expect(messages.at(-1)).toMatchObject({ type: "inspa:select", restored: "kept", src: "src/billing/InvoiceTable.tsx:50:9" });
    });
    await new Promise((r) => requestAnimationFrame(r));
    expect(selectBox().style.display).toBe("block");
  });

  it("moved line: the agent added lines above, the outline follows (the selection shows no label: its name is on the UI's bar)", async () => {
    mouse(document.getElementById("row1")!, "click");
    document.body.innerHTML = rows([44, 52]);
    await settled(() => {
      expect(overlay.selected).toBe(document.getElementById("row1"));
      expect(messages.at(-1)).toMatchObject({
        type: "inspa:select",
        restored: "moved",
        src: "src/billing/InvoiceTable.tsx:52:9",
        label: "<InvoiceTable> src/billing/InvoiceTable.tsx:52",
      });
    });
    await new Promise((r) => requestAnimationFrame(r));
    const shown = [...document.querySelectorAll(`[${OVERLAY_ATTRIBUTE}="label"]`)].filter((l) => (l as HTMLElement).style.display === "block");
    expect(shown).toHaveLength(0);
  });

  it("moved line on a node React kept: only the attribute changed", async () => {
    const row = document.getElementById("row0")!;
    mouse(row, "click");
    row.setAttribute("data-inspa-src", "src/billing/InvoiceTable.tsx:43:9");
    await settled(() => {
      expect(overlay.selected).toBe(row);
      expect(messages.at(-1)).toMatchObject({ type: "inspa:select", restored: "moved", src: "src/billing/InvoiceTable.tsx:43:9" });
    });
  });

  it("lost: the element was removed, the UI is told and the outline goes away", async () => {
    mouse(document.getElementById("row1")!, "click");
    document.body.innerHTML = `<div id="app"><p data-inspa-src="src/App.tsx:3:1" data-inspa-component="App">gone</p></div>`;
    await settled(() => {
      expect(overlay.selected).toBeNull();
      expect(messages.at(-1)).toEqual({
        type: "inspa:selection-lost",
        version: PROTOCOL_VERSION,
        previous: { src: "src/billing/InvoiceTable.tsx:50:9", component: "InvoiceTable", label: "<InvoiceTable> src/billing/InvoiceTable.tsx:50" },
      });
    });
    expect(isInspaMessage(messages.at(-1))).toBe(true);
    expect(sessionStorage.getItem(SELECTION_STORAGE_KEY)).toBeNull();
    await new Promise((r) => requestAnimationFrame(r));
    expect(selectBox().style.display).toBe("none");
  });

  it("lost only after the grace period: an element missing mid-HMR that comes back is kept (#1058)", async () => {
    overlay.destroy();
    overlay = install({ lostGraceMs: 300 });
    overlay.setMode(true);
    mouse(document.getElementById("row1")!, "click");
    const n = messages.length;
    document.body.innerHTML = `<div id="app"></div>`; // in-between state: the module is being swapped
    await wait(100); // deliberate: inside the grace period, nothing may be posted yet
    expect(messages.slice(n).some((m) => m.type === "inspa:selection-lost")).toBe(false);
    document.body.innerHTML = rows([44, 52]); // HMR settled: the element is back, moved
    await settled(() => {
      expect(overlay.selected).toBe(document.getElementById("row1"));
      expect(messages.at(-1)).toMatchObject({ type: "inspa:select", restored: "moved", src: "src/billing/InvoiceTable.tsx:52:9" });
    });
    await wait(400); // deliberate: outlives the grace period to show no late selection-lost fires
    expect(messages.slice(n).some((m) => m.type === "inspa:selection-lost")).toBe(false);
    expect(overlay.selected).toBe(document.getElementById("row1"));
  });

  it("lost after the grace period when the element stays gone (#1058)", async () => {
    overlay.destroy();
    overlay = install({ lostGraceMs: 50 });
    overlay.setMode(true);
    mouse(document.getElementById("row1")!, "click");
    document.body.innerHTML = `<div id="app"></div>`;
    await settled(() => {
      expect(overlay.selected).toBeNull();
      expect(messages.at(-1)).toMatchObject({ type: "inspa:selection-lost", previous: { src: "src/billing/InvoiceTable.tsx:50:9" } });
    });
  });

  it("a new click during the grace period cancels the pending lost (#1058)", async () => {
    overlay.destroy();
    overlay = install({ lostGraceMs: 50 });
    overlay.setMode(true);
    mouse(document.getElementById("row1")!, "click");
    document.body.innerHTML = `<div id="app"><p id="other" data-inspa-src="src/App.tsx:3:1" data-inspa-component="App">other</p></div>`;
    await wait(10);
    mouse(document.getElementById("other")!, "click");
    await wait(120); // deliberate: outlives the grace period to show the cancelled lost never fires
    expect(messages.some((m) => m.type === "inspa:selection-lost")).toBe(false);
    expect(overlay.selected).toBe(document.getElementById("other"));
  });

  it("unrelated DOM changes and overlay redraws don't post anything", async () => {
    mouse(document.getElementById("row1")!, "click");
    const n = messages.length;
    document.getElementById("app")!.append(document.createElement("span"));
    mouse(document.getElementById("row0")!, "mouseover");
    await wait(); // deliberate: asserts nothing extra is posted, so there is no condition to await
    expect(messages.slice(n).map((m) => m.type)).toEqual(["inspa:hover"]);
    expect(overlay.selected).toBe(document.getElementById("row1"));
  });

  it("full reload: restores from sessionStorage once the app renders", async () => {
    mouse(document.getElementById("row1")!, "click");
    expect(JSON.parse(sessionStorage.getItem(SELECTION_STORAGE_KEY)!)).toMatchObject({ src: "src/billing/InvoiceTable.tsx:50:9", index: 0 });
    overlay.destroy();
    document.body.innerHTML = ""; // new page, app not rendered yet
    messages = [];
    overlay = install({ restoreTimeoutMs: 500 });
    expect(messages.map((m) => m.type)).toEqual(["inspa:ready"]);
    document.body.innerHTML = rows([42, 50]);
    await settled(() => {
      expect(overlay.selected).toBe(document.getElementById("row1"));
      expect(messages.at(-1)).toMatchObject({ type: "inspa:select", restored: "kept" });
    });
  });

  it("full reload: reports lost when the element never shows up", async () => {
    mouse(document.getElementById("row1")!, "click");
    overlay.destroy();
    document.body.innerHTML = `<div id="app"></div>`;
    messages = [];
    overlay = install({ restoreTimeoutMs: 30 });
    await settled(() => {
      expect(messages.map((m) => m.type)).toEqual(["inspa:ready", "inspa:selection-lost"]);
      expect(overlay.selected).toBeNull();
    });
  });

  it("clear during a pending restore forgets it", async () => {
    mouse(document.getElementById("row1")!, "click");
    overlay.destroy();
    document.body.innerHTML = "";
    messages = [];
    overlay = install({ restoreTimeoutMs: 30 });
    overlay.select(null);
    document.body.innerHTML = rows([42, 50]);
    await wait(60); // deliberate: outlives restoreTimeoutMs (30) to show the cleared restore never fires
    expect(overlay.selected).toBeNull();
    expect(messages.some((m) => m.type === "inspa:selection-lost")).toBe(false);
    expect(sessionStorage.getItem(SELECTION_STORAGE_KEY)).toBeNull();
  });

  describe("a removed element is reported lost, not re-pointed at a neighbour (QA on #130)", () => {
    const th = (cells: [string, number][]) =>
      `<div id="app"><table><thead><tr>${cells
        .map(([t, line]) => `<th scope="col" data-inspa-src="src/billing/InvoiceTable.tsx:${line}:11" data-inspa-component="InvoiceTable">${t}</th>`)
        .join("")}</tr></thead></table></div>`;
    const header = (text: string) => [...document.querySelectorAll("th")].find((el) => el.textContent === text)!;

    beforeEach(() => {
      document.body.innerHTML = th([
        ["Customer", 16],
        ["Amount", 17],
        ["Due", 18],
        ["Status", 19],
      ]);
    });

    it("same-tag sibling shifts onto the removed line (fresh nodes)", async () => {
      mouse(header("Due"), "click");
      document.body.innerHTML = th([
        ["Customer", 16],
        ["Amount", 17],
        ["Status", 18],
      ]);
      await settled(() => {
        expect(overlay.selected).toBeNull();
        expect(messages.at(-1)).toMatchObject({ type: "inspa:selection-lost", previous: { src: "src/billing/InvoiceTable.tsx:18:11" } });
      });
    });

    it("same-tag sibling shifts onto the removed line (React reuses the node by position)", async () => {
      const due = header("Due");
      mouse(due, "click");
      // What React does for unkeyed siblings: the 'Due' node now renders 'Status', the last <th> goes.
      due.parentElement!.lastElementChild!.remove();
      due.textContent = "Status";
      expect(document.querySelectorAll("th")).toHaveLength(3);
      await settled(() => {
        expect(overlay.selected).toBeNull();
        expect(messages.at(-1)).toMatchObject({ type: "inspa:selection-lost" });
      });
    });

    it("same-tag sibling within the moved-line window", async () => {
      document.body.innerHTML = `<div id="app"><div class="row">
        <div class="invoice-table__customer" data-inspa-src="src/billing/InvoiceTable.tsx:26:9" data-inspa-component="InvoiceTable">Acme</div>
        <div class="invoice-table__id" data-inspa-src="src/billing/InvoiceTable.tsx:27:9" data-inspa-component="InvoiceTable">INV-1</div>
      </div></div>`;
      mouse(document.querySelector(".invoice-table__id")!, "click");
      document.querySelector(".invoice-table__id")!.remove();
      await settled(() => {
        expect(overlay.selected).toBeNull();
        expect(messages.at(-1)).toMatchObject({ type: "inspa:selection-lost", previous: { src: "src/billing/InvoiceTable.tsx:27:9" } });
      });
    });

    it("still kept when the agent only changed the selected element's own text in place", async () => {
      const due = header("Due");
      mouse(due, "click");
      due.textContent = "Due date";
      await settled(() => {
        expect(overlay.selected).toBe(due);
        expect(messages.at(-1)).toMatchObject({ type: "inspa:select", restored: "kept", text: "Due date" });
      });
    });

    it("still moved when lines were added above and the cell got a style (the fake agent's edit)", async () => {
      mouse(header("Due"), "click");
      document.body.innerHTML = th([
        ["Customer", 19],
        ["Amount", 20],
        ["Due", 21],
        ["Status", 22],
      ]);
      header("Due").setAttribute("style", "background: yellow");
      await settled(() => {
        expect(overlay.selected).toBe(header("Due"));
        expect(messages.at(-1)).toMatchObject({ type: "inspa:select", restored: "moved", src: "src/billing/InvoiceTable.tsx:21:11" });
      });
    });
  });
});

describe("previewCss / readComputedStyle (#189)", () => {
  it("only allows inspected properties and drops values that could escape the declaration", () => {
    expect(
      previewCss("p1", [
        { prop: "padding", value: " 8px " },
        { prop: "cursor", value: "none" },
        { prop: "color", value: "red; } body { display:none" },
        { prop: "gap", value: "1px !important" },
        { prop: "margin", value: "" },
      ]),
    ).toBe('[data-inspa-preview="p1"] { padding: 8px !important; }');
    expect(previewCss("p2", [{ prop: "cursor", value: "none" }])).toBe("");
  });

  it("rebuilds shorthands from longhands when the browser leaves them empty", () => {
    const el = document.createElement("div");
    const longhands: Record<string, string> = {
      "padding-top": "8px",
      "padding-right": "16px",
      "padding-bottom": "8px",
      "padding-left": "16px",
      "border-top-left-radius": "4px",
      "border-top-right-radius": "4px",
      "border-bottom-right-radius": "4px",
      "border-bottom-left-radius": "4px",
      "row-gap": "8px",
      "column-gap": "12px",
    };
    const fakeWin = { getComputedStyle: () => ({ getPropertyValue: (p: string) => longhands[p] ?? "" }) } as unknown as Window;
    const style = readComputedStyle(el, fakeWin);
    expect(style.padding).toBe("8px 16px");
    expect(style["border-radius"]).toBe("4px");
    expect(style.gap).toBe("8px 12px");
    expect(style.margin).toBe("");
  });

  it("allows the sizing props Fill writes (#422)", () => {
    expect(
      previewCss("p3", [
        { prop: "flex", value: "1 1 0" },
        { prop: "min-width", value: "0" },
        { prop: "align-self", value: "stretch" },
      ]),
    ).toBe('[data-inspa-preview="p3"] { flex: 1 1 0 !important; min-width: 0 !important; align-self: stretch !important; }');
  });

  it("reads the parent layout and sizes for Hug / Fill / Fixed (#422)", () => {
    const parent = document.createElement("div");
    const el = document.createElement("span");
    parent.appendChild(el);
    Object.defineProperty(parent, "clientWidth", { value: 600 });
    Object.defineProperty(parent, "clientHeight", { value: 48 });
    el.getBoundingClientRect = () => ({ width: 560, height: 40 }) as DOMRect;
    const styles = new Map<Element, Record<string, string>>([
      [
        parent,
        {
          display: "flex",
          "flex-direction": "row",
          "align-items": "center",
          "padding-left": "16px",
          "padding-right": "16px",
          "padding-top": "4px",
          "padding-bottom": "4px",
        },
      ],
      [el, { "margin-left": "4px", "margin-right": "4px" }],
    ]);
    const fakeWin = { getComputedStyle: (e: Element) => ({ getPropertyValue: (p: string) => styles.get(e)?.[p] ?? "" }) } as unknown as Window;
    expect(readSizingContext(el, fakeWin)).toEqual({
      "parent-display": "flex",
      "parent-flex-direction": "row",
      "parent-align-items": "center",
      "parent-width": "568px",
      "parent-height": "40px",
      "outer-width": "568px",
      "outer-height": "40px",
      "authored-width": "",
      "authored-height": "",
      "authored-flex-basis": "",
      "authored-min-width": "",
      "authored-max-width": "",
      "authored-min-height": "",
      "authored-max-height": "",
      "authored-top": "",
      "authored-right": "",
      "authored-bottom": "",
      "authored-left": "",
      "authored-grid-template-columns": "",
    });
    expect(readSizingContext(document.createElement("div"), fakeWin)).toEqual({});
  });

  it("reads the authored width / height / flex-basis from matching rules and the inline style (#1133)", () => {
    const style = document.createElement("style");
    style.textContent = [
      ".t1133-title { margin: 0; font-size: 24px; }",
      ".t1133-box { height: 40px; }",
      ".t1133-box.t1133-auto { height: auto; }",
      ".t1133-imp { width: 10px !important; }",
      ".t1133-item { flex: 0 0 120px; }",
      "@media (min-width: 99999px) { .t1133-title { height: 5px; } }",
      ".t1133-other { width: 300px; }",
    ].join("\n");
    document.head.appendChild(style);
    try {
      const mk = (cls: string, inline = "") => {
        const el = document.createElement("div");
        el.className = cls;
        if (inline) el.setAttribute("style", inline);
        document.body.appendChild(el);
        return el;
      };
      expect(readAuthoredSizes(mk("t1133-title"))).toEqual({});
      expect(readAuthoredSizes(mk("t1133-box"))).toEqual({ height: "40px" });
      expect(readAuthoredSizes(mk("t1133-box t1133-auto"))).toEqual({ height: "auto" });
      expect(readAuthoredSizes(mk("t1133-box", "height: fit-content"))).toEqual({ height: "fit-content" });
      expect(readAuthoredSizes(mk("t1133-imp", "width: 50px"))).toEqual({ width: "10px" });
      expect(readAuthoredSizes(mk("t1133-item"))).toEqual({ "flex-basis": "120px" });
      const parent = mk("");
      const title = document.createElement("h1");
      title.className = "t1133-title";
      parent.appendChild(title);
      const ctx = readSizingContext(title);
      expect(ctx["authored-width"]).toBe("");
      expect(ctx["authored-height"]).toBe("");
      expect(ctx["authored-flex-basis"]).toBe("");
    } finally {
      style.remove();
      document.body.innerHTML = "";
    }
  });

  it("reads the grid context (#429): the parent's tracks and the children's boxes", () => {
    const parent = document.createElement("div");
    const el = document.createElement("div");
    el.innerHTML = "<span></span><span></span>";
    parent.appendChild(el);
    const kids = Array.from(el.children);
    kids.forEach((k, i) => {
      (k as HTMLElement).getBoundingClientRect = () => ({ left: i * 110.4, top: 0, width: 100, height: 40.6 }) as DOMRect;
    });
    const styles = new Map<Element, Record<string, string>>([
      [parent, { display: "grid", "grid-template-columns": "200px 200px", "grid-template-rows": "none" }],
    ]);
    const fakeWin = { getComputedStyle: (e: Element) => ({ getPropertyValue: (p: string) => styles.get(e)?.[p] ?? "" }) } as unknown as Window;
    expect(readGridContext(el, fakeWin)).toEqual({
      "parent-grid-template-columns": "200px 200px",
      "parent-grid-template-rows": "none",
      "child-count": "2",
      "child-boxes": "0,0,100,41;110,0,100,41",
    });
    styles.set(parent, { display: "block" });
    expect(readGridContext(el, fakeWin)).toEqual({ "child-count": "2", "child-boxes": "0,0,100,41;110,0,100,41" });
  });
});

describe("full-screen variant messages (#187)", () => {
  let messages: { msg: OverlayToUiMessage; origin?: string }[];
  let overlay: OverlayHandle;
  let $: (id: string) => HTMLElement;
  const send = (data: unknown, origin = "http://localhost:5173") =>
    window.dispatchEvent(new MessageEvent("message", { data: { version: 1, ...(data as object) }, source: window.parent, origin }));
  const flush = () => new Promise((r) => requestAnimationFrame(() => r(null)));
  const hl = () => document.querySelector(`[${OVERLAY_ATTRIBUTE}="highlight"]`) as HTMLElement;

  beforeEach(() => {
    sessionStorage.clear();
    $ = fixture();
    messages = [];
    overlay = installOverlay({ post: (msg, origin) => messages.push({ msg, origin }) });
  });
  afterEach(() => overlay.destroy());

  it("inspa:highlight outlines the matching element without selecting it, and null removes it", async () => {
    send({ type: "inspa:highlight", src: "src/ui/Button.tsx:2:40", usage: "src/billing/InvoiceTable.tsx:57:9", component: "Button", tag: "button" });
    await flush();
    expect(overlay.highlighted).toBe($("pay"));
    expect(overlay.selected).toBeNull();
    expect(hl().style.display).toBe("block");
    expect(hl().classList.contains("k-sel")).toBe(true);
    expect(messages.map((m) => m.msg.type)).toEqual(["inspa:ready"]);

    send({ type: "inspa:highlight", src: null });
    await flush();
    expect(overlay.highlighted).toBeNull();
    expect(hl().style.display).toBe("none");
  });

  it("outlines an instance by its bare call site (a slot item from the Design tab's Slots)", async () => {
    send({ type: "inspa:highlight", src: "src/billing/InvoiceTable.tsx:57:9" });
    await flush();
    expect(overlay.highlighted).toBe($("pay"));
    expect(overlay.selected).toBeNull();
    send({ type: "inspa:highlight", src: null });
    await flush();
    expect(overlay.highlighted).toBeNull();
  });

  it("re-finds the highlighted element when the variant's agent moved it a few lines", async () => {
    send({ type: "inspa:highlight", src: "src/billing/InvoiceTable.tsx:40:5", component: "InvoiceTable", tag: "table" });
    await flush();
    expect(overlay.highlighted).toBe($("table")); // stamped at :42 in this "variant"
  });

  it("highlights an element that only appears after the app renders", async () => {
    send({ type: "inspa:highlight", src: "src/late/Late.tsx:3:1", component: "Late", tag: "div" });
    await flush();
    expect(overlay.highlighted).toBeNull();
    const late = document.createElement("div");
    late.setAttribute("data-inspa-src", "src/late/Late.tsx:3:1");
    late.setAttribute("data-inspa-component", "Late");
    document.getElementById("app")!.append(late);
    await vi.waitFor(
      () => {
        expect(overlay.highlighted).toBe(late);
        expect(hl().style.display).toBe("block");
      },
      { timeout: 5000, interval: 10 },
    );
  });

  it("inspa:get-view answers the asking origin with the URL and scroll", () => {
    send({ type: "inspa:get-view" }, "http://localhost:4400");
    const last = messages.at(-1)!;
    expect(last.msg).toMatchObject({ type: "inspa:view", version: 1, url: window.location.href, scrollX: 0, scrollY: 0 });
    expect(last.origin).toBe("http://localhost:4400");
  });

  it("inspa:goto scrolls, retrying until the page is tall enough", async () => {
    const calls: [number, number][] = [];
    let reachable = 0;
    const orig = window.scrollTo;
    Object.defineProperty(window, "scrollY", { configurable: true, get: () => Math.min(calls.at(-1)?.[1] ?? 0, reachable) });
    window.scrollTo = ((x: number, y: number) => calls.push([x, y])) as typeof window.scrollTo;
    try {
      send({ type: "inspa:goto", scrollX: 0, scrollY: 600 });
      expect(calls).toEqual([[0, 600]]);
      reachable = 600; // the app finished rendering
      await vi.waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(2), { timeout: 5000, interval: 10 });
      const n = calls.length;
      // deliberate: longer than the 50ms retry interval, to show no further retry is scheduled
      await new Promise((r) => setTimeout(r, 80));
      expect(calls.length).toBe(n); // reached: no more retries
    } finally {
      window.scrollTo = orig;
      delete (window as unknown as { scrollY?: number }).scrollY;
    }
  });

  it("inspa:select-src selects the element at a call site and scrolls it into view (#210)", () => {
    const scrolled: Element[] = [];
    const orig = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      send({ type: "inspa:select-src", src: "src/billing/InvoiceTable.tsx:57:9" });
      expect(overlay.selected).toBe($("pay"));
      expect(scrolled).toEqual([$("pay")]);
      expect(messages.at(-1)!.msg).toMatchObject({ type: "inspa:select", component: "Button", usage: "src/billing/InvoiceTable.tsx:57:9" });
      // A source stamp works too, and `file:line` matches any column.
      send({ type: "inspa:select-src", src: "src/billing/InvoiceTable.tsx:42" });
      expect(overlay.selected).toBe($("table"));
    } finally {
      Element.prototype.scrollIntoView = orig;
    }
  });

  it("inspa:select-src answers inspa:select-missing when nothing on the page matches (#210)", () => {
    send({ type: "inspa:select-src", src: "src/other/Page.tsx:3:5" });
    expect(overlay.selected).toBeNull();
    expect(messages.at(-1)!.msg).toEqual({ type: "inspa:select-missing", version: 1, src: "src/other/Page.tsx:3:5" });
    // `file:4` must not match `file:42:5`.
    send({ type: "inspa:select-src", src: "src/billing/InvoiceTable.tsx:4" });
    expect(overlay.selected).toBeNull();
  });

  it("ignores these messages from anything but the parent window", async () => {
    window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:highlight", version: 1, src: "src/ui/Button.tsx:2:40" }, source: null }));
    window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:get-view", version: 1 }, source: null }));
    await flush();
    expect(overlay.highlighted).toBeNull();
    expect(messages.map((m) => m.msg.type)).toEqual(["inspa:ready"]);
  });
});

describe("variant compare: edit marks and watch-view (#272)", () => {
  let messages: { msg: OverlayToUiMessage; origin?: string }[];
  let overlay: OverlayHandle;
  let $: (id: string) => HTMLElement;
  const send = (data: unknown, origin = "http://localhost:4400") =>
    window.dispatchEvent(new MessageEvent("message", { data: { version: 1, ...(data as object) }, source: window.parent, origin }));
  const flush = () => new Promise((r) => requestAnimationFrame(() => r(null)));
  const boxes = () => [...document.querySelectorAll(`[${OVERLAY_ATTRIBUTE}="edit"]`)] as HTMLElement[];
  const badges = () =>
    [...document.querySelectorAll(`[${OVERLAY_ATTRIBUTE}="edit-badge"]`)].filter((b) => (b as HTMLElement).style.display === "block") as HTMLElement[];

  beforeEach(() => {
    sessionStorage.clear();
    $ = fixture();
    messages = [];
    overlay = installOverlay({ post: (msg, origin) => messages.push({ msg, origin }) });
  });
  afterEach(() => overlay.destroy());

  it("inspa:mark-edits outlines the changed elements with numbered badges and answers inspa:edits to the asker", async () => {
    send({
      type: "inspa:mark-edits",
      requestId: "opt-b",
      marks: [
        { file: "src/billing/InvoiceTable.tsx", lines: [[42, 42]] },
        { file: "src/billing/InvoiceTable.tsx", lines: [[57, 57]], outside: true },
      ],
    });
    await flush();
    expect(overlay.edited).toEqual([$("table"), $("pay")]);
    const last = messages.at(-1)!;
    expect(last.origin).toBe("http://localhost:4400");
    expect(last.msg).toMatchObject({ type: "inspa:edits", requestId: "opt-b" });
    const edits = (last.msg as { edits: Array<Record<string, unknown>> }).edits;
    expect(edits.map((e) => [e.n, e.component, e.tag, e.outside, e.count])).toEqual([
      [1, "InvoiceTable", "table", false, 1],
      [2, "Button", "button", true, 1],
    ]);
    expect(edits[1]!.usage).toBe("src/billing/InvoiceTable.tsx:57:9");
    expect(typeof edits[0]!.styles).toBe("object");
    expect(boxes().filter((b) => b.style.display === "block")).toHaveLength(2);
    expect(boxes()[0]!.style.border).toContain("dashed");
    expect(badges().map((b) => b.textContent)).toEqual(["1", "⚠ 2"]);
    expect(badges()[1]!.getAttribute("data-outside")).toBe("true");
    // Not a selection, and the elements stay unstyled by the app.
    expect(overlay.selected).toBeNull();
  });

  it("inspa:edit-details sets each badge's hover card; hovering shows it", async () => {
    send({ type: "inspa:mark-edits", requestId: "x", marks: [{ file: "src/billing/InvoiceTable.tsx", lines: [[42, 42]] }] });
    await flush();
    const key = "src/billing/InvoiceTable.tsx:42:5|";
    send({ type: "inspa:edit-details", details: [{ key, lines: ["<InvoiceTable> table", "background-color: rgb(255, 255, 255) → rgb(253, 230, 138)"] }] });
    await flush();
    const badge = badges()[0]!;
    expect(badge.title).toContain("background-color: rgb(255, 255, 255) → rgb(253, 230, 138)");
    badge.dispatchEvent(new MouseEvent("mouseenter"));
    const tip = document.querySelector(`[${OVERLAY_ATTRIBUTE}="edit-tip"]`) as HTMLElement;
    expect(tip.style.display).toBe("block");
    expect(tip.textContent).toContain("→ rgb(253, 230, 138)");
    badge.dispatchEvent(new MouseEvent("mouseleave"));
    expect(tip.style.display).toBe("none");
  });

  it("re-finds edits after the app renders them, and marks: [] removes the outlines", async () => {
    send({ type: "inspa:mark-edits", requestId: "late", marks: [{ file: "src/late/Late.tsx", lines: [[3, 3]] }] });
    await flush();
    expect((messages.at(-1)!.msg as { edits: unknown[] }).edits).toEqual([]);
    const late = document.createElement("div");
    late.setAttribute("data-inspa-src", "src/late/Late.tsx:3:1");
    document.getElementById("app")!.append(late);
    // Poll instead of a fixed sleep so the test holds under full-suite load (#372).
    await vi.waitFor(
      () => {
        expect(overlay.edited).toEqual([late]);
        expect((messages.at(-1)!.msg as { edits: Array<{ src: string }> }).edits.map((e) => e.src)).toEqual(["src/late/Late.tsx:3:1"]);
      },
      { timeout: 5000, interval: 10 },
    );

    send({ type: "inspa:mark-edits", requestId: "late", marks: [] });
    await flush();
    expect(overlay.edited).toEqual([]);
    expect(boxes().every((b) => b.style.display === "none")).toBe(true);
  });

  it("mark-edits with scroll: true scrolls the first edit into view once, waiting for a late render (#168)", async () => {
    const scrolled: Element[] = [];
    const orig = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      // Without `scroll`, nothing moves.
      send({ type: "inspa:mark-edits", requestId: "x", marks: [{ file: "src/billing/InvoiceTable.tsx", lines: [[42, 42]] }] });
      await flush();
      expect(scrolled).toEqual([]);

      send({
        type: "inspa:mark-edits",
        requestId: "tile",
        scroll: true,
        marks: [
          {
            file: "src/billing/InvoiceTable.tsx",
            lines: [
              [42, 42],
              [57, 57],
            ],
          },
        ],
      });
      await flush();
      expect(scrolled).toEqual([$("table")]);
      // Only once per request: later refreshes (hot reload, late renders) leave the scroll alone.
      const late = document.createElement("div");
      late.setAttribute("data-inspa-src", "src/billing/InvoiceTable.tsx:57:3");
      document.getElementById("app")!.append(late);
      await vi.waitFor(() => expect(overlay.edited).toContain(late), { timeout: 5000, interval: 10 });
      expect(scrolled).toEqual([$("table")]);

      // An edit that isn't on the page yet is scrolled to when it appears.
      send({ type: "inspa:mark-edits", requestId: "wait", scroll: true, marks: [{ file: "src/late/Late.tsx", lines: [[3, 3]] }] });
      await flush();
      expect(scrolled).toHaveLength(1);
      const later = document.createElement("div");
      later.setAttribute("data-inspa-src", "src/late/Late.tsx:3:1");
      document.getElementById("app")!.append(later);
      await vi.waitFor(() => expect(scrolled).toEqual([$("table"), later]), { timeout: 5000, interval: 10 });
    } finally {
      Element.prototype.scrollIntoView = orig;
    }
  });

  it("does not send edits to an opaque origin", () => {
    send({ type: "inspa:mark-edits", requestId: "x", marks: [{ file: "src/billing/InvoiceTable.tsx", lines: [[42, 42]] }] }, "null");
    expect(messages.map((m) => m.msg.type)).toEqual(["inspa:ready"]);
  });

  it("inspa:watch-view posts inspa:view to the watcher when the scroll changes, until turned off", async () => {
    send({ type: "inspa:watch-view", on: true });
    await flush();
    const views = () => messages.filter((m) => m.msg.type === "inspa:view");
    expect(views()).toHaveLength(1);
    expect(views()[0]!.origin).toBe("http://localhost:4400");
    Object.defineProperty(window, "scrollY", { configurable: true, get: () => 320 });
    try {
      window.dispatchEvent(new Event("scroll"));
      await flush();
      expect(views()).toHaveLength(2);
      expect(views()[1]!.msg).toMatchObject({ scrollY: 320 });
      // Nothing changed: nothing posted.
      window.dispatchEvent(new Event("scroll"));
      await flush();
      expect(views()).toHaveLength(2);
      send({ type: "inspa:watch-view", on: false });
      Object.defineProperty(window, "scrollY", { configurable: true, get: () => 10 });
      window.dispatchEvent(new Event("scroll"));
      await flush();
      expect(views()).toHaveLength(2);
    } finally {
      delete (window as unknown as { scrollY?: number }).scrollY;
    }
  });
});
