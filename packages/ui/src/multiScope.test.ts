// Multi-select scope (#1368): the target builder for "These instances" / "Their components".
import { describe, expect, it } from "vitest";
import {
  componentsCount,
  componentsNote,
  componentsSummary,
  multiOptionsBlocked,
  multiScopeTarget,
  selectedComponents,
  targetFiles,
} from "./multiScope.js";
import { multiTarget, type Selection } from "./protocol.js";

const BUTTON = "src/components/Button.tsx:10:10";
const CARD = "src/components/Card.tsx:5:10";

function instance(component: string, src: string, usage: string): Selection {
  const [file, line, column] = src.split(":");
  return {
    src,
    source: { file: file!, line: Number(line), column: Number(column) },
    component,
    usage,
    tag: component.toLowerCase(),
    props: {},
    rect: { x: 0, y: 0, width: 1, height: 1 },
    label: `<${component}>`,
    text: "",
  };
}
function plain(src: string, tag = "h1"): Selection {
  const [file, line, column] = src.split(":");
  return { src, source: { file: file!, line: Number(line), column: Number(column) }, component: "InvoicesPage", tag, props: {}, rect: { x: 0, y: 0, width: 1, height: 1 }, label: `<${tag}>`, text: "" };
}

const exportBtn = instance("Button", BUTTON, "src/billing/InvoicesPage.tsx:32:13");
const newBtn = instance("Button", BUTTON, "src/billing/InvoicesPage.tsx:33:13");
const card = instance("Card", CARD, "src/billing/InvoicesPage.tsx:37:7");
const title = plain("src/layout/PageHeader.tsx:15:9");

describe("selectedComponents (#1368)", () => {
  it("lists each distinct shared component once, with how many of its instances are selected", () => {
    expect(selectedComponents([exportBtn, card, newBtn, title])).toEqual([
      { component: "Button", src: BUTTON, instances: 2 },
      { component: "Card", src: CARD, instances: 1 },
    ]);
    expect(selectedComponents([title])).toEqual([]);
  });

  it("the pill says how many components and, once counted, how many uses change", () => {
    const all = [exportBtn, newBtn, card, title];
    expect(componentsSummary(all, { Button: 4, Card: 2 })).toEqual({ components: 2, uses: 6, plain: 1 });
    expect(componentsCount(componentsSummary(all, { Button: 4, Card: 2 }))).toBe("2 components, 6 uses");
    // Still counting one of them: no number yet rather than a wrong one.
    expect(componentsCount(componentsSummary(all, { Button: 4 }))).toBe("2 components");
    expect(componentsCount(componentsSummary([exportBtn, newBtn], { Button: 1 }))).toBe("1 component, 1 use");
  });

  it("the note says what changes, in words", () => {
    expect(componentsNote([exportBtn, newBtn], { Button: 4 })).toBe("Changes <Button> once, in its own file: 4 uses in your app change.");
    expect(componentsNote([exportBtn, card, title], { Button: 4, Card: 2 })).toBe(
      "Changes <Button>, <Card> once each, in their own files: 6 uses in your app change. The 1 other element is changed in place.",
    );
    expect(componentsNote([exportBtn, newBtn])).toBe("Changes <Button> once, in its own file: every use of it changes.");
  });
});

describe("multiScopeTarget (#1368)", () => {
  it("These instances: every element at its own call site, as before", () => {
    const all = [exportBtn, newBtn];
    expect(multiScopeTarget(all, "instances")).toEqual(multiTarget(all));
    expect(multiScopeTarget(all, "instances")!.scope).toBe("instance");
  });

  it("Their components: two instances of one component are one edit of its definition", () => {
    const t = multiScopeTarget([exportBtn, newBtn], "components", { Button: 4 })!;
    expect(t.src).toBe(BUTTON);
    expect(t.scope).toBe("component");
    expect(t.uses).toBe(4);
    expect(t.also).toBeUndefined();
    expect(targetFiles(t)).toEqual(["src/components/Button.tsx"]);
  });

  it("Their components: each distinct component once, however many instances are selected", () => {
    const t = multiScopeTarget([exportBtn, card, newBtn], "components", { Button: 4, Card: 2 })!;
    expect(t.src).toBe(BUTTON); // the last selected element's component is the primary
    expect(t).toMatchObject({ scope: "component", uses: 4, component: "Button" });
    expect(t.also).toEqual([{ src: CARD, component: "Card", usage: card.usage, scope: "component", uses: 2 }]);
    expect(targetFiles(t)).toEqual(["src/components/Button.tsx", "src/components/Card.tsx"]);
  });

  it("a mixed selection: components at their definitions, plain elements in place", () => {
    const t = multiScopeTarget([exportBtn, card, title], "components", { Button: 4 })!;
    // The last selected element is plain, so a component leads (a preview needs one).
    expect(t).toMatchObject({ src: CARD, scope: "component", component: "Card" });
    expect(t.uses).toBeUndefined(); // Card is still being counted
    expect(t.also).toEqual([
      { src: title.src, component: "InvoicesPage" },
      { src: BUTTON, component: "Button", usage: exportBtn.usage, scope: "component", uses: 4 },
    ]);
  });

  it("no component instance selected: the choice does nothing", () => {
    const all = [title, plain("src/layout/PageHeader.tsx:16:9", "p")];
    expect(multiScopeTarget(all, "components")).toEqual(multiTarget(all));
    expect(multiScopeTarget([], "components")).toBeNull();
  });
});

describe("options for a multi-selection (#1368)", () => {
  it("are allowed when every selected element is in one file", () => {
    expect(multiOptionsBlocked(multiScopeTarget([exportBtn, newBtn], "instances"))).toBeNull();
    expect(multiOptionsBlocked(multiScopeTarget([exportBtn, newBtn], "components"))).toBeNull();
    expect(multiOptionsBlocked(null)).toBeNull();
  });

  it("otherwise say why, naming the files", () => {
    expect(multiOptionsBlocked(multiScopeTarget([exportBtn, title], "instances"))).toBe(
      "Options need every selected element in one file; these are in 2 files (PageHeader.tsx, InvoicesPage.tsx)",
    );
    expect(multiOptionsBlocked(multiScopeTarget([exportBtn, card], "components"))).toContain("these are in 2 files (Card.tsx, Button.tsx)");
  });
});
