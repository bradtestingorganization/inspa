import { describe, expect, it } from "vitest";
import {
  withoutIntentional,
  auditPage,
  deltaE,
  fixBatch,
  fixesFor,
  fixPrompt,
  fixSelection,
  isAuditElements,
  isFar,
  isOffToken,
  isTicked,
  MAX_FIX_ELEMENTS,
  nearestToken,
  offTokenValues,
  reportFixes,
  summaryText,
  whereOf,
} from "./pageAuditModel.js";
import type { AuditElement } from "./protocol.js";
import { themedTokens, type Token } from "./tokens.js";

const t = (name: string, value: string): Token => ({ name, value, file: "src/tokens.css" });
const TOKENS: Token[] = [
  t("--color-ink", "#0e0f12"),
  t("--color-surface", "#ffffff"),
  t("--color-accent", "#2b59ff"),
  t("--color-ink-muted", "#5b6070"),
  t("--space-2", "8px"),
  t("--space-3", "12px"),
  t("--space-4", "16px"),
  t("--radius-md", "8px"),
  t("--font-size-md", "14px"),
  t("--font-size-lg", "18px"),
];

const el = (over: Partial<AuditElement> & Pick<AuditElement, "src">): AuditElement => ({
  component: "App",
  tag: "div",
  count: 1,
  values: {},
  ...over,
});

describe("page audit classification (#351)", () => {
  it("never flags zero, keywords, transparent or values equal to a token", () => {
    for (const v of ["0px", "0", "auto", "inherit", "transparent", "currentColor", "normal"]) {
      expect(isOffToken("padding-top", v, TOKENS)).toBe(false);
      expect(isOffToken("color", v, TOKENS)).toBe(false);
    }
    expect(isOffToken("background-color", "rgba(0, 0, 0, 0)", TOKENS)).toBe(false);
    expect(isOffToken("color", "rgb(43, 89, 255)", TOKENS)).toBe(false);
    expect(isOffToken("padding-left", "12px", TOKENS)).toBe(false);
    expect(isOffToken("font-size", "14px", TOKENS)).toBe(false);
    expect(isOffToken("border-top-left-radius", "8px", TOKENS)).toBe(false);
  });

  it("flags values off the scale", () => {
    expect(isOffToken("color", "rgb(255, 0, 0)", TOKENS)).toBe(true);
    expect(isOffToken("padding-left", "10px", TOKENS)).toBe(true);
    expect(isOffToken("font-size", "15px", TOKENS)).toBe(true);
    expect(isOffToken("border-top-left-radius", "6px", TOKENS)).toBe(true);
  });

  it("doesn't flag a kind the project has no tokens for", () => {
    const onlyColors = TOKENS.filter((x) => x.name.startsWith("--color"));
    expect(isOffToken("border-top-left-radius", "6px", onlyColors)).toBe(false);
    expect(isOffToken("font-size", "15px", onlyColors)).toBe(false);
  });

  it("matches a colour against the forced theme's token values (#289)", () => {
    const dark = themedTokens(TOKENS, { "--color-ink": "#eceef2" });
    expect(isOffToken("color", "rgb(236, 238, 242)", TOKENS)).toBe(true);
    expect(isOffToken("color", "rgb(236, 238, 242)", dark)).toBe(false);
  });

  it("names the nearest token and how far off the value is", () => {
    expect(nearestToken("spacing", "10px", TOKENS)).toEqual({ name: "--space-2", value: "8px", distance: "2px" });
    expect(nearestToken("font-size", "15px", TOKENS)).toMatchObject({ name: "--font-size-md", distance: "1px" });
    expect(nearestToken("color", "rgb(43, 89, 250)", TOKENS)).toMatchObject({ name: "--color-accent", distance: "Δ5" });
  });

  it("merges the sides of a shorthand when they agree", () => {
    const v = offTokenValues({ "padding-top": "10px", "padding-right": "10px", "padding-bottom": "10px", "padding-left": "10px", "margin-top": "5px" }, TOKENS);
    expect(v.map((x) => [x.prop, x.value])).toEqual([
      ["padding", "10px"],
      ["margin-top", "5px"],
    ]);
  });
});

describe("page audit grouping (#351)", () => {
  it("groups by kind, one finding per source location with the instance count", () => {
    const report = auditPage(
      [
        el({ src: "src/Table.tsx:9:11", component: "Table", tag: "td", count: 20, values: { "padding-left": "10px" } }),
        el({ src: "src/Table.tsx:9:11", component: "Table", tag: "td", count: 2, values: { "padding-left": "10px", color: "rgb(255, 0, 0)" } }),
        el({ src: "src/App.tsx:4:7", values: { color: "rgb(255, 0, 0)", "padding-top": "12px" } }),
        el({ src: "src/App.tsx:5:7", values: { color: "rgb(14, 15, 18)", "font-size": "14px" } }),
      ],
      TOKENS,
    );
    expect(report.groups.map((g) => g.kind)).toEqual(["color", "spacing"]);
    const spacing = report.groups.find((g) => g.kind === "spacing")!.findings;
    expect(spacing).toHaveLength(1);
    expect(spacing[0]).toMatchObject({ src: "src/Table.tsx:9:11", where: "src/Table.tsx:9", component: "Table", count: 22 });
    expect(spacing[0]!.values).toEqual([{ prop: "padding-left", value: "10px", nearest: { name: "--space-2", value: "8px", distance: "2px" } }]);
    const colors = report.groups.find((g) => g.kind === "color")!.findings;
    expect(colors.map((f) => [f.where, f.count])).toEqual([
      ["src/Table.tsx:9", 2],
      ["src/App.tsx:4", 1],
    ]);
    expect(report).toMatchObject({ offSystem: 3, components: 2, contrastFailures: 0 });
    expect(summaryText(report)).toBe("3 off-system values in 2 components");
  });

  it("lists text below AA with its ratio, what it needs, and a passing token", () => {
    const report = auditPage(
      [
        el({ src: "src/Hint.tsx:3:5", values: {}, contrast: { color: "rgb(170, 170, 170)", backgrounds: ["rgb(255, 255, 255)"], fontSize: "14px", fontWeight: "400" } }),
        el({ src: "src/Ok.tsx:3:5", values: {}, contrast: { color: "rgb(14, 15, 18)", backgrounds: ["rgb(255, 255, 255)"], fontSize: "14px", fontWeight: "400" } }),
      ],
      TOKENS,
    );
    expect(report.groups).toHaveLength(1);
    const [f] = report.groups[0]!.findings;
    expect(f).toMatchObject({ kind: "contrast", where: "src/Hint.tsx:3", contrast: { required: 4.5, large: false } });
    expect(f!.contrast!.ratio).toBeLessThan(4.5);
    expect(f!.contrast!.suggestion).toBe("--color-ink-muted");
    expect(summaryText(report)).toBe("1 contrast failure");
  });

  it("is clean when everything uses tokens", () => {
    const report = auditPage([el({ src: "src/App.tsx:1:1", values: { color: "rgb(14, 15, 18)", "padding-top": "8px", "margin-left": "auto" } })], TOKENS);
    expect(report.groups).toEqual([]);
    expect(summaryText(report)).toBeNull();
  });

  it("ignores malformed entries and validates messages", () => {
    expect(auditPage([{ nope: 1 } as unknown as AuditElement], TOKENS).groups).toEqual([]);
    expect(isAuditElements([el({ src: "a:1:1" })])).toBe(true);
    expect(isAuditElements([{ src: 1 }])).toBe(false);
    expect(isAuditElements("x")).toBe(false);
    expect(whereOf("src/A.tsx:3:9")).toBe("src/A.tsx:3");
  });
});

describe("page audit fixes (#403)", () => {
  it("measures colour distance as CIE76 ΔE", () => {
    expect(deltaE("#2b59ff", "rgb(43, 89, 255)")).toBe(0);
    expect(deltaE("#ffffff", "#000000")).toBeCloseTo(100, 0);
    expect(deltaE("rgb(43, 89, 250)", "#2b59ff")).toBeLessThan(10);
    expect(Number.isNaN(deltaE("nope", "#fff"))).toBe(true);
  });

  it("calls a value far when it is more than a step of the scale (or ΔE 10) from its nearest token", () => {
    // Scale 8, 12, 16: 13 is 1px off (step 4): near; 30 is 14px past the top (step 4): far.
    expect(isFar("spacing", "13px", { value: "12px" }, TOKENS)).toBe(false);
    expect(isFar("spacing", "30px", { value: "16px" }, TOKENS)).toBe(true);
    expect(isFar("spacing", "2px", { value: "8px" }, TOKENS)).toBe(true);
    // Configurable: 2 steps lets 2px snap to 8px.
    expect(isFar("spacing", "2px", { value: "8px" }, TOKENS, { maxSteps: 2 })).toBe(false);
    expect(isFar("color", "rgb(43, 89, 250)", { value: "#2b59ff" }, TOKENS)).toBe(false);
    expect(isFar("color", "rgb(255, 0, 0)", { value: "#2b59ff" }, TOKENS)).toBe(true);
    expect(isFar("color", "rgb(255, 0, 0)", { value: "#2b59ff" }, TOKENS, { maxDeltaE: 500 })).toBe(false);
  });

  const report = () =>
    auditPage(
      [
        el({ src: "src/App.tsx:4:7", tag: "h1", values: { color: "rgb(43, 89, 250)", "padding-top": "13px" } }),
        el({ src: "src/Table.tsx:9:11", component: "Table", tag: "td", values: { "padding-left": "30px", color: "rgb(255, 0, 0)" } }),
        el({ src: "src/Button.tsx:5:5", usage: "src/App.tsx:8:3", component: "Button", tag: "button", values: { "border-top-left-radius": "7px" } }),
        el({ src: "src/Hint.tsx:3:5", values: {}, contrast: { color: "rgb(170, 170, 170)", backgrounds: ["rgb(255, 255, 255)"], fontSize: "14px", fontWeight: "400" } }),
      ],
      TOKENS,
    );

  it("offers Use <token> per off-token value with a nearest token, and the contrast suggestion one at a time", () => {
    const fixes = reportFixes(report(), TOKENS);
    const by = (src: string, prop: string) => fixes.find((x) => x.src === src && x.prop === prop)!;
    expect(by("src/App.tsx:4:7", "color")).toMatchObject({ token: "--color-accent", value: "var(--color-accent)", far: false, snappable: true });
    expect(by("src/App.tsx:4:7", "padding-top")).toMatchObject({ token: "--space-3", far: false });
    expect(by("src/Table.tsx:9:11", "padding-left")).toMatchObject({ token: "--space-4", far: true });
    expect(by("src/Table.tsx:9:11", "color").far).toBe(true);
    expect(by("src/Button.tsx:5:5", "border-top-left-radius")).toMatchObject({ token: "--radius-md", shared: true, usage: "src/App.tsx:8:3" });
    const contrast = by("src/Hint.tsx:3:5", "color");
    expect(contrast).toMatchObject({ kind: "contrast", token: "--color-ink-muted", snappable: false });
    // Default ticks: near and snappable only; the designer's own tick wins.
    expect(fixes.filter((x) => isTicked(x)).map((x) => `${x.src} ${x.prop}`)).toEqual([
      "src/App.tsx:4:7 color",
      "src/App.tsx:4:7 padding-top",
      "src/Button.tsx:5:5 border-top-left-radius",
    ]);
    const far = by("src/Table.tsx:9:11", "padding-left");
    expect(isTicked(far, { [far.id]: true })).toBe(true);
    expect(isTicked(by("src/App.tsx:4:7", "color"), { [by("src/App.tsx:4:7", "color").id]: false })).toBe(false);
    expect(isTicked(contrast, { [contrast.id]: true })).toBe(false);
    // No nearest token, no fix.
    expect(fixesFor({ ...report().groups[0]!.findings[0]!, values: [{ prop: "color", value: "x" }] }, TOKENS)).toEqual([]);
  });

  it("batches the ticked fixes per element, as one prompt and one selection", () => {
    const fixes = reportFixes(report(), TOKENS).filter((x) => isTicked(x));
    const b = fixBatch(fixes);
    expect(b.count).toBe(3);
    expect(b.groups.map((g) => [g.src, g.changes.map((c) => `${c.prop}: ${c.value}`)])).toEqual([
      ["src/App.tsx:4:7", ["color: var(--color-accent)", "padding-top: var(--space-3)"]],
      ["src/Button.tsx:5:5", ["border-top-left-radius: var(--radius-md)"]],
    ]);
    const prompt = fixPrompt(b);
    expect(prompt.split("\n")[0]).toBe("Snap 3 off-token values on 2 elements to the nearest token (page audit)");
    expect(prompt).toContain("<App> at src/App.tsx:4:\n- color: var(--color-accent) (token --color-accent)\n- padding-top: var(--space-3) (token --space-3)");
    expect(prompt).toContain("<Button> at src/Button.tsx:5 (the <Button> component itself, every usage):");
    const sel = fixSelection(b)!;
    expect(sel).toMatchObject({ src: "src/App.tsx:4:7", source: { file: "src/App.tsx", line: 4, column: 7 }, also: [{ src: "src/Button.tsx:5:5", component: "Button" }] });
    expect(sel.scope).toBeUndefined();
    // A shared component first: the component scope, edited at its definition.
    const one = fixBatch(fixes.filter((x) => x.shared));
    expect(fixSelection(one)).toMatchObject({ src: "src/Button.tsx:5:5", usage: "src/App.tsx:8:3", scope: "component" });
    expect(fixSelection(one)!.also).toBeUndefined();
    expect(fixPrompt(one).split("\n")[0]).toBe("Use --radius-md for border-top-left-radius on <Button> (page audit)");
    expect(fixSelection(fixBatch([]))).toBeNull();
  });

  it("caps a batch at the edit job's element limit", () => {
    const many = Array.from({ length: MAX_FIX_ELEMENTS + 3 }, (_, i) =>
      fixesFor(auditPage([el({ src: `src/A.tsx:${i + 1}:1`, values: { "padding-top": "13px" } })], TOKENS).groups[0]!.findings[0]!, TOKENS)[0]!,
    );
    const b = fixBatch(many);
    expect(b.groups).toHaveLength(MAX_FIX_ELEMENTS);
    expect(b.skipped).toBe(3);
  });
});

describe("withoutIntentional: what the server says is not a finding", () => {
  const report = auditPage([el({ src: "src/A.tsx:1:1", values: { "padding-top": "13px", "margin-top": "5px" } })], TOKENS);
  const values = report.groups.flatMap((g) => g.findings.flatMap((f) => f.values.map((v) => v.value)));

  it("drops one allowed value (kind=value, team rules #1496) and keeps the element's other values", () => {
    expect(values).toEqual(expect.arrayContaining(["13px", "5px"]));
    const out = withoutIntentional(report, { "src/A.tsx:1:1": ["spacing=13px"] });
    expect(out.marked).toBe(1);
    expect(out.report.offSystem).toBe(report.offSystem - 1);
    expect(out.report.groups.flatMap((g) => g.findings.flatMap((f) => f.values.map((v) => v.value)))).not.toContain("13px");
  });

  it("drops the whole finding for its kind or *", () => {
    expect(withoutIntentional(report, { "src/A.tsx:1:1": ["spacing"] }).report.offSystem).toBe(0);
    expect(withoutIntentional(report, { "src/A.tsx:1:1": ["*"] }).marked).toBe(report.offSystem);
    expect(withoutIntentional(report, { "src/A.tsx:1:1": ["color"] }).report).toBe(report);
  });
});
