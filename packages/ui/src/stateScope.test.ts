import { describe, expect, it } from "vitest";
import { designPrompt, type PendingGroup } from "./design.js";
import { editStateOf, localSelector, stateRuleLine, stateTarget } from "./stateScope.js";

const FILE = "src/components/Button.css";

describe("stateTarget (#453)", () => {
  it("is the element's own last rule for the state, when there is one", () => {
    const rules = [
      { selector: ".btn:hover", file: FILE },
      { selector: ".btn--secondary:hover", file: FILE },
      { selector: ".card:hover .title", file: "src/Card.css", inside: true as const },
    ];
    expect(stateTarget("hover", rules, { selector: ".btn--secondary", file: FILE })).toEqual({ kind: "existing", selector: ".btn--secondary:hover", file: FILE });
  });

  it("is a new rule beside the resting class rule when the state has none", () => {
    expect(stateTarget("disabled", [], { selector: ".btn--secondary", file: FILE })).toEqual({
      kind: "new",
      selector: ".btn--secondary:disabled",
      file: FILE,
      base: ".btn--secondary",
    });
    expect(stateTarget("focus-visible", [], { selector: ".btn", file: FILE })).toMatchObject({ selector: ".btn:focus-visible" });
    expect(stateTarget("expanded", undefined, { selector: ".menu", file: "src/Menu.css" })).toMatchObject({ selector: '.menu[aria-expanded="true"]' });
  });

  it("is inline when the overlay found no rule at all, unknown when it hasn't said", () => {
    expect(stateTarget("hover", [], null)).toEqual({ kind: "inline" });
    expect(stateTarget("hover", [], undefined)).toEqual({ kind: "unknown" });
    expect(stateTarget("hover", undefined, null)).toEqual({ kind: "unknown" });
  });

  it("un-hashes CSS module classes to the names the module file declares", () => {
    expect(stateTarget("hover", [], { selector: "._btn_1x2y3_4", file: "src/Button.module.css" })).toMatchObject({
      selector: ".btn:hover",
      base: ".btn",
    });
    expect(localSelector(".Button-module__primary-btn___x1Y2z:hover", "src/Button.module.css")).toBe(".primary-btn:hover");
    expect(localSelector("._btn_1x2y3_4", "src/Button.css")).toBe("._btn_1x2y3_4"); // not a module
    expect(localSelector(".btn--secondary", "src/Button.module.css")).toBe(".btn--secondary");
  });
});

describe("editStateOf (#453)", () => {
  const existing = { kind: "existing" as const, selector: ".a:hover" };
  it("is the forced state in state scope, else the rest", () => {
    expect(editStateOf("hover", "state", existing)).toBe("hover");
    expect(editStateOf("hover", "rest", existing)).toBeNull();
    expect(editStateOf(null, "state", null)).toBeNull();
    expect(editStateOf("hover", "state", { kind: "inline" })).toBeNull();
    expect(editStateOf("hover", "state", { kind: "unknown" })).toBe("hover");
  });
});

describe("state rule lines in the design prompt (#453)", () => {
  it("names the rule to create", () => {
    expect(stateRuleLine(":disabled", "disabled", { kind: "new", selector: ".b:disabled", file: FILE, base: ".b" })).toBe(`- :disabled rule: .b:disabled in ${FILE}`);
    expect(stateRuleLine(":hover", "hover", { kind: "unknown" })).toContain("rule: none yet");
  });

  it("designPrompt uses the group's resting rule when the state has no rule", () => {
    const g: PendingGroup = {
      key: "src/a.tsx:1:1",
      src: "src/a.tsx:1:1",
      component: "Button",
      tag: "button",
      changes: [{ prop: "background-color", value: "var(--x)", token: "--x", state: "disabled" }],
    };
    const p = designPrompt([g], { rules: { [g.key]: { disabled: [] } }, bases: { [g.key]: { selector: ".btn--secondary", file: FILE } } });
    expect(p).toContain(`- :disabled rule: .btn--secondary:disabled in ${FILE}`);
    expect(p).toContain("add that rule next to the element's resting rule");
  });
});
