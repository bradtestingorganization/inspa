import { describe, expect, it } from "vitest";
import { FIELDS } from "./inspectorModel.js";
import { copyStyle, pasteChange, pasteLead, pastePlan, resolveValue, withSuggestion } from "./styleClipboard.js";

const TOKENS = [
  { name: "--color-accent", value: "#2b59ff", file: "t.css" },
  { name: "--color-surface", value: "#ffffff", file: "t.css" },
  { name: "--color-border", value: "#e1e3e8", file: "t.css" },
  { name: "--space-2", value: "8px", file: "t.css" },
  { name: "--space-3", value: "12px", file: "t.css" },
  { name: "--space-4", value: "16px", file: "t.css" },
  { name: "--radius-sm", value: "4px", file: "t.css" },
  { name: "--radius-md", value: "8px", file: "t.css" },
  { name: "--font-sans", value: "Inter, sans-serif", file: "t.css" },
  { name: "--font-weight-medium", value: "500", file: "t.css" },
];

const PRIMARY = {
  width: "120px",
  padding: "8px 16px",
  margin: "0px",
  display: "inline-block",
  "flex-direction": "row",
  "font-family": '"Inter", sans-serif',
  "font-weight": "500",
  "font-size": "14px",
  color: "rgb(255, 255, 255)",
  "background-color": "rgb(43, 89, 255)",
  border: "1px solid rgb(225, 227, 232)",
  "border-radius": "4px",
  "box-shadow": "none",
};

const SOURCE = { component: "PrimaryButton", label: "<PrimaryButton> src/App.tsx:12" };
const field = (prop: string) => FIELDS.find((f) => f.prop === prop)!;

describe("copyStyle (#306)", () => {
  it("keeps the token name for every value that matches a token", () => {
    const clip = copyStyle(PRIMARY, TOKENS, SOURCE);
    expect(clip.source).toBe("<PrimaryButton>");
    const by = Object.fromEntries(clip.entries.map((e) => [e.prop, e]));
    expect(by["background-color"]).toMatchObject({ value: "var(--color-accent)", token: "--color-accent", offSystem: null });
    expect(by.color).toMatchObject({ value: "var(--color-surface)", token: "--color-surface" });
    expect(by["border-radius"]).toMatchObject({ value: "var(--radius-sm)", token: "--radius-sm" });
    expect(by["font-family"]).toMatchObject({ value: "var(--font-sans)", token: "--font-sans" });
    expect(by["font-weight"]).toMatchObject({ token: "--font-weight-medium" });
    // A shorthand of tokens stays a shorthand; a border keeps its colour token.
    expect(by.padding).toMatchObject({ value: "var(--space-2) var(--space-4)", offSystem: null });
    expect(by.border).toMatchObject({ value: "1px solid var(--color-border)", offSystem: null });
    // Keywords are on-system without a token.
    expect(by.margin).toMatchObject({ value: "0px", offSystem: null });
    expect(by["box-shadow"]).toMatchObject({ value: "none", offSystem: null });
  });

  it("copies text-align, overflow and opacity, and Hide only from a hidden element (#404)", () => {
    const shown = copyStyle({ ...PRIMARY, "text-align": "center", overflow: "hidden", opacity: "0.5" }, TOKENS, SOURCE);
    const by = Object.fromEntries(shown.entries.map((e) => [e.prop, e]));
    expect(by["text-align"]).toMatchObject({ value: "center", offSystem: null });
    expect(by.overflow).toMatchObject({ value: "hidden", offSystem: null });
    expect(by.opacity).toMatchObject({ value: "0.5" });
    expect(by.opacity!.offSystem).not.toBeNull();
    expect(by.display).toBeUndefined();
    const hidden = copyStyle({ ...PRIMARY, display: "none" }, TOKENS, SOURCE);
    expect(hidden.entries.find((e) => e.prop === "display")).toMatchObject({ label: "Hide", value: "none", offSystem: null });
    const plan = pastePlan(hidden, [{ ...PRIMARY, display: "flex" }], TOKENS);
    expect(plan.find((i) => i.prop === "display")).toMatchObject({ value: "none", checked: true });
  });

  it("marks values no token matches as off-system, with the nearest token", () => {
    const clip = copyStyle(PRIMARY, TOKENS, SOURCE);
    const width = clip.entries.find((e) => e.prop === "width")!;
    expect(width.value).toBe("120px");
    expect(width.token).toBeUndefined();
    expect(width.offSystem).toEqual({ suggestion: "--space-4" });
    const size = clip.entries.find((e) => e.prop === "font-size")!;
    expect(size.offSystem).not.toBeNull();
  });

  it("leaves out flex-only fields when the source isn't a flex container", () => {
    expect(copyStyle(PRIMARY, TOKENS, SOURCE).entries.some((e) => e.prop === "flex-direction")).toBe(false);
    const flex = copyStyle({ ...PRIMARY, display: "flex" }, TOKENS, SOURCE);
    expect(flex.entries.find((e) => e.prop === "flex-direction")?.value).toBe("row");
  });

  it("of colour tokens with the same value, takes the one named for the property (#442)", () => {
    const twins = [
      { name: "--color-accent-contrast", value: "#ffffff", file: "t.css" },
      { name: "--color-surface", value: "#ffffff", file: "t.css" },
      { name: "--color-white-line", value: "#ffffff", file: "t.css" },
    ];
    const white = "rgb(255, 255, 255)";
    expect(resolveValue(field("background-color"), white, twins).value).toBe("var(--color-surface)");
    expect(resolveValue(field("color"), white, twins).value).toBe("var(--color-accent-contrast)");
    expect(resolveValue(field("border"), `1px solid ${white}`, twins).value).toBe("1px solid var(--color-white-line)");
    // No name fits: the first match, as before.
    const plain = [twins[0]!, { name: "--color-white", value: "#ffffff", file: "t.css" }];
    expect(resolveValue(field("background-color"), white, plain).value).toBe("var(--color-accent-contrast)");
  });

  it("reads an empty border as none", () => {
    expect(resolveValue(field("border"), "0px none rgb(0, 0, 0)", TOKENS).value).toBe("none");
  });
});

describe("pastePlan (#306)", () => {
  const clip = copyStyle(PRIMARY, TOKENS, SOURCE);

  it("skips fields the target already has, and starts off-system rows unticked", () => {
    const secondary = { ...PRIMARY, "background-color": "#ffffff", color: "rgb(43, 89, 255)", width: "96px" };
    const items = pastePlan(clip, [secondary], TOKENS);
    expect(items.map((i) => i.prop).sort()).toEqual(["background-color", "color", "width"]);
    expect(items.find((i) => i.prop === "background-color")).toMatchObject({ value: "var(--color-accent)", checked: true, targets: [0] });
    expect(items.find((i) => i.prop === "width")).toMatchObject({ checked: false, offSystem: { suggestion: "--space-4" } });
  });

  it("counts a value equal to the same token as already matching", () => {
    const items = pastePlan(clip, [{ ...PRIMARY, "background-color": "#2b59ff", padding: "8px 16px" }], TOKENS);
    expect(items).toEqual([]);
  });

  it("targets only the elements of a multi-selection that differ", () => {
    const a = { ...PRIMARY, "border-radius": "8px" };
    const b = { ...PRIMARY };
    const items = pastePlan(clip, [a, b, undefined], TOKENS);
    const radius = items.find((i) => i.prop === "border-radius")!;
    expect(radius.targets).toEqual([0, 2]);
  });

  it("turns rows into token changes, flags raw off-system ones, and can take the suggestion", () => {
    const items = pastePlan(clip, [{ ...PRIMARY, "background-color": "#fff", width: "80px" }], TOKENS);
    const bg = items.find((i) => i.prop === "background-color")!;
    expect(pasteChange(bg)).toEqual({ prop: "background-color", value: "var(--color-accent)", token: "--color-accent" });
    const width = items.find((i) => i.prop === "width")!;
    expect(pasteChange(width)).toEqual({ prop: "width", value: "120px", offSystem: true });
    const fixed = withSuggestion(width);
    expect(fixed).toMatchObject({ checked: true, offSystem: null, token: "--space-4" });
    expect(pasteChange(fixed)).toEqual({ prop: "width", value: "var(--space-4)", token: "--space-4" });
  });
});

describe("pasteLead", () => {
  it("names the source and target(s)", () => {
    expect(pasteLead("<A> a.tsx:1", ["<B> b.tsx:2"])).toBe("Paste style from <A> a.tsx:1 onto <B> b.tsx:2.");
    expect(pasteLead("<A>", ["<B>", "<C>"])).toBe("Paste style from <A> onto 2 elements (<B>, <C>).");
  });
});
