// How a field says its value: plain numbers, hex and words, and a token's name on its chip.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Field, type FieldProps } from "./Field.js";
import { MIXED, type Token } from "./fieldModel.js";

const space: Token[] = [{ name: "--space-3", value: "12px", px: 12 }];
const render = (p: Partial<FieldProps>) => renderToStaticMarkup(createElement(Field, { label: "X", value: { raw: "9px" }, tokens: space, testId: "f", ...p }));

describe("Field words", () => {
  it("a size has no px, a colour is hex, and nothing set is a word", () => {
    expect(render({})).toContain('value="9"');
    expect(render({ value: { raw: "rgb(180, 30, 20)" } })).toContain('value="#b41e14"');
    expect(render({ value: { raw: "rgba(0, 0, 0, 0)" } })).toContain('value="None"');
    expect(render({ value: { raw: "normal" } })).toContain('value="Auto"');
    expect(render({ value: MIXED })).toContain('placeholder="Mixed"');
  });

  it("a token is a chip without dashes, its size beside it, or the note in its place", () => {
    const html = render({ value: { token: space[0]! } });
    expect(html).toMatch(/class="ed-tok"[^>]*><span[^>]*>space-3<\/span>/);
    expect(html).toContain('<span class="u ed-res">12</span>');
    expect(render({ value: { token: space[0]! }, note: "100%" })).toContain('<span class="u ed-res">100%</span>');
  });
});
