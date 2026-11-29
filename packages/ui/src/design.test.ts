import { describe, expect, it } from "vitest";
import {
  addReorderPreview,
  addStyle,
  addStylePreview,
  designHeadline,
  designPrompt,
  designSelection,
  listMovePrompt,
  moveNeedsAgent,
  moveRequest,
  pendingCount,
  pendingLabels,
  removeStyle,
} from "./design.js";
import { PROTOCOL_VERSION, type ReorderPreviewMessage, type StylePreviewMessage } from "./protocol.js";

const button = { src: "src/components/Button.tsx:9:10", usage: "src/billing/InvoicesPage.tsx:33:13", component: "Button", tag: "button" };

function style(changes: StylePreviewMessage["changes"], t = button): StylePreviewMessage {
  return { type: "inspa:style-preview", version: PROTOCOL_VERSION, ...t, changes };
}

describe("designHeadline (#187)", () => {
  const h1 = { src: "src/App.tsx:6:3", component: "", tag: "h1" };
  const space3 = { prop: "padding", value: "var(--space-3)", token: "--space-3" };

  it("reads one change as a short line with no file", () => {
    const g = addStyle([], button, [space3]);
    expect(designHeadline(designPrompt(g))).toEqual({ text: "Padding to space-3 on Button" });
  });

  it("names the props of several changes, and how many other elements", () => {
    let g = addStyle([], button, [space3, { prop: "color", value: "#123456" }]);
    expect(designHeadline(designPrompt(g))?.text).toBe("Padding and color on Button");
    g = addStyle(g, h1, [{ prop: "width", value: "181px", offSystem: true }]);
    expect(designHeadline(designPrompt(g))?.text).toBe("Padding, color and width on Button and 1 more");
    g = addStyle(g, h1, [{ prop: "margin", value: "0" }]);
    expect(designHeadline(designPrompt(g))?.text).toBe("Padding, color and 2 more on Button and 1 more");
  });

  it("keeps a state, skips the state's rule line, and reads the component scope and a move", () => {
    const hover = addStyle([], button, [{ prop: "color", value: "var(--x)", state: "hover" }]);
    const text = designPrompt(hover, { rules: { [hover[0]!.key]: { hover: [{ selector: ".btn:hover", file: "src/Button.css" }] } } });
    expect(text).toContain("- :hover rule: .btn:hover in src/Button.css");
    expect(designHeadline(text)?.text).toBe("Hover color to x on Button");
    const g = addStyle([], button, [space3]);
    expect(designHeadline(designPrompt(g, { component: { key: g[0]!.key, uses: 3 } }))?.text).toBe("Padding to space-3 on Button");
    const moved = addReorderPreview([], {
      type: "inspa:reorder-preview",
      version: PROTOCOL_VERSION,
      ...button,
      beforeSrc: "src/billing/InvoicesPage.tsx:31:13",
      siblingComponent: "Button",
    });
    expect(designHeadline(designPrompt(moved))?.text).toBe("Moved Button");
  });

  it("keeps the prompt's own first line as the lead, and is null for any other prompt", () => {
    const g = addStyle([], button, [space3]);
    expect(designHeadline(designPrompt(g, { lead: "Paste style from Card onto Button." }))).toEqual({
      lead: "Paste style from Card onto Button.",
      text: "Padding to space-3 on Button",
    });
    expect(designHeadline("Make the header calmer")).toBeNull();
  });
});

describe("pending design changes (#190)", () => {
  it("collects changes per element; a later value for the same prop replaces the earlier one", () => {
    let g = addStylePreview([], style([{ prop: "padding-left", value: "var(--space-4)", token: "--space-4" }]));
    g = addStylePreview(g, style([{ prop: "width", value: "180px" }]));
    g = addStylePreview(g, style([{ prop: "padding-left", value: "var(--space-5)", token: "--space-5" }]));
    expect(g).toHaveLength(1);
    expect(g[0]!.changes.map((c) => `${c.prop}=${c.value}`)).toEqual(["width=180px", "padding-left=var(--space-5)"]);
    expect(pendingCount(g)).toBe(2);
  });

  it("a shorthand replaces its sides", () => {
    let g = addStyle([], button, [{ prop: "padding-left", value: "0" }, { prop: "padding-top", value: "0" }, { prop: "margin-left", value: "0" }]);
    g = addStyle(g, button, [{ prop: "padding", value: "var(--space-2)", token: "--space-2" }]);
    expect(g[0]!.changes.map((c) => c.prop)).toEqual(["margin-left", "padding"]);
  });

  it("keeps the latest move per element", () => {
    const move = (over: Partial<ReorderPreviewMessage>): ReorderPreviewMessage => ({
      type: "inspa:reorder-preview",
      version: PROTOCOL_VERSION,
      ...button,
      siblingComponent: "Button",
      ...over,
    });
    let g = addReorderPreview([], move({ beforeSrc: "src/billing/InvoicesPage.tsx:31:13" }));
    g = addReorderPreview(g, move({ afterSrc: "src/billing/InvoicesPage.tsx:35:13" }));
    expect(g[0]!.move).toEqual({ afterSrc: "src/billing/InvoicesPage.tsx:35:13", siblingComponent: "Button" });
    expect(pendingCount(g)).toBe(1);
    expect(addReorderPreview([], move({}))).toEqual([]);
  });

  it("writes one structured instruction: call site, token values, off-system and move", () => {
    let g = addStylePreview([], style([{ prop: "padding-left", value: "var(--space-5)", token: "--space-5" }, { prop: "width", value: "181px", offSystem: true }]));
    g = addReorderPreview(g, {
      type: "inspa:reorder-preview",
      version: PROTOCOL_VERSION,
      ...button,
      beforeSrc: "src/billing/InvoicesPage.tsx:31:13",
      siblingComponent: "Button",
    });
    const text = designPrompt(g);
    expect(text).toContain("<Button> at src/billing/InvoicesPage.tsx:33 (this instance only, at its call site):");
    expect(text).toContain("- padding-left: var(--space-5) (token --space-5)");
    expect(text).toContain("- width: 181px (off-system)");
    expect(text).toContain("- move <Button> (src/billing/InvoicesPage.tsx:33) before <Button> (src/billing/InvoicesPage.tsx:31)");
    expect(text).toContain("off-system are not on the spacing scale");
    expect(pendingLabels(g)).toEqual([
      {
        key: "src/components/Button.tsx:9:10|src/billing/InvoicesPage.tsx:33:13",
        element: "<Button> InvoicesPage.tsx:33",
        items: ["padding-left --space-5", "width 181px (off-system)", "before <Button> InvoicesPage.tsx:31"],
      },
    ]);
  });

  it("targets the first changed element, reusing the live selection when it matches", () => {
    const g = addStylePreview([], style([{ prop: "width", value: "180px" }]));
    const sel = designSelection(g, null)!;
    expect(sel).toMatchObject({ src: button.src, usage: button.usage, component: "Button", source: { file: "src/components/Button.tsx", line: 9 } });
    const live = { ...sel, props: { variant: "primary" } };
    expect(designSelection(g, live)).toBe(live);
    expect(designSelection([], live)).toBeNull();
  });

  it("removeStyle drops one property; an element left with nothing is removed (#189)", () => {
    let g = addStyle([], button, [{ prop: "padding", value: "var(--space-3)", token: "--space-3" }, { prop: "gap", value: "8px" }]);
    g = removeStyle(g, button, "padding");
    expect(g[0]!.changes.map((c) => c.prop)).toEqual(["gap"]);
    expect(removeStyle(g, button, "gap")).toEqual([]);
  });

  it("the component choice points that element's block at the definition (#189)", () => {
    const g = addStyle([], button, [{ prop: "padding", value: "var(--space-3)", token: "--space-3" }]);
    const text = designPrompt(g, { component: { key: g[0]!.key, uses: 4 } });
    expect(text).toContain("<Button> at src/components/Button.tsx:9 (the <Button> component itself, all 4 uses):");
    expect(text).not.toContain("this instance only");
  });
});

describe("state-specific changes (#265)", () => {
  it("keeps a state's change apart from the resting one, and names the rule to edit", () => {
    let g = addStyle([], button, [{ prop: "background-color", value: "var(--a)", token: "--a" }]);
    g = addStyle(g, button, [{ prop: "background-color", value: "var(--b)", token: "--b", state: "hover" }]);
    expect(g[0]!.changes).toHaveLength(2);
    g = addStyle(g, button, [{ prop: "background-color", value: "var(--c)", token: "--c", state: "hover" }]);
    expect(g[0]!.changes.map((c) => `${c.state ?? ""}${c.value}`)).toEqual(["var(--a)", "hovervar(--c)"]);
    const text = designPrompt(g, { rules: { [g[0]!.key]: { hover: [{ selector: ".btn:hover" }, { selector: ".btn--primary:hover", file: "src/components/Button.css" }] } } });
    expect(text).toContain("- background-color: var(--a) (token --a)");
    expect(text).toContain("- :hover background-color: var(--c) (token --c)");
    expect(text).toContain("- :hover rule: .btn--primary:hover in src/components/Button.css");
    expect(pendingLabels(g)[0]!.items).toEqual(["background-color --a", ":hover background-color --c"]);
    expect(removeStyle(g, button, "background-color", "hover")[0]!.changes).toEqual([{ prop: "background-color", value: "var(--a)", token: "--a" }]);
  });

  it("says when the state has no rule yet", () => {
    const g = addStyle([], button, [{ prop: "color", value: "var(--x)", state: "focus-visible" }]);
    expect(designPrompt(g)).toContain("- :focus-visible rule: none yet");
  });

  it("never names a rule where the element is only the ancestor (#368), and spells ARIA states as CSS", () => {
    const g = addStyle([], button, [{ prop: "color", value: "var(--x)", state: "expanded" }]);
    const inside = { selector: '.acc[aria-expanded="true"] .chevron', file: "src/A.css", inside: true as const };
    expect(designPrompt(g, { rules: { [g[0]!.key]: { expanded: [inside] } } })).toContain(
      '- :expanded rule: none yet (add a [aria-expanded="true"] style',
    );
    const own = { selector: '.acc[aria-expanded="true"]', file: "src/A.css" };
    expect(designPrompt(g, { rules: { [g[0]!.key]: { expanded: [own, inside] } } })).toContain(
      '- :expanded rule: .acc[aria-expanded="true"] in src/A.css',
    );
  });
});

describe("drag to reorder (#340)", () => {
  const msg = {
    type: "inspa:reorder-preview" as const,
    version: 1 as const,
    src: "src/ui/Button.tsx:9:10",
    usage: "src/Page.tsx:31:11",
    component: "Button",
    tag: "button",
    afterSrc: "src/Page.tsx:32:11",
    siblingComponent: "Button",
  };

  it("builds the move request from the call sites", () => {
    expect(moveRequest(msg)).toEqual({ src: "src/Page.tsx:31:11", target: "src/Page.tsx:32:11", where: "after" });
    expect(moveRequest({ ...msg, afterSrc: undefined, beforeSrc: "src/Page.tsx:30:11" })).toMatchObject({ where: "before" });
    expect(moveRequest({ ...msg, afterSrc: undefined })).toBeNull();
    // #1754: the page's tokens for both places go in place of the plain locations; one for another place does not.
    const tokens = { "src/Page.tsx:31:11": "src/Page.tsx:31:11#1111111111111111.2222222222222222", "src/Page.tsx:32:11": "src/Page.tsx:9:9#1111111111111111.3333333333333333" };
    expect(moveRequest({ ...msg, tokens })).toEqual({ src: tokens["src/Page.tsx:31:11"], target: "src/Page.tsx:32:11", where: "after" });
  });

  it("knows which refusals the agent can still do, and words the list prompt", () => {
    expect(["expression", "scope", "mixed", "cross-file"].every(moveNeedsAgent)).toBe(true);
    expect(["list", "unchanged", "not-found", "busy", undefined].some(moveNeedsAgent)).toBe(false);
    expect(listMovePrompt(msg)).toBe(
      "This <Button> is rendered from a list (.map). Reorder the list's data so this item comes after the item next to it.",
    );
  });
});
