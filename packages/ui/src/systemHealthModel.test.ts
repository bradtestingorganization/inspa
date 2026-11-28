import { describe, expect, it } from "vitest";
import {
  affectedRoutes,
  byUsage,
  componentsIn,
  healthIssues,
  heat,
  nearDuplicates,
  normalizeRaw,
  parseSystemAudit,
  rawGroups,
  routePageFiles,
  screenContext,
  snapFix,
  splitUnused,
  suggestTokenName,
  type SystemAudit,
  tokensIn,
  unusedTokens,
} from "./systemHealthModel.js";
import type { Token } from "./tokens.js";

const T = (name: string, value: string, extra: Partial<Token> = {}): Token => ({ name, value, file: "src/tokens.css", ...extra });

const TOKENS: Token[] = [
  T("--color-ink", "#111827", { themes: { dark: "#f9fafb" } }),
  T("--color-ink-2", "#121828", { themes: { dark: "#f9fafa" } }),
  T("--color-text", "var(--color-ink)"),
  T("--color-accent", "#2b59ff"),
  T("--color-accent-2", "#2c5aff"),
  T("--space-2", "8px"),
  T("--space-3", "12px"),
  T("--space-gutter", "12px"),
  T("--space-4", "16px"),
  T("--radius-md", "8px"),
  T("--tw-red", "#ff0000", { file: "tailwind" }),
];

const AUDIT: SystemAudit = {
  uses: {
    "--color-ink": { n: 14, files: ["src/tokens.css", "src/App.css"] },
    "--color-ink-2": { n: 2, files: ["src/billing/Table.css"] },
    "--color-text": { n: 5, files: ["src/billing/Table.css"] },
    "--color-accent": { n: 0, files: [] },
    "--color-accent-2": { n: 3, files: ["src/components/Button.css"] },
    "--space-2": { n: 9, files: ["src/App.css"] },
    "--space-3": { n: 4, files: ["src/billing/Table.css"] },
    "--space-gutter": { n: 1, files: ["src/layout/Sidebar.css"] },
    "--space-4": { n: 0, files: [] },
    "--radius-md": { n: 2, files: ["src/components/Button.css"] },
  },
  raw: [
    { kind: "spacing", value: "13px", prop: "padding", file: "src/billing/Table.css", line: 4 },
    { kind: "spacing", value: "13px", prop: "margin", file: "src/billing/Table.css", line: 9 },
    { kind: "color", value: "#111828", prop: "color", file: "src/billing/Table.css", line: 5 },
    { kind: "color", value: "#ABC", prop: "background", file: "src/App.css", line: 3 },
    { kind: "spacing", value: "40px", prop: "gap", file: "src/App.css", line: 7 },
    { kind: "spacing", value: "40px", prop: "gap", file: "src/App.css", line: 8 },
    { kind: "spacing", value: "40px", prop: "gap", file: "src/billing/Table.css", line: 12 },
  ],
  rawTruncated: false,
  imports: {
    "index.html": ["src/main.tsx"],
    "src/main.tsx": ["src/App.tsx", "src/tokens.css"],
    "src/App.tsx": ["src/App.css", "src/layout/Sidebar.tsx", "src/billing/InvoicesPage.tsx", "src/settings/SettingsPage.tsx"],
    "src/layout/Sidebar.tsx": ["src/layout/Sidebar.css"],
    "src/billing/InvoicesPage.tsx": ["src/billing/Table.tsx", "src/components/Button.tsx"],
    "src/billing/Table.tsx": ["src/billing/Table.css"],
    "src/components/Button.tsx": ["src/components/Button.css"],
    "src/settings/SettingsPage.tsx": [],
  },
  files: 12,
};

const ROUTES = [
  { path: "/invoices", label: "Invoices", dynamic: false, source: "link" as const, file: "src/layout/Sidebar.tsx", line: 3 },
  { path: "/settings", label: "Settings", dynamic: false, source: "link" as const, file: "src/layout/Sidebar.tsx", line: 4 },
  { path: "/reports", label: "Reports", dynamic: false, source: "link" as const, file: "src/layout/Sidebar.tsx", line: 5 },
  { path: "/invoices/:id", label: "Invoice", dynamic: true, source: "router" as const, file: "src/billing/InvoicesPage.tsx", line: 1 },
];

describe("the audit from the server", () => {
  it("drops anything malformed", () => {
    const a = parseSystemAudit({ uses: { "--a": { n: 2, files: ["x", 3] }, "--b": { n: "x" } }, raw: [{ kind: "color", value: "#fff", prop: "color", file: "a.css", line: 1 }, { kind: "nope" }], imports: { "a.tsx": ["b.tsx", 1] } });
    expect(a.uses).toEqual({ "--a": { n: 2, files: ["x"] } });
    expect(a.raw).toHaveLength(1);
    expect(a.imports).toEqual({ "a.tsx": ["b.tsx"] });
  });
});

describe("usage ordering", () => {
  it("puts the most used first, keeps unknown counts last in their order, and sets the unused apart", () => {
    const names = byUsage(TOKENS, AUDIT).map((t) => t.name);
    expect(names.slice(0, 4)).toEqual(["--color-ink", "--space-2", "--color-text", "--space-3"]);
    expect(names[names.length - 1]).toBe("--tw-red");
    const { used, unused } = splitUnused(TOKENS, AUDIT);
    expect(unused.map((t) => t.name)).toEqual(["--color-accent", "--space-4"]);
    expect(used).toHaveLength(TOKENS.length - 2);
    expect(byUsage(TOKENS, null)).toEqual(TOKENS);
  });
  it("heats on a log scale, nothing for unused", () => {
    expect(heat(0, 14)).toBe(0);
    expect(heat(14, 14)).toBe(1);
    expect(heat(1, 14)).toBeGreaterThan(0.2);
    expect(heat(null, 14)).toBe(0);
  });
});

describe("health", () => {
  it("finds near-duplicate colours and equal lengths, keeps the more used, skips aliases and unequal dark values", () => {
    const d = nearDuplicates(TOKENS, AUDIT);
    const pairs = d.map((x) => `${x.drop.name}>${x.keep.name}`);
    expect(pairs).toContain("--color-ink-2>--color-ink");
    expect(pairs).toContain("--color-accent>--color-accent-2");
    expect(pairs).toContain("--space-gutter>--space-3");
    expect(pairs.some((p) => p.includes("--color-text"))).toBe(false);
    const dark = nearDuplicates([T("--a", "#111827", { themes: { dark: "#ffffff" } }), T("--b", "#111827", { themes: { dark: "#000000" } })], AUDIT);
    expect(dark).toEqual([]);
    expect(d.find((x) => x.drop.name === "--space-gutter")!.distance).toBe("same 12px");
  });

  it("lists unused tokens it can edit (never Tailwind's)", () => {
    expect(unusedTokens(TOKENS, AUDIT).map((t) => t.name)).toEqual(["--color-accent", "--space-4"]);
  });

  it("groups hand-written values by kind and value, most repeated first, with the nearest token", () => {
    expect(normalizeRaw("color", "#ABC")).toBe("#aabbcc");
    expect(normalizeRaw("color", "rgb(17, 24, 40)")).toBe("#111828");
    const g = rawGroups(AUDIT, TOKENS);
    expect(g.map((x) => `${x.id}:${x.sites.length}`)).toEqual(["spacing|40px:3", "spacing|13px:2", "color|#111828:1", "color|#aabbcc:1"]);
    expect(g.find((x) => x.value === "13px")).toMatchObject({ nearest: { name: "--space-3" }, far: false });
    expect(g.find((x) => x.value === "40px")!.far).toBe(true);
  });

  it("plans one snap over every near value, at the lines written", () => {
    const fix = snapFix(rawGroups(AUDIT, TOKENS).filter((g) => g.kind === "spacing"));
    expect(fix).toEqual({
      kind: "snap",
      items: [
        { file: "src/billing/Table.css", line: 4, value: "13px", token: "--space-3" },
        { file: "src/billing/Table.css", line: 9, value: "13px", token: "--space-3" },
      ],
    });
    expect(snapFix([])).toBeNull();
  });

  it("names a new token that is free", () => {
    expect(suggestTokenName("spacing", "40px", TOKENS)).toBe("--space-40");
    expect(suggestTokenName("color", "#1f2937", [T("--color-1f2937", "x")])).toBe("--color-1f2937-2");
  });

  it("ranks the issues by how many lines they fix: snaps, merges, make-token, removes", () => {
    const issues = healthIssues(TOKENS, AUDIT);
    // A merge and a make-token both fix 3 lines: equal weight keeps the order they were found in (merges first).
    expect(issues[0]).toMatchObject({ kind: "merge", weight: 3 });
    expect(issues.find((i) => i.kind === "make-token")).toMatchObject({ title: "40px is hand-written 3×, with no token near", weight: 3, fix: { kind: "make-token", name: "--space-40", value: "40px" } });
    expect(issues.find((i) => i.id === "snap|spacing")).toMatchObject({ title: "2 hand-written spacing values near a token", weight: 2 });
    expect(issues.find((i) => i.id === "merge|--color-ink-2|--color-ink")!.title).toBe("--color-ink-2 and --color-ink look the same (ΔE 0.9), used 2× and 14×");
    expect(issues.filter((i) => i.kind === "remove").map((i) => i.fix)).toEqual([
      { kind: "remove", name: "--color-accent" },
      { kind: "remove", name: "--space-4" },
    ]);
    expect(issues[issues.length - 1]!.kind).toBe("remove");
    expect(healthIssues(TOKENS, null)).toEqual([]);
  });
});

describe("context: the files a screen is made of", () => {
  it("finds a nav link's page by its name", () => {
    const files = Object.keys(AUDIT.imports);
    expect(routePageFiles(ROUTES[0]!, files)).toEqual(["src/billing/InvoicesPage.tsx"]);
    expect(routePageFiles(ROUTES[2]!, files)).toEqual([]);
    expect(routePageFiles({ path: "/x", file: "src/X.tsx", source: "router" }, files)).toEqual(["src/X.tsx"]);
  });

  it("is the page's imports plus the shell, never another page", () => {
    const ctx = screenContext(ROUTES[0]!, ROUTES, AUDIT)!;
    expect(ctx.specific).toBe(true);
    expect(ctx.files.has("src/billing/Table.css")).toBe(true);
    expect(ctx.files.has("src/layout/Sidebar.css")).toBe(true);
    expect(ctx.files.has("src/settings/SettingsPage.tsx")).toBe(false);
    const unknown = screenContext(ROUTES[2]!, ROUTES, AUDIT)!;
    expect(unknown.specific).toBe(false);
    expect(unknown.files.has("src/billing/Table.css")).toBe(false);
  });

  it("leads with the tokens and components on the screen, aliases followed", () => {
    const ctx = screenContext(ROUTES[0]!, ROUTES, AUDIT)!;
    expect(tokensIn(ctx.files, TOKENS, AUDIT).map((t) => t.name)).toEqual(["--color-ink", "--space-2", "--color-text", "--space-3", "--color-accent-2", "--color-ink-2", "--radius-md", "--space-gutter"]);
    const settings = screenContext(ROUTES[1]!, ROUTES, AUDIT)!;
    expect(tokensIn(settings.files, TOKENS, AUDIT).map((t) => t.name)).toEqual(["--color-ink", "--space-2", "--space-gutter"]);
    const comps = [
      { name: "Button", file: "src/components/Button.tsx", uses: 3 },
      { name: "Card", file: "src/components/Card.tsx", uses: 9 },
    ];
    expect(componentsIn(ctx.files, comps).map((c) => c.name)).toEqual(["Button"]);
  });

  it("knows which screens a token change reaches, through aliases and the shell", () => {
    expect(affectedRoutes("--space-3", TOKENS, AUDIT, ROUTES).map((r) => r.path)).toEqual(["/invoices"]);
    // --color-text is made from --color-ink, and the shell uses --color-ink: every (static) screen.
    expect(affectedRoutes("--color-ink", TOKENS, AUDIT, ROUTES).map((r) => r.path)).toEqual(["/invoices", "/settings", "/reports"]);
    expect(affectedRoutes("--space-4", TOKENS, AUDIT, ROUTES)).toEqual([]);
  });
});
