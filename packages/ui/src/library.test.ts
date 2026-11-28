import { describe, expect, it } from "vitest";
import type { CatalogCallSite, CatalogComponent } from "./components.js";
import {
  controlValue,
  initialProps,
  LIBRARY_MESSAGE,
  libraryComponents,
  libraryMatch,
  libraryUrl,
  parseRender,
  placeholderText,
  tokenRows,
  variantControls,
} from "./library.js";

const site = (props: Array<[string, string, boolean?]>): CatalogCallSite => ({
  tag: "X",
  file: "src/Page.tsx",
  line: 1,
  column: 1,
  src: `src/Page.tsx:${Math.random()}`,
  props: props.map(([name, value, literal = true]) => ({ name, value, literal })),
  spreads: [],
  text: "<X>",
});

const BUTTON = {
  props: [
    { name: "variant", type: '"primary" | "secondary"', optional: true, values: ["primary", "secondary"], default: "primary" },
    { name: "disabled", type: "boolean", optional: true },
    { name: "loading", type: "true | false", optional: true, values: ["true", "false"] },
    { name: "onClick", type: "() => void", optional: true },
    { name: "children", type: "ReactNode", optional: true },
    { name: "type", type: "", optional: true, default: "button", inherited: true },
  ],
};

describe("variant extraction from props (#338)", () => {
  it("turns union-typed props into choices and booleans into toggles, skipping content, handlers and inherited props", () => {
    expect(variantControls(BUTTON)).toEqual([
      { name: "variant", kind: "choice", values: ["primary", "secondary"], default: "primary", optional: true, from: "type" },
      { name: "disabled", kind: "boolean", values: [], optional: true, from: "type" },
      { name: "loading", kind: "boolean", values: [], optional: true, from: "type" },
    ]);
  });

  it("uses call-site literals as choices when a string prop declares no union", () => {
    const c = { props: [{ name: "tone", type: "string", optional: true }, { name: "label", type: "string", optional: false }] };
    const sites = [site([["tone", "info"], ["label", "A"]]), site([["tone", "warn"]]), site([["tone", "{x}", false]]), site([["tone", "info"]])];
    expect(variantControls(c, sites)).toEqual([{ name: "tone", kind: "choice", values: ["info", "warn"], optional: true, from: "uses" }]);
  });

  it("the demo's StatusPill (imported union) and StateMessage (required title) get renderable starting props", () => {
    const pill = { props: [{ name: "status", type: "InvoiceStatus", optional: false, values: ["Paid", "Pending", "Overdue"] }] };
    expect(variantControls(pill)[0]).toMatchObject({ name: "status", kind: "choice", values: ["Paid", "Pending", "Overdue"] });
    expect(initialProps(pill)).toEqual({ status: "Paid" });
    const msg = {
      props: [
        { name: "title", type: "string", optional: false },
        { name: "description", type: "string", optional: true },
        { name: "tone", type: '"neutral" | "danger"', optional: true, values: ["neutral", "danger"], default: "neutral" },
        { name: "action", type: "ReactNode", optional: true },
        { name: "count", type: "number", optional: false },
      ],
    };
    expect(initialProps(msg)).toEqual({ title: "Title", tone: "neutral", count: 1 });
    expect(initialProps(msg, [site([["title", "No invoices yet"], ["count", "3"]])])).toEqual({ title: "No invoices yet", tone: "neutral", count: 3 });
    expect(initialProps(BUTTON)).toEqual({ variant: "primary" });
  });

  it("shows defaults in controls when nothing is set", () => {
    const [variant, disabled] = variantControls(BUTTON);
    expect(controlValue(variant!, {})).toBe("primary");
    expect(controlValue(variant!, { variant: "secondary" })).toBe("secondary");
    expect(controlValue(disabled!, {})).toBe(false);
    expect(controlValue(disabled!, { disabled: true })).toBe(true);
    expect(placeholderText("emptyLabel")).toBe("Empty label");
  });
});

describe("library discovery and renders (#338)", () => {
  const c = (name: string, shared: boolean, uses: number, file = `src/${name}.tsx`) => ({ name, shared, uses, file }) as CatalogComponent;

  it("lists shared components, then others used in two or more places", () => {
    const { shared, reused } = libraryComponents([c("Button", true, 4), c("Card", true, 0), c("Header", false, 1), c("Row", false, 3)]);
    expect(shared.map((x) => x.name)).toEqual(["Button", "Card"]);
    expect(reused.map((x) => x.name)).toEqual(["Row"]);
  });

  it("builds the single-render URL on the app's origin", () => {
    const u = new URL(libraryUrl("http://localhost:5173/billing?x=1", { name: "Button", file: "src/components/Button.tsx" }, { variant: "secondary" }, "hover")!);
    expect(u.origin + u.pathname).toBe("http://localhost:5173/__inspa/component");
    expect(Object.fromEntries(u.searchParams)).toEqual({
      name: "Button",
      file: "src/components/Button.tsx",
      single: "1",
      props: '{"variant":"secondary"}',
      state: "hover",
    });
    expect(libraryUrl(null, { name: "B", file: "b.tsx" }, {}, null)).toBeNull();
    expect(libraryUrl("nope", { name: "B", file: "b.tsx" }, {}, null)).toBeNull();
  });

  it("matches a selected element to its library entry by component and file", () => {
    const list = [c("Button", true, 4, "src/components/Button.tsx"), c("Button", false, 1, "src/legacy/Button.tsx")];
    expect(libraryMatch({ src: "src/legacy/Button.tsx:5:3", component: "Button" }, list)?.file).toBe("src/legacy/Button.tsx");
    expect(libraryMatch({ src: "src/x.tsx:5:3", component: "Button" }, list)?.file).toBe("src/components/Button.tsx");
    expect(libraryMatch({ src: "src/x.tsx:5:3", component: "Nope" }, list)).toBeUndefined();
    expect(libraryMatch(null, list)).toBeUndefined();
  });

  it("parses the render's message and ignores anything else", () => {
    expect(parseRender({ type: "inspa:ready" })).toBeNull();
    expect(parseRender(null)).toBeNull();
    expect(
      parseRender({ type: LIBRARY_MESSAGE, ok: true, tokens: [{ name: "--a", prop: "color", selector: ".x", extra: 1 }, { name: 2 }] }),
    ).toEqual({ ok: true, tokens: [{ name: "--a", prop: "color", selector: ".x" }] });
    expect(parseRender({ type: LIBRARY_MESSAGE, ok: false, error: "boom" })).toEqual({ ok: false, error: "boom", tokens: [] });
  });

  it("lists the tokens the render applies first, then the rest of the source's, with values", () => {
    const rows = tokenRows(
      ["--color-accent", "--color-surface", "--color-surface-muted", "--space-2"],
      [
        { name: "--space-2", prop: "padding", selector: ".btn" },
        { name: "--color-surface-muted", prop: "background", selector: '.btn--secondary[data-inspa-force~="hover"]' },
        { name: "--space-2", prop: "gap", selector: ".btn" },
      ],
      [
        { name: "--color-surface-muted", value: "#f3f4f6", file: "tokens.css" },
        { name: "--space-2", value: "8px", file: "tokens.css" },
      ],
    );
    expect(rows.map((r) => [r.name, r.inRender, r.props, r.kind, r.value])).toEqual([
      ["--space-2", true, ["padding", "gap"], "spacing", "8px"],
      ["--color-surface-muted", true, ["background"], "color", "#f3f4f6"],
      ["--color-accent", false, [], "other", undefined],
      ["--color-surface", false, [], "other", undefined],
    ]);
  });
});
