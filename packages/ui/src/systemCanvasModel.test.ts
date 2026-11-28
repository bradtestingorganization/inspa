import { describe, expect, it } from "vitest";
import { parseDoc } from "./canvasModel.js";
import type { CatalogComponent } from "./components.js";
import {
  boardKind,
  boardSize,
  cellsOf,
  cellsToMount,
  colorFamilies,
  colorFamily,
  colorLines,
  layoutSystem,
  MAX_CELLS_LOADING,
  MAX_SHEET_ROWS,
  pageOf,
  rampStep,
  routesInFiles,
  sheetGrid,
  systemComponents,
  systemPrompt,
  tokenBoards,
  tokenModes,
  typeRamp,
  withPage,
} from "./systemCanvasModel.js";
import type { Token } from "./tokens.js";

const tok = (name: string, value: string, extra: Partial<Token> = {}): Token => ({ name, value, file: "src/tokens.css", ...extra });
const comp = (name: string, folder: string, props: CatalogComponent["props"] = [], extra: Partial<CatalogComponent> = {}): CatalogComponent => ({
  name,
  file: `${folder}/${name}.tsx`,
  line: 3,
  folder,
  shared: true,
  props,
  extends: [],
  uses: 2,
  ...extra,
});

const TOKENS: Token[] = [
  tok("--color-brand-500", "#3355ff", { themes: { dark: "#88aaff" } }),
  tok("--color-brand-100", "#eef"),
  tok("--color-ink", "#111"),
  tok("--bg-surface", "#fff"),
  tok("--space-4", "16px"),
  tok("--space-1", "4px"),
  tok("--space-2", "0.5rem"),
  tok("--radius-md", "6px"),
  tok("--shadow-sm", "0 1px 2px rgba(0,0,0,0.2)"),
  tok("--font-size-lg", "20px"),
  tok("--font-size-sm", "12px"),
  tok("--line-height-lg", "28px"),
  tok("--font-weight-bold", "700"),
  tok("--font-sans", "'Inter', sans-serif"),
  tok("--ease-out", "cubic-bezier(0.2, 0, 0, 1)"),
];

describe("the page (persisted per workspace)", () => {
  it("is Screens unless the workspace says system; switching back stores nothing (backward compatible)", () => {
    const doc = parseDoc({ screens: [] });
    expect(pageOf(doc)).toBe("screens");
    const sys = withPage(doc, "system");
    expect(sys.page).toBe("system");
    expect(pageOf(parseDoc(JSON.parse(JSON.stringify(sys))))).toBe("system");
    expect(withPage(sys, "screens")).not.toHaveProperty("page");
    expect(pageOf(parseDoc({ screens: [], page: "tokens" }))).toBe("screens");
  });
});

describe("token boards", () => {
  it("sorts tokens onto colour, type, spacing, radius, shadow and other boards, in that order", () => {
    const boards = tokenBoards(TOKENS);
    expect(boards.map((b) => b.kind)).toEqual(["color", "type", "spacing", "radius", "shadow", "other"]);
    expect(boardKind(tok("--line-height-lg", "28px"), TOKENS)).toBe("type");
    expect(boards.find((b) => b.kind === "other")!.tokens.map((t) => t.name)).toEqual(["--ease-out"]);
  });

  it("groups colours by family, each family by the number its names end in", () => {
    expect(colorFamily("--color-brand-500")).toBe("brand");
    expect(colorFamily("--bg-surface")).toBe("bg");
    expect(colorFamily("--ink")).toBe("ink");
    const fams = colorFamilies(TOKENS.filter((t) => boardKind(t, TOKENS) === "color"));
    expect(fams.map((f) => f.name)).toEqual(["brand", "ink", "bg"]);
    expect(fams[0]!.tokens.map((t) => t.name)).toEqual(["--color-brand-100", "--color-brand-500"]);
  });

  it("orders a spacing scale smallest first, by its resolved length", () => {
    const spacing = tokenBoards(TOKENS).find((b) => b.kind === "spacing")!;
    expect(spacing.tokens.map((t) => t.name)).toEqual(["--space-1", "--space-2", "--space-4"]);
  });

  it("builds the type ramp: families, then sizes largest first with their line height beside them", () => {
    expect(rampStep("--font-size-lg")).toBe("lg");
    expect(rampStep("--line-height-lg")).toBe("lg");
    const type = tokenBoards(TOKENS).find((b) => b.kind === "type")!;
    const ramp = typeRamp(type.tokens, TOKENS);
    expect(ramp.families.map((t) => t.name)).toEqual(["--font-sans"]);
    expect(ramp.steps[0]).toMatchObject({ step: "lg", size: { name: "--font-size-lg" }, lineHeight: { name: "--line-height-lg" } });
    expect(ramp.steps.map((s) => s.step)).toEqual(["lg", "sm", "bold"]);
  });

  it("lists a token's modes (light and dark) only when a theme sets it", () => {
    expect(tokenModes(TOKENS[0]!)).toEqual([
      { mode: "default", value: "#3355ff" },
      { mode: "dark", value: "#88aaff" },
    ]);
    expect(tokenModes(TOKENS[1]!)).toEqual([]);
  });
});

describe("layout", () => {
  const button = comp("Button", "src/components", [{ name: "variant", type: "'primary' | 'ghost'", optional: true, values: ["primary", "ghost"] }, { name: "disabled", type: "boolean", optional: true }]);
  const card = comp("Card", "src/components/layout");
  const page = comp("InvoicesPage", "src/pages", [], { shared: false, uses: 1 });

  it("draws the shared components (src/components), else the ones the app reuses", () => {
    expect(systemComponents([button, card, page]).map((c) => c.name)).toEqual(["Button", "Card"]);
    expect(systemComponents([{ ...page, uses: 3 }]).map((c) => c.name)).toEqual(["InvoicesPage"]);
  });

  it("a sheet has a row per variant value and a column per state, capped", () => {
    const g = sheetGrid(button);
    expect(g.rows.map((r) => r.label)).toEqual(["variant: primary", "variant: ghost"]);
    expect(g.cols.map((c) => c.label)).toEqual(["Default", "Hover", "Disabled"]);
    const many = comp("Icon", "src/components", [{ name: "name", type: "union", optional: false, values: Array.from({ length: 40 }, (_, i) => `i${i}`) }]);
    expect(sheetGrid(many).rows).toHaveLength(MAX_SHEET_ROWS);
  });

  it("lays out the token sections down the left, the component folders down the right, with no overlaps", () => {
    const l = layoutSystem(tokenBoards(TOKENS), [button, card]);
    expect(l.groups.map((g) => g.name)).toEqual(["Colour", "Type", "Space & radius", "Elevation", "Other tokens", "src/components", "src/components/layout"]);
    // Spacing and radius share their section, side by side.
    const space = l.groups.find((g) => g.name === "Space & radius")!;
    expect(space.items).toEqual(["tokens-spacing", "tokens-radius"]);
    const tokensCol = l.groups.filter((g) => g.kind === "tokens");
    const compsCol = l.groups.filter((g) => g.kind === "components");
    for (const col of [tokensCol, compsCol]) for (let i = 1; i < col.length; i++) expect(col[i]!.y).toBeGreaterThan(col[i - 1]!.y + col[i - 1]!.h);
    expect(compsCol[0]!.y).toBe(0);
    expect(compsCol[0]!.x).toBeGreaterThan(Math.max(...tokensCol.map((g) => g.x + g.w)));
    for (const a of l.items)
      for (const b of l.items) {
        if (a === b) continue;
        const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
        expect(overlap, `${a.id} overlaps ${b.id}`).toBe(false);
      }
    // Each item sits inside its band, and each board is a token node of its kind.
    for (const g of l.groups)
      for (const id of g.items) {
        const it = l.items.find((x) => x.id === id)!;
        expect(it.x >= g.x && it.y >= g.y && it.x + it.w <= g.x + g.w && it.y + it.h <= g.y + g.h).toBe(true);
      }
    const colour = l.items.find((i) => i.id === "tokens-color")!;
    expect(colour.node).toMatchObject({ kind: "color", tokens: expect.arrayContaining(["--color-ink"]) });
    expect(colour.w).toBe(boardSize(colour.board!).w);
  });

  it("wraps a band into rows instead of one endless line", () => {
    const many = Array.from({ length: 30 }, (_, i) => comp(`C${i}`, "src/components"));
    const l = layoutSystem([], many);
    expect(new Set(l.items.map((i) => i.y)).size).toBeGreaterThan(1);
    expect(Math.max(...l.items.map((i) => i.x + i.w))).toBeLessThanOrEqual(3600 + 48 + 260 * 3 + 300);
  });
});

describe("the colour board", () => {
  it("puts families side by side while they fit a line, and wraps a long family onto lines of its own", () => {
    const fam = (name: string, n: number) => ({ name, tokens: Array.from({ length: n }, (_, i) => tok(`--color-${name}-${i}`, "#000")) });
    const lines = colorLines([fam("a", 3), fam("b", 2), fam("c", 2), fam("d", 2), fam("e", 10)]);
    expect(lines.map((l) => l.map((c) => `${c.family}:${c.tokens.length}${c.first ? "" : "+"}`))).toEqual([["a:3", "b:2", "c:2"], ["d:2"], ["e:8"], ["e:2+"]]);
    const b = tokenBoards([tok("--color-a", "#000"), tok("--color-b", "#111")])[0]!;
    expect(boardSize(b).h).toBeLessThan(boardSize({ ...b, families: [fam("a", 1), fam("b", 1), fam("c", 1), fam("d", 1), fam("e", 1), fam("f", 1), fam("g", 1), fam("h", 1), fam("i", 1)] }).h);
  });
});

describe("lazy cells", () => {
  const l = layoutSystem([], [comp("Button", "src/components", [{ name: "variant", type: "u", optional: true, values: ["a", "b", "c"] }])]);
  const cells = cellsOf(l.items);

  it("mounts only cells near the view, nearest the middle first, at most four loading at once", () => {
    const cam = { x: 0, y: 0, zoom: 1 };
    const first = cellsToMount(cells, new Set(), 0, cam, 800, 600);
    expect(first.length).toBeLessThanOrEqual(MAX_CELLS_LOADING);
    expect(first.length).toBeGreaterThan(0);
    expect(cellsToMount(cells, new Set(), 3, cam, 800, 600)).toHaveLength(1);
    expect(cellsToMount(cells, new Set(), MAX_CELLS_LOADING, cam, 800, 600)).toEqual([]);
    // Far away: nothing.
    expect(cellsToMount(cells, new Set(), 0, { x: -100_000, y: 0, zoom: 1 }, 800, 600)).toEqual([]);
  });

  it("never mounts a cell twice, and starts nothing while zoomed far out", () => {
    const cam = { x: 0, y: 0, zoom: 1 };
    const first = cellsToMount(cells, new Set(), 0, cam, 2000, 2000);
    const next = cellsToMount(cells, new Set(first), 0, cam, 2000, 2000);
    expect(next.some((id) => first.includes(id))).toBe(false);
    expect(cellsToMount(cells, new Set(), 0, { x: 0, y: 0, zoom: 0.05 }, 2000, 2000)).toEqual([]);
  });
});

describe("asking with a target", () => {
  it("scopes the prompt to the token's or the component's definition", () => {
    expect(systemPrompt({ kind: "token", token: TOKENS[0]! }, "warmer")).toMatch(/--color-brand-500.*warmer.*definition only/);
    expect(systemPrompt({ kind: "component", component: comp("Button", "src/components") }, "rounder")).toMatch(/<Button>.*rounder.*own definition/);
  });

  it("finds the routes whose page file holds a call site", () => {
    const routes = [
      { path: "/invoices", file: "src/pages/Invoices.tsx" },
      { path: "/", file: "src/pages/Home.tsx" },
    ];
    expect(routesInFiles(routes, ["src/pages/Invoices.tsx"]).map((r) => r.path)).toEqual(["/invoices"]);
  });
});
