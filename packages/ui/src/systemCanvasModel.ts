/**
 * The Design system canvas page (the Design system canvas docs page): the model behind ./SystemCanvas.tsx. Pure, so it is
 * unit tested without a browser.
 *
 * - **Page**: the canvas shows Screens or the Design system, like Figma's pages. The choice is kept in
 *   `.inspa/workspace.json` as `page: "system"` (absent = Screens, so older files read as they always did).
 * - **Token boards**: the project's tokens (`GET /api/tokens`) sorted onto boards by what they are: colours (grouped
 *   by family, `--color-brand-500` is in `brand`), type, spacing, radius, shadow, and the rest. Each kind reuses the
 *   Tokens tab's own reading of a token (./tokens.ts `tokenKind`, ./tokenPreviewModel.ts `previewKind`).
 * - **Component sheets**: each shared component (`src/components`, ./library.ts `libraryComponents`) as a sheet of its
 *   variants, one row per variant value and one column per state, the same grid a component node on the Screens page
 *   draws (./canvasComponents.ts). Sheets are grouped by folder.
 * - **Layout**: everything is laid out by the model, never by hand: token boards in one band, then one band per
 *   folder, each a tidy grid (rows packed left to right up to `ROW_WIDTH`).
 * - **Lazy cells**: a sheet's cells are iframes of the app's harness page. A cell mounts once it is near the view and
 *   never unmounts; at most `MAX_CELLS_LOADING` load at once, nearest the middle of the view first (`cellsToMount`).
 *
 * The data here (token families, board kinds) is deliberately small: the System left-panel view may grow its own
 * model; whichever lands second should take its token grouping from the other.
 */
import { type Bounds, type Camera, type TokenGroupKind, type TokenGroupNode } from "./canvasModel.js";
import { detectRows, type GridColumn, gridColumns, type GridRow, gridRows } from "./canvasComponents.js";
import { type CatalogComponent, groupByFolder } from "./components.js";
import { libraryComponents } from "./library.js";
import { lengthToPx, previewKind, resolveTokenValue } from "./tokenPreviewModel.js";
import { type Token, tokenKind } from "./tokens.js";

// ---- The page ----

export type CanvasPage = "screens" | "system";

/** The page a workspace has open: `system` only when it says so. */
export const pageOf = (doc: { page?: string }): CanvasPage => (doc.page === "system" ? "system" : "screens");

/** The workspace with `page` open; `screens` is stored as nothing (the default), so the file stays as it was. */
export function withPage<T extends { page?: "system" }>(doc: T, page: CanvasPage): T {
  const { page: _old, ...rest } = doc;
  return (page === "system" ? { ...rest, page: "system" } : rest) as T;
}

// ---- Token boards ----

export type BoardKind = TokenGroupKind;

export const BOARD_TITLES: Record<BoardKind, string> = {
  color: "Colour",
  type: "Type",
  spacing: "Spacing",
  radius: "Radius",
  shadow: "Shadow",
  other: "Other tokens",
};

const BOARD_ORDER: BoardKind[] = ["color", "type", "spacing", "radius", "shadow", "other"];

/** Which board a token goes on: the Tokens tab's kind for colours, then the preview's kind for the rest. */
export function boardKind(t: Token, all: readonly Token[]): BoardKind {
  if (tokenKind(t) === "color") return "color";
  const kind = previewKind(t, resolveTokenValue(t.value, all));
  if (kind === "color") return "color";
  // The type ramp's other columns: line height and letter spacing.
  if (TYPE_EXTRA.test(t.name.toLowerCase()) && kind !== "shadow") return "type";
  if (kind === "font-size" || kind === "font-weight" || kind === "font-family") return "type";
  if (kind === "spacing") return "spacing";
  if (kind === "radius") return "radius";
  if (kind === "shadow") return "shadow";
  return "other";
}

const TYPE_EXTRA = /leading|line-?height|tracking|letter-?spacing/;

const COLOR_PREFIX = /^(color|colour|clr|c|palette|theme)[-_.]/i;

/** A colour token's family: `--color-brand-500` → `brand`, `--bg-surface` → `bg`, `--ink` → `ink`. */
export function colorFamily(name: string): string {
  const bare = name.replace(/^--/, "").replace(COLOR_PREFIX, "");
  const first = bare.split(/[-_.]/)[0];
  return first ? first.toLowerCase() : "other";
}

/** The number a token's name ends in (`--space-12` → 12), for ordering a family or a scale; null when none. */
const trailingNumber = (name: string): number | null => {
  const m = /(\d+(?:\.\d+)?)$/.exec(name);
  return m ? Number(m[1]) : null;
};

export interface ColorFamily {
  name: string;
  tokens: Token[];
}

/** Colour tokens by family, families in first-seen order, each family by the number its names end in (50, 100, …). */
export function colorFamilies(tokens: readonly Token[]): ColorFamily[] {
  const out: ColorFamily[] = [];
  for (const t of tokens) {
    const name = colorFamily(t.name);
    let f = out.find((x) => x.name === name);
    if (!f) out.push((f = { name, tokens: [] }));
    f.tokens.push(t);
  }
  for (const f of out) {
    const keyed = f.tokens.map((t, i) => ({ t, i, n: trailingNumber(t.name) }));
    keyed.sort((a, b) => (a.n !== null && b.n !== null ? a.n - b.n : a.i - b.i));
    f.tokens = keyed.map((k) => k.t);
  }
  return out;
}

/** A scale (spacing, radius, type sizes): smallest first, by the resolved length; tokens with no length keep their order, last. */
export function scaleOrder(tokens: readonly Token[], all: readonly Token[]): Token[] {
  const px = (t: Token) => lengthToPx(resolveTokenValue(t.value, all) ?? t.value);
  return tokens
    .map((t, i) => ({ t, i, v: px(t) }))
    .sort((a, b) => (a.v === null ? (b.v === null ? a.i - b.i : 1) : b.v === null ? -1 : a.v - b.v || a.i - b.i))
    .map((x) => x.t);
}

export interface TokenBoard {
  id: string;
  kind: BoardKind;
  title: string;
  tokens: Token[];
  /** Colour boards: the tokens by family. */
  families?: ColorFamily[];
}

/** The token boards, in a fixed order (colour, type, spacing, radius, shadow, other), empty ones left out. */
export function tokenBoards(tokens: readonly Token[]): TokenBoard[] {
  const by = new Map<BoardKind, Token[]>(BOARD_ORDER.map((k) => [k, []]));
  for (const t of tokens) by.get(boardKind(t, tokens))!.push(t);
  const out: TokenBoard[] = [];
  for (const kind of BOARD_ORDER) {
    const list = by.get(kind)!;
    if (!list.length) continue;
    const sorted = kind === "spacing" || kind === "radius" ? scaleOrder(list, tokens) : kind === "type" ? typeOrder(list, tokens) : list;
    out.push({ id: `tokens-${kind}`, kind, title: BOARD_TITLES[kind], tokens: sorted, ...(kind === "color" ? { families: colorFamilies(list) } : {}) });
  }
  return out;
}

/** Type tokens: families first, then sizes largest first (a type scale reads top down), then weights and the rest. */
function typeOrder(list: readonly Token[], all: readonly Token[]): Token[] {
  const rank = (t: Token) => {
    const k = previewKind(t, resolveTokenValue(t.value, all));
    return k === "font-family" ? 0 : k === "font-size" ? 1 : k === "font-weight" ? 2 : 3;
  };
  const sizes = scaleOrder(list.filter((t) => rank(t) === 1), all).reverse();
  return [...list.filter((t) => rank(t) === 0), ...sizes, ...list.filter((t) => rank(t) === 2), ...list.filter((t) => rank(t) === 3)];
}

export type RampPart = "size" | "lineHeight" | "weight" | "tracking" | "family";

/** What a type token sets: its size, line height, weight, letter spacing or family. */
export function rampPart(t: Token, all: readonly Token[]): RampPart {
  const n = t.name.toLowerCase();
  if (/leading|line-?height/.test(n)) return "lineHeight";
  if (/tracking|letter-?spacing/.test(n)) return "tracking";
  const k = previewKind(t, resolveTokenValue(t.value, all));
  return k === "font-weight" ? "weight" : k === "font-family" ? "family" : "size";
}

/** A type token's step: its name without the words that say which part it is (`--text-lg-line-height` → `lg`). */
export function rampStep(name: string): string {
  const words = name
    .replace(/^--/, "")
    .toLowerCase()
    .split(/[-_.]/)
    .filter((w) => w && !/^(font|text|type|size|fs|line|height|lineheight|leading|weight|fw|tracking|letter|spacing|letterspacing|family)$/.test(w));
  return words.join("-") || "base";
}

export interface RampStep {
  step: string;
  size?: Token;
  lineHeight?: Token;
  weight?: Token;
  tracking?: Token;
}

/**
 * The type ramp: one step per size (largest first), with the line height, weight and letter spacing tokens of the
 * same step beside it (`--text-lg`, `--leading-lg`, `--font-weight-lg`). Families are their own list; a part whose
 * step already has one is a step of its own.
 */
export function typeRamp(tokens: readonly Token[], all: readonly Token[] = tokens): { families: Token[]; steps: RampStep[] } {
  const families: Token[] = [];
  const steps: RampStep[] = [];
  const at = (step: string) => {
    let s = steps.find((x) => x.step === step);
    if (!s) steps.push((s = { step }));
    return s;
  };
  for (const t of typeOrder(tokens, all)) {
    const part = rampPart(t, all);
    if (part === "family") {
      families.push(t);
      continue;
    }
    const s = at(rampStep(t.name));
    if (s[part]) at(`${s.step} (${t.name})`)[part] = t;
    else s[part] = t;
  }
  return { families, steps };
}

/** Light and dark (or any theme): the token's value in each, the default first. Empty when no theme sets it. */
export function tokenModes(t: Token): Array<{ mode: string; value: string }> {
  const themes = Object.entries(t.themes ?? {});
  return themes.length ? [{ mode: "default", value: t.value }, ...themes.map(([mode, value]) => ({ mode, value }))] : [];
}

// ---- Board and sheet sizes, in canvas px ----

export const BOARD_PAD = 32;
/** A board's own title (when its section holds more than one board, e.g. Spacing beside Radius). */
export const BOARD_HEAD = 40;
/** A colour card: the swatch, its name under it, the usage heat line. Details are in the panel, not on the card. */
export const SWATCH = { w: 128, h: 120 };
export const FAMILY_HEAD = 28;
export const SWATCH_GAP = 16;
/** Between two families on one line. */
export const FAMILY_GAP = 40;
/** Most swatches on one line of the colour board. */
export const SWATCHES_PER_ROW = 8;
/** One row of a scale board (type, spacing, radius, shadow, other). */
export const SCALE_ROW = { type: 88, spacing: 48, radius: 104, shadow: 136, other: 44 } as const;
export const SCALE_W = { type: 960, spacing: 560, radius: 560, shadow: 560, other: 720 } as const;

/** One family's piece of a line of the colour board (a long family wraps onto lines of its own). */
export interface ColorChunk {
  family: string;
  tokens: Token[];
  /** The family's first chunk: it carries the family's name. */
  first: boolean;
}

/**
 * The colour board's lines: families side by side while they fit in `SWATCHES_PER_ROW` swatches (so seven families
 * of two are one calm block, not a tall column), a family longer than a line on lines of its own.
 */
export function colorLines(fams: readonly ColorFamily[], per = SWATCHES_PER_ROW): ColorChunk[][] {
  const lines: ColorChunk[][] = [];
  let cur: ColorChunk[] = [];
  let used = 0;
  for (const f of fams) {
    if (f.tokens.length > per) {
      if (cur.length) lines.push(cur);
      cur = [];
      used = 0;
      for (let i = 0; i < f.tokens.length; i += per) lines.push([{ family: f.name, tokens: f.tokens.slice(i, i + per), first: i === 0 }]);
      continue;
    }
    if (used + f.tokens.length > per && cur.length) {
      lines.push(cur);
      cur = [];
      used = 0;
    }
    cur.push({ family: f.name, tokens: f.tokens, first: true });
    used += f.tokens.length;
  }
  if (cur.length) lines.push(cur);
  return lines;
}

const lineWidth = (line: readonly ColorChunk[]) => line.reduce((w, c) => w + c.tokens.length * SWATCH.w + (c.tokens.length - 1) * SWATCH_GAP, 0) + (line.length - 1) * FAMILY_GAP;

/** A board's size for its tokens. */
export function boardSize(b: TokenBoard): { w: number; h: number } {
  if (b.kind === "color") {
    const lines = colorLines(b.families ?? colorFamilies(b.tokens));
    return {
      w: BOARD_PAD * 2 + Math.max(SWATCH.w, ...lines.map(lineWidth)),
      h: BOARD_PAD * 2 + lines.length * (FAMILY_HEAD + SWATCH.h + SWATCH_GAP) - SWATCH_GAP,
    };
  }
  const ramp = b.kind === "type" ? typeRamp(b.tokens) : null;
  const rows = ramp ? ramp.families.length + ramp.steps.length : b.tokens.length;
  return { w: SCALE_W[b.kind], h: BOARD_PAD * 2 + BOARD_HEAD + rows * SCALE_ROW[b.kind] };
}

/** Most variant rows one sheet draws (a sheet is many live frames). */
export const MAX_SHEET_ROWS = 12;
export const SHEET_PAD = 20;
/** The sheet's name and uses, one line: its file and props are in the panel. */
export const SHEET_HEAD = 48;
export const SHEET_LABEL_W = 140;
export const SHEET_COL_HEAD = 28;
export const SHEET_CELL = { w: 240, h: 120 };

export interface SheetGrid {
  rows: GridRow[];
  cols: GridColumn[];
}

/** A sheet's grid: the variant rows detected from the component's prop types (at most `MAX_SHEET_ROWS`), the states that apply. */
export function sheetGrid(c: Pick<CatalogComponent, "props" | "extends">): SheetGrid {
  return { rows: gridRows(detectRows(c)).slice(0, MAX_SHEET_ROWS), cols: gridColumns(c) };
}

export function sheetSize(g: SheetGrid): { w: number; h: number } {
  return {
    w: SHEET_PAD * 2 + SHEET_LABEL_W + g.cols.length * SHEET_CELL.w,
    h: SHEET_PAD * 2 + SHEET_HEAD + SHEET_COL_HEAD + g.rows.length * SHEET_CELL.h,
  };
}

/** Where one cell of a sheet is, in the sheet's own coordinates. */
export function cellBox(row: number, col: number): Bounds {
  return { x: SHEET_PAD + SHEET_LABEL_W + col * SHEET_CELL.w, y: SHEET_PAD + SHEET_HEAD + SHEET_COL_HEAD + row * SHEET_CELL.h, w: SHEET_CELL.w, h: SHEET_CELL.h };
}

// ---- Layout ----

export interface SystemItem extends Bounds {
  id: string;
  kind: "board" | "sheet";
  board?: TokenBoard;
  /** A board as the canvas's token node (./canvasModel.ts `TokenGroupNode`). */
  node?: TokenGroupNode;
  component?: CatalogComponent;
  grid?: SheetGrid;
}

export interface SystemGroup extends Bounds {
  id: string;
  name: string;
  /** What the band holds: a section of tokens, or a folder of components. */
  kind: "tokens" | "components";
  items: string[];
}

/** The page's token sections, top to bottom, and the boards each holds. */
export const SECTIONS: ReadonlyArray<{ id: string; name: string; kinds: readonly BoardKind[] }> = [
  { id: "colour", name: "Colour", kinds: ["color"] },
  { id: "type", name: "Type", kinds: ["type"] },
  { id: "space", name: "Space & radius", kinds: ["spacing", "radius"] },
  { id: "elevation", name: "Elevation", kinds: ["shadow"] },
  { id: "other", name: "Other tokens", kinds: ["other"] },
];

export interface SystemLayout {
  items: SystemItem[];
  groups: SystemGroup[];
  bounds: Bounds | null;
}

/** A band is packed into rows no wider than this, in canvas px: one calm column of sections, not a sprawl. */
export const ROW_WIDTH = 2400;
export const ITEM_GAP = 64;
/** Between bands, and the room above a band for its name (drawn at one size at every zoom). */
export const GROUP_GAP = 160;
/** Bands have no frame of their own: whitespace and the section name group them. */
export const GROUP_PAD = 0;

/** The components the page draws: the shared ones (`src/components`), else the ones the app reuses. */
export function systemComponents<T extends CatalogComponent>(list: readonly T[]): T[] {
  const { shared, reused } = libraryComponents(list);
  return shared.length ? shared : reused;
}

/** Pack boxes left to right into rows no wider than `width`; each row as tall as its tallest. Positions are relative. */
export function packRows(sizes: ReadonlyArray<{ w: number; h: number }>, width = ROW_WIDTH, gap = ITEM_GAP): Array<{ x: number; y: number }> {
  const out: Array<{ x: number; y: number }> = [];
  let x = 0;
  let y = 0;
  let rowH = 0;
  for (const s of sizes) {
    if (x > 0 && x + s.w > width) {
      x = 0;
      y += rowH + gap;
      rowH = 0;
    }
    out.push({ x, y });
    x += s.w + gap;
    rowH = Math.max(rowH, s.h);
  }
  return out;
}

/** Between the tokens column and the components column. */
export const COLUMN_GAP = 240;

/**
 * Lay the page out as two columns, each read top down: the foundations on the left, one band per token section
 * (Colour, Type, Space & radius, Elevation, Other), and the components on the right, one band per folder. Each band is
 * packed into rows no wider than `ROW_WIDTH`.
 */
export function layoutSystem(boards: readonly TokenBoard[], components: readonly CatalogComponent[]): SystemLayout {
  const items: SystemItem[] = [];
  const groups: SystemGroup[] = [];
  let left = 0;
  let top = 0;
  let right = 0;
  const band = (id: string, name: string, kind: SystemGroup["kind"], made: Array<Omit<SystemItem, "x" | "y">>) => {
    if (!made.length) return;
    const at = packRows(made);
    const placed = made.map((m, i) => ({ ...m, x: left + GROUP_PAD + at[i]!.x, y: top + GROUP_PAD + at[i]!.y }) as SystemItem);
    const w = Math.max(...placed.map((p) => p.x + p.w)) - left + GROUP_PAD;
    const h = Math.max(...placed.map((p) => p.y + p.h)) - top + GROUP_PAD;
    items.push(...placed);
    groups.push({ id, name, kind, x: left, y: top, w, h, items: placed.map((p) => p.id) });
    top += h + GROUP_GAP;
    right = Math.max(right, left + w);
  };
  for (const sec of SECTIONS) {
    const mine = boards.filter((b) => sec.kinds.includes(b.kind));
    band(`group-${sec.id}`, sec.name, "tokens", mine.map((b) => ({ id: b.id, kind: "board" as const, board: b, ...boardSize(b) })));
  }
  for (const it of items) if (it.board) it.node = { id: it.id, kind: it.board.kind, tokens: it.board.tokens.map((t) => t.name), x: it.x, y: it.y, w: it.w, h: it.h };
  const bottom = groups.length ? top - GROUP_GAP : 0;
  if (groups.length) {
    left = right + COLUMN_GAP;
    top = 0;
  }
  for (const g of groupByFolder([...components])) {
    band(
      `group-${g.folder}`,
      g.folder,
      "components",
      g.components.map((c) => {
        const grid = sheetGrid(c);
        return { id: sheetId(c), kind: "sheet" as const, component: c, grid, ...sheetSize(grid) };
      }),
    );
  }
  const bounds = groups.length ? { x: 0, y: 0, w: right, h: Math.max(bottom, top - GROUP_GAP) } : null;
  return { items, groups, bounds };
}

export const sheetId = (c: Pick<CatalogComponent, "name" | "file">): string => `sheet:${c.file}#${c.name}`;

// ---- Lazy cells ----

/** At most this many cells' frames load at once: the app's dev server is not asked for every render together. */
export const MAX_CELLS_LOADING = 4;
/** A cell mounts once it is this far (in screen px) from the view, so it is ready when it arrives. */
export const MOUNT_MARGIN = 400;
/** Below this zoom a cell is too small to read: it does not start (one already started stays). */
export const MIN_CELL_ZOOM = 0.12;

export interface CellRef extends Bounds {
  /** `<sheet id>|<row>|<col>`. */
  id: string;
}

/** Every cell of every sheet, in canvas coordinates. */
export function cellsOf(items: readonly SystemItem[]): CellRef[] {
  const out: CellRef[] = [];
  for (const it of items) {
    if (it.kind !== "sheet" || !it.grid) continue;
    it.grid.rows.forEach((_, r) =>
      it.grid!.cols.forEach((_, c) => {
        const b = cellBox(r, c);
        out.push({ id: cellKey(it.id, r, c), x: it.x + b.x, y: it.y + b.y, w: b.w, h: b.h });
      }),
    );
  }
  return out;
}

export const cellKey = (sheet: string, row: number, col: number): string => `${sheet}|${row}|${col}`;

/** Is the box within `margin` screen px of the view? */
export function nearView(b: Bounds, cam: Camera, vw: number, vh: number, margin = MOUNT_MARGIN): boolean {
  const x0 = cam.x + b.x * cam.zoom;
  const y0 = cam.y + b.y * cam.zoom;
  const x1 = x0 + b.w * cam.zoom;
  const y1 = y0 + b.h * cam.zoom;
  return x1 >= -margin && y1 >= -margin && x0 <= vw + margin && y0 <= vh + margin;
}

/**
 * Which cells to mount next: of the cells near the view and not mounted yet, as many as `max` leaves free beside the
 * `loading` ones, nearest the middle of the view first. Mounted cells are never unmounted (an iframe that goes reloads
 * its app), so panning back never reloads anything. Nothing new starts while zoomed out below `MIN_CELL_ZOOM`.
 */
export function cellsToMount(cells: readonly CellRef[], mounted: ReadonlySet<string>, loading: number, cam: Camera, vw: number, vh: number, max = MAX_CELLS_LOADING): string[] {
  const free = max - loading;
  if (free <= 0 || vw <= 0 || vh <= 0 || cam.zoom < MIN_CELL_ZOOM) return [];
  const cx = (vw / 2 - cam.x) / cam.zoom;
  const cy = (vh / 2 - cam.y) / cam.zoom;
  return cells
    .filter((c) => !mounted.has(c.id) && nearView(c, cam, vw, vh))
    .map((c) => ({ id: c.id, d: Math.hypot(c.x + c.w / 2 - cx, c.y + c.h / 2 - cy) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, free)
    .map((c) => c.id);
}

// ---- Selection and asking ----

/** What is selected on the page: a token or a component. The omnibar targets it. */
export type SystemTarget = { kind: "token"; token: Token } | { kind: "component"; component: CatalogComponent };

export const targetLabel = (t: SystemTarget): string => (t.kind === "token" ? t.token.name : `<${t.component.name}>`);
export const targetDetail = (t: SystemTarget): string => (t.kind === "token" ? t.token.value : `${t.component.file}:${t.component.line}`);

/**
 * The prompt the agent gets for a change asked with a token or component selected: what to change, and that the
 * change is made at its definition so every screen that uses it follows.
 */
export function systemPrompt(t: SystemTarget, text: string): string {
  const ask = text.trim();
  if (t.kind === "token") {
    return `Change the design token ${t.token.name} (now \`${t.token.value}\`, defined in ${t.token.file}): ${ask}. Change its definition only, so every screen that uses it follows; don't touch the places that use it.`;
  }
  return `Change the component <${t.component.name}> (${t.component.file}): ${ask}. Change the component's own definition, so every screen that uses it follows; keep its props as they are unless asked.`;
}

/** The routes whose page file is one of these files: where a component's call sites are on screen. */
export function routesInFiles<R extends { path: string; file: string }>(routes: readonly R[], files: readonly string[]): R[] {
  const norm = (f: string) => f.replace(/\\/g, "/");
  const set = files.map(norm);
  return routes.filter((r) => set.some((f) => f === norm(r.file) || f.endsWith(`/${norm(r.file)}`) || norm(r.file).endsWith(`/${f}`)));
}
