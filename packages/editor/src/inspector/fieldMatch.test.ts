// IN-9 (master doc › E09 Inspector, #547): an off-token value names its nearest token under the field. V3-07 (1 Dec,
// Value resolution, state 7) words it "Nearest is space-3 12 px · Snap", with the token's name as people read it (no
// dashes), so the button is Snap (it was Match) and the field says which kind of value it holds.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Field, type FieldProps } from "./Field.js";
import { MIXED, type Token } from "./fieldModel.js";

const space: Token[] = [
  { name: "--space-2", value: "8px", px: 8 },
  { name: "--space-3", value: "12px", px: 12 },
];
const colour: Token[] = [
  { name: "--color-danger", value: "#b42318" },
  { name: "--color-ink", value: "#111827" },
];
const render = (p: Partial<FieldProps>) =>
  renderToStaticMarkup(createElement(Field, { label: "X", value: { raw: "9px" }, tokens: space, onMatch: () => undefined, testId: "f", ...p }));

describe("Field Match (IN-9)", () => {
  it("names the nearest token and offers Snap for an off-token length", () => {
    const html = render({});
    expect(html).toContain('data-testid="f-match"');
    expect(html).toContain('<span class="tk">space-2</span>');
    expect(html).toContain("Nearest is");
    expect(html).toContain('aria-label="Snap to space-2"');
    expect(html).toContain("v-f--warn");
    expect(html).toContain('data-off-token=""');
    expect(html).toContain('data-value-kind="raw"');
  });

  it("matches a colour by nearness", () => {
    const html = render({ value: { raw: "rgb(180, 30, 20)" }, tokens: colour });
    expect(html).toContain('<span class="tk">color-danger</span>');
  });

  it("shows a token as a chip without dashes, with its resolved value", () => {
    const html = render({ value: { token: space[1]! } });
    expect(html).toContain('data-value-kind="token"');
    expect(html).toContain('data-token="--space-3"');
    expect(html).toMatch(/class="ed-tok"[^>]*><span[^>]*>space-3<\/span>/);
    expect(html).toContain('<span class="u ed-res">12</span>');
    expect(html).not.toContain("--space-3<");
  });

  it("shows nothing on a token, Mixed, a field with no tokens, or without onMatch", () => {
    expect(render({ value: { token: space[1]! } })).not.toContain("f-match");
    expect(render({ value: MIXED })).not.toContain("f-match");
    expect(render({ tokens: [] })).not.toContain("f-match");
    const { onMatch: _none, ...rest } = { label: "X", value: { raw: "9px" } as const, tokens: space, testId: "f", onMatch: undefined };
    expect(renderToStaticMarkup(createElement(Field, rest))).not.toContain("f-match");
  });
});
