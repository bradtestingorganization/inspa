// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseCheckMarks, resolveCheckMarks } from "../src/overlay/check.js";
import { ACCENT, AUDIT_SETTLE_MS, CHECK_WARN, installOverlay, OVERLAY_ATTRIBUTE, PREVIEW_ATTRIBUTE, type OverlayHandle } from "../src/overlay/client.js";
import { MAX_CHECK_MARKS, PROTOCOL_VERSION, type AuditMessage, type CheckMark, type OverlayToUiMessage } from "../src/overlay/protocol.js";

const $ = (id: string) => document.getElementById(id)!;

const PAGE = `
  <main id="main" data-inspa-src="src/App.tsx:3:5" data-inspa-component="App">
    <h1 id="title" data-inspa-src="src/App.tsx:4:7" data-inspa-component="App" style="padding-top: 13px; color: rgb(18, 52, 86)">Invoices</h1>
    <table><tbody>
      <tr><td id="td1" data-inspa-src="src/Table.tsx:9:11" data-inspa-component="Table" style="padding-left: 10px">a</td></tr>
      <tr><td id="td2" data-inspa-src="src/Table.tsx:9:11" data-inspa-component="Table" style="padding-left: 10px">b</td></tr>
      <tr><td id="td3" data-inspa-src="src/Table.tsx:9:11" data-inspa-component="Table" style="padding-left: 8px">on the scale</td></tr>
    </tbody></table>
    <div style="display: none"><p id="gone" data-inspa-src="src/Table.tsx:9:11" style="padding-left: 10px">x</p></div>
  </main>`;

const TITLE_PAD: CheckMark = { id: "spacing|src/App.tsx:4:7|padding-top", src: "src/App.tsx:4:7", prop: "padding-top", from: "13px", label: "13px → space-3", fix: { prop: "padding-top", value: "var(--space-3)" } };
const TITLE_COLOR: CheckMark = { id: "color|src/App.tsx:4:7|color", src: "src/App.tsx:4:7", prop: "color", from: "rgb(18, 52, 86)", label: "#123456 → color-text", fix: { prop: "color", value: "var(--color-text)" } };
const CELL_PAD: CheckMark = { id: "spacing|src/Table.tsx:9:11|padding-left", src: "src/Table.tsx:9:11", prop: "padding-left", from: "10px", label: "10px → space-2", fix: { prop: "padding-left", value: "var(--space-2)" } };

describe("check marks (#1376)", () => {
  beforeEach(() => {
    document.body.innerHTML = PAGE;
  });

  it("keeps well-formed marks only: known property, a var(--token) fix, one per id, capped", () => {
    expect(parseCheckMarks(null)).toEqual([]);
    expect(parseCheckMarks("nope")).toEqual([]);
    const parsed = parseCheckMarks([
      TITLE_PAD,
      TITLE_PAD, // same id twice
      { ...CELL_PAD, id: "x", prop: "width" }, // not an audited property
      { ...CELL_PAD, id: "y", fix: { prop: "padding-left", value: "0; } body { display: none" } }, // not a token
      { ...CELL_PAD, id: "z", fix: { prop: "position", value: "var(--space-2)" } }, // not a property a fix may set
      null,
      { id: "w" },
    ]);
    expect(parsed.map((m) => [m.id, !!m.fix])).toEqual([
      [TITLE_PAD.id, true],
      ["y", false],
      ["z", false],
    ]);
    const many = Array.from({ length: MAX_CHECK_MARKS + 20 }, (_, i) => ({ ...CELL_PAD, id: `m${i}` }));
    expect(parseCheckMarks(many)).toHaveLength(MAX_CHECK_MARKS);
  });

  it("finds the rendered elements that have the value: not the on-scale instance, not the hidden one", () => {
    const [title, cells] = resolveCheckMarks(document, window, [TITLE_PAD, CELL_PAD]);
    expect(title!.els.map((e) => e.id)).toEqual(["title"]);
    expect(cells!.els.map((e) => e.id)).toEqual(["td1", "td2"]);
  });
});

describe("inspa:check-marks on the page (#1376)", () => {
  let overlay: OverlayHandle;
  let messages: OverlayToUiMessage[];
  const fromParent = (data: unknown) => window.dispatchEvent(new MessageEvent("message", { data, source: window.parent }));
  const marks = (list: CheckMark[] | null) => fromParent({ type: "inspa:check-marks", version: PROTOCOL_VERSION, marks: list });
  const boxes = () => Array.from(document.querySelectorAll<HTMLElement>(`[${OVERLAY_ATTRIBUTE}="check"]`));
  const tags = () => Array.from(document.querySelectorAll<HTMLElement>(`[${OVERLAY_ATTRIBUTE}="check-tag"]`));
  const tag = (id: string) => tags().find((t) => t.getAttribute("data-check-id") === id)!;
  const previewSheet = () => document.querySelector(`style[${OVERLAY_ATTRIBUTE}="preview"]`)?.textContent ?? "";
  const of = <T extends OverlayToUiMessage["type"]>(type: T) => messages.filter((m): m is Extract<OverlayToUiMessage, { type: T }> => m.type === type);

  beforeEach(() => {
    document.body.innerHTML = PAGE;
    messages = [];
    overlay = installOverlay({ post: (m) => messages.push(m), storage: null });
  });
  afterEach(() => {
    overlay.destroy();
  });

  it("outlines every element that has the value and tags the first: as many tags as findings", () => {
    marks([TITLE_PAD, TITLE_COLOR, CELL_PAD]);
    // One outline per element (the title has two findings, the table two off-scale cells).
    expect(boxes()).toHaveLength(3);
    expect(tags().map((t) => t.textContent)).toEqual(["13px → space-3", "#123456 → color-text", "10px → space-2"]);
    // Both of the title's tags sit in one row on the title.
    expect(tag(TITLE_PAD.id).parentElement).toBe(tag(TITLE_COLOR.id).parentElement);
    expect(overlay.selected).toBeNull();
  });

  it("draws in the warn colour: never the accent, never a gradient", () => {
    marks([TITLE_PAD, CELL_PAD]);
    // happy-dom keeps the colour as written; a browser reports it as rgb().
    const css = [...boxes(), ...tags()].map((el) => el.style.cssText.toLowerCase().replace(/rgb\(180,\s*83,\s*9\)/g, CHECK_WARN.toLowerCase())).join("\n");
    expect(css).toContain(CHECK_WARN.toLowerCase());
    expect(css).not.toContain(ACCENT.toLowerCase());
    expect(css).not.toMatch(/gradient/);
    expect(CHECK_WARN.toLowerCase()).not.toBe(ACCENT.toLowerCase());
  });

  it("pointing at a tag previews the fix on its elements and says so; leaving restores the page", () => {
    marks([TITLE_PAD, CELL_PAD]);
    tag(CELL_PAD.id).dispatchEvent(new MouseEvent("mouseenter"));
    expect(previewSheet()).toContain("padding-left: var(--space-2) !important;");
    const id = $("td1").getAttribute(PREVIEW_ATTRIBUTE);
    expect(id).toBeTruthy();
    expect($("td2").getAttribute(PREVIEW_ATTRIBUTE)).toBe(id);
    expect($("td3").hasAttribute(PREVIEW_ATTRIBUTE)).toBe(false); // already on the scale: left alone
    expect(of("inspa:check-hover").map((m) => m.id)).toEqual([CELL_PAD.id]);

    tag(CELL_PAD.id).dispatchEvent(new MouseEvent("mouseleave"));
    expect(previewSheet()).toBe("");
    expect($("td1").hasAttribute(PREVIEW_ATTRIBUTE)).toBe(false);
    expect($("td2").hasAttribute(PREVIEW_ATTRIBUTE)).toBe(false);
    expect(of("inspa:check-hover").map((m) => m.id)).toEqual([CELL_PAD.id, null]);
  });

  it("previews a longhand the Inspector has no field for, and the UI can ask for a preview too", () => {
    marks([TITLE_PAD]);
    fromParent({ type: "inspa:check-hover", version: PROTOCOL_VERSION, id: TITLE_PAD.id });
    expect(previewSheet()).toContain("padding-top: var(--space-3) !important;");
    expect(of("inspa:check-hover")).toHaveLength(0); // the UI asked: nothing to tell it
    fromParent({ type: "inspa:check-hover", version: PROTOCOL_VERSION, id: null });
    expect(previewSheet()).toBe("");
  });

  it("gives the Inspector's pending preview back when the pointer leaves", () => {
    fromParent({ type: "inspa:style-preview", version: PROTOCOL_VERSION, src: "src/App.tsx:4:7", component: "App", tag: "h1", changes: [{ prop: "opacity", value: "0.5" }] });
    expect(previewSheet()).toContain("opacity: 0.5 !important;");
    marks([TITLE_PAD]);
    tag(TITLE_PAD.id).dispatchEvent(new MouseEvent("mouseenter"));
    expect(previewSheet()).toContain("padding-top: var(--space-3) !important;");
    expect(previewSheet()).not.toContain("opacity");
    tag(TITLE_PAD.id).dispatchEvent(new MouseEvent("mouseleave"));
    expect(previewSheet()).toContain("opacity: 0.5 !important;");
    expect(previewSheet()).not.toContain("padding-top");
    expect($("title").hasAttribute(PREVIEW_ATTRIBUTE)).toBe(true);
  });

  it("clicking a tag asks the UI to apply the fix; the app never sees the click and nothing is selected", () => {
    const seen: string[] = [];
    document.body.addEventListener("click", () => seen.push("click"));
    document.body.addEventListener("mousedown", () => seen.push("mousedown"));
    fromParent({ type: "inspa:mode", version: PROTOCOL_VERSION, on: true, mode: "edit" });
    marks([TITLE_PAD]);
    const t = tag(TITLE_PAD.id);
    t.dispatchEvent(new MouseEvent("mouseenter"));
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    t.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true); // focus stays in the UI: its popover does not close
    t.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(of("inspa:check-apply").map((m) => m.id)).toEqual([TITLE_PAD.id]);
    expect(seen).toEqual([]);
    expect(overlay.selected).toBeNull();
    expect(previewSheet()).toBe(""); // the page shows its real styles until the write lands
  });

  it("a mark without a fix is drawn but its tag does nothing", () => {
    const { fix: _fix, ...bare } = TITLE_PAD;
    marks([bare]);
    const t = tag(bare.id);
    t.dispatchEvent(new MouseEvent("mouseenter"));
    expect(previewSheet()).toBe("");
    t.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(of("inspa:check-apply")).toHaveLength(0);
  });

  it("removes every outline, tag and preview when the marks are cleared, and when new marks arrive mid-hover", () => {
    marks([TITLE_PAD, CELL_PAD]);
    tag(CELL_PAD.id).dispatchEvent(new MouseEvent("mouseenter"));
    marks([TITLE_PAD]); // the cell's finding is gone (fixed, or marked as intentional)
    expect(previewSheet()).toBe("");
    expect($("td1").hasAttribute(PREVIEW_ATTRIBUTE)).toBe(false);
    expect(tags().map((t) => t.getAttribute("data-check-id"))).toEqual([TITLE_PAD.id]);
    expect(boxes()).toHaveLength(1);
    marks(null);
    expect(boxes()).toHaveLength(0);
    expect(tags()).toHaveLength(0);
    expect(document.querySelectorAll(`[${OVERLAY_ATTRIBUTE}="check-tags"]`)).toHaveLength(0);
  });

  it("holds the page audit while a fix is previewed, and sends it once the page shows its own styles", async () => {
    const audits = () => messages.filter((m): m is AuditMessage => m.type === "inspa:audit");
    fromParent({ type: "inspa:get-audit", version: PROTOCOL_VERSION, on: true });
    expect(audits()).toHaveLength(1);
    marks([TITLE_PAD]);
    tag(TITLE_PAD.id).dispatchEvent(new MouseEvent("mouseenter"));
    $("td3").style.paddingLeft = "9px"; // something else on the page changes meanwhile
    await new Promise((r) => setTimeout(r, AUDIT_SETTLE_MS + 80));
    expect(audits()).toHaveLength(1);
    tag(TITLE_PAD.id).dispatchEvent(new MouseEvent("mouseleave"));
    await vi.waitFor(() => expect(audits()).toHaveLength(2), { timeout: 5000, interval: 20 });
    expect(audits()[1]!.elements.find((e) => e.src === "src/App.tsx:4:7")?.values["padding-top"]).toBe("13px");
  });

  it("re-runs the audit when only an element's source location changes (a line was added above it)", async () => {
    const audits = () => messages.filter((m): m is AuditMessage => m.type === "inspa:audit");
    fromParent({ type: "inspa:get-audit", version: PROTOCOL_VERSION, on: true });
    $("title").setAttribute("data-inspa-src", "src/App.tsx:5:7");
    await vi.waitFor(() => expect(audits()).toHaveLength(2), { timeout: 5000, interval: 20 });
    expect(audits()[1]!.elements.some((e) => e.src === "src/App.tsx:5:7")).toBe(true);
  });
});
