import { describe, expect, it } from "vitest";
import { applyStateRule, restSelector, setDeclarations, stateSelector } from "./state-rules.js";

const BUTTON = `.btn {
  padding: var(--space-2);
}

.btn--secondary {
  background: var(--color-surface);
  color: var(--color-ink);
}

.btn--secondary:hover {
  background: var(--color-surface-muted);
}

.btn:focus-visible {
  outline: 2px solid var(--color-accent);
}
`;

describe("stateSelector / restSelector (#453)", () => {
  it("writes each state as CSS does", () => {
    expect(stateSelector(".btn--secondary", "hover")).toBe(".btn--secondary:hover");
    expect(stateSelector(".btn", "focus-visible")).toBe(".btn:focus-visible");
    expect(stateSelector(".btn", "disabled")).toBe(".btn:disabled");
    expect(stateSelector(".menu", "expanded")).toBe('.menu[aria-expanded="true"]');
    expect(stateSelector(".a, .b", "hover")).toBe(".a:hover, .b:hover");
  });

  it("finds the resting selector of a state selector", () => {
    expect(restSelector(".btn--secondary:hover")).toBe(".btn--secondary");
    expect(restSelector(".btn:focus-visible")).toBe(".btn");
    expect(restSelector('.menu[aria-expanded="true"]')).toBe(".menu");
    expect(restSelector(".btn")).toBeNull();
  });
});

describe("applyStateRule (#453)", () => {
  it("creates a missing state rule right after the element's rules, not at the end", () => {
    const out = applyStateRule(BUTTON, ".btn--secondary:disabled", [
      ["background-color", "var(--color-surface-muted)"],
      ["opacity", "0.5"],
    ]);
    expect(out).toBe(
      BUTTON.replace(
        ".btn--secondary:hover {\n  background: var(--color-surface-muted);\n}\n",
        ".btn--secondary:hover {\n  background: var(--color-surface-muted);\n}\n\n" +
          ".btn--secondary:disabled {\n  background-color: var(--color-surface-muted);\n  opacity: 0.5;\n}\n",
      ),
    );
  });

  it("extends an existing state rule with a new property", () => {
    const out = applyStateRule(BUTTON, ".btn--secondary:hover", [["color", "var(--color-accent)"]]);
    expect(out).toContain(".btn--secondary:hover {\n  background: var(--color-surface-muted);\n  color: var(--color-accent);\n}");
    expect(out).toContain(".btn--secondary {\n  background: var(--color-surface);\n  color: var(--color-ink);\n}"); // rest unchanged
  });

  it("overrides an existing declaration (background-color replaces the background shorthand)", () => {
    const out = applyStateRule(BUTTON, ".btn--secondary:hover", [["background-color", "var(--color-success)"]]);
    expect(out).toContain(".btn--secondary:hover {\n  background: var(--color-success);\n}");
    expect(out.match(/var\(--color-surface-muted\)/g)).toBeNull();
    expect(out).toContain(".btn--secondary {\n  background: var(--color-surface);");
  });

  it("edits :focus-visible on its own rule", () => {
    const out = applyStateRule(BUTTON, ".btn:focus-visible", [
      ["outline", "2px solid var(--color-success)"],
      ["outline-offset", "var(--space-1)"],
    ]);
    expect(out).toContain(".btn:focus-visible {\n  outline: 2px solid var(--color-success);\n  outline-offset: var(--space-1);\n}");
  });

  it("creates :focus-visible after the resting rule when the file has no state rules for it", () => {
    const css = ".card {\n  padding: 0;\n}\n\n.title {\n  margin: 0;\n}\n";
    expect(applyStateRule(css, ".card:focus-visible", [["outline", "none"]])).toBe(
      ".card {\n  padding: 0;\n}\n\n.card:focus-visible {\n  outline: none;\n}\n\n.title {\n  margin: 0;\n}\n",
    );
  });

  it("ignores rules inside @media and appends when the selector has no resting rule", () => {
    const css = "@media (max-width: 640px) {\n  .x:hover {\n    color: red;\n  }\n}\n";
    expect(applyStateRule(css, ".x:hover", [["color", "blue"]])).toBe(css.trimEnd() + "\n\n.x:hover {\n  color: blue;\n}\n");
  });

  it("finds the rule in a selector list and in a one-line rule", () => {
    const css = ".a:hover, .b:hover { color: red; }\n";
    expect(
      applyStateRule(css, ".b:hover", [
        ["color", "var(--c)"],
        ["gap", "0"],
      ]),
    ).toBe(".a:hover, .b:hover { color: var(--c); gap: 0; }\n");
  });
});

describe("setDeclarations", () => {
  it("adds a missing semicolon before appending", () => {
    expect(setDeclarations("\n  color: red\n", [["gap", "0"]])).toBe("\n  color: red;\n  gap: 0;\n");
  });
});
