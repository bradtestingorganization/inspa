/**
 * The explore project's first draft (#1794; master doc › PF-Explore, P0-12 "An explore project starts from your design
 * system"): Start exploring lays out one drawn frame, "Explore · <project>", seeded with a component sheet (each of the
 * repo's components once, as the Library lists it, with its own default props) and a token strip (colour, type,
 * spacing). Pure: it returns the scene ops; the caller applies them to the canvas scene, which a repo design keeps on
 * the explore ref, so nothing in the project changes until Make it real.
 */
import type { Layer, SceneOp } from "@inspa/protocol";

export interface ExploreSeedInput {
  /** The open project's name ("Ledgerly"); empty when unknown. */
  project: string;
  /** Each component as the Library lists it; `props`: what its Default cell renders with (required props filled). */
  components: ReadonlyArray<{ name: string; file: string; props?: Record<string, string | boolean> }>;
  tokens: ReadonlyArray<{ name: string; value: string }>;
}

/** The seeded frame's size and the component cells inside it. */
export const SEED_W = 1280;
const PAD = 40;
const CELL = { w: 360, h: 240 };
const GAP = 24;
const COLS = 3;
const SWATCH = { w: 132, h: 56 };
const LABEL_H = 18;
const HEADING_H = 24;
const MAX = { components: 60, colours: 32, type: 8, spacing: 12 };

const COLOUR_VALUE = /^(#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(|oklab\(|lab\(|lch\(|color\()/i;
const LENGTH = /^(-?\d*\.?\d+)(px|rem|em)$/i;

/** The frame's name: "Explore · Ledgerly", or "Explore" when the project has no name yet. */
export const exploreDraftName = (project: string): string => (project.trim() ? `Explore · ${project.trim()}` : "Explore");

const cssName = (n: string) => (n.startsWith("--") ? n : `--${n}`);
const px = (v: string): number | null => {
  const m = LENGTH.exec(v.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return m[2]!.toLowerCase() === "px" ? n : n * 16;
};

/** The tokens the strip shows, by kind, each name once (a theme's override of the same name is not a second token). */
export function tokenStrip(tokens: ExploreSeedInput["tokens"]): {
  colours: string[];
  type: Array<{ name: string; value: string }>;
  spacing: Array<{ name: string; px: number }>;
  family: string | null;
} {
  const seen = new Set<string>();
  const colours: string[] = [];
  const type: Array<{ name: string; value: string }> = [];
  const spacing: Array<{ name: string; px: number }> = [];
  let family: string | null = null;
  for (const t of tokens) {
    const name = cssName(t.name);
    if (seen.has(name)) continue;
    seen.add(name);
    const v = t.value.trim();
    const lower = name.toLowerCase();
    if (/font-(family|sans|body|text)\b/.test(lower) || (/^--font-[a-z]+$/.test(lower) && /[a-z]/i.test(v) && !px(v) && !/^\d+$/.test(v))) {
      if (!family || /sans|body/.test(lower)) family = name;
      continue;
    }
    if (COLOUR_VALUE.test(v) || (/colou?r/.test(lower) && !px(v))) {
      if (colours.length < MAX.colours) colours.push(name);
    } else if (/(font-size|text|type|fs)-/.test(lower) && px(v) !== null) {
      if (type.length < MAX.type) type.push({ name, value: v });
    } else if (/(space|spacing|gap|gutter)/.test(lower) && px(v) !== null) {
      if (spacing.length < MAX.spacing) spacing.push({ name, px: px(v)! });
    }
  }
  return { colours, type, spacing, family };
}

/**
 * The ops that draw the explore draft with its top-left at `at` (canvas px): one top-level frame, then its children.
 * `id` makes each layer's id (the editor's `newLayerId`; tests pass a counter). Returns the frame's id with the ops.
 */
export function exploreSeedOps(input: ExploreSeedInput, at: { x: number; y: number }, id: () => string): { frame: string; ops: SceneOp[] } {
  const frame = id();
  const kids: Layer[] = [];
  const text = (t: string, x: number, y: number, w: number, h: number, extra: Partial<Extract<Layer, { kind: "text" }>> = {}): void => {
    kids.push({ id: id(), kind: "text", name: t, parent: frame, box: { x, y, w, h }, text: t, ...extra });
  };
  const inner = SEED_W - PAD * 2;
  let y = PAD;

  // The component sheet: each component once, at its own defaults (the Library's render of it).
  const components = input.components.slice(0, MAX.components);
  text(components.length ? "Components" : "Components: none found in this project yet", PAD, y, inner, HEADING_H, { bold: true });
  y += HEADING_H + 12;
  components.forEach((c, i) => {
    const col = i % COLS;
    const row = Math.floor(i / COLS);
    kids.push({
      id: id(),
      kind: "component",
      name: c.name,
      parent: frame,
      box: { x: PAD + col * (CELL.w + GAP), y: y + row * (CELL.h + GAP), ...CELL },
      component: c.name,
      from: c.file,
      ...(c.props && Object.keys(c.props).length ? { props: { ...c.props } } : {}),
    });
  });
  if (components.length) y += Math.ceil(components.length / COLS) * (CELL.h + GAP) + 16;

  // The token strip: colour swatches, type sizes, spacing steps.
  const strip = tokenStrip(input.tokens);
  if (strip.colours.length) {
    text("Colour", PAD, y, inner, HEADING_H, { bold: true });
    y += HEADING_H + 8;
    const per = Math.max(1, Math.floor((inner + 12) / (SWATCH.w + 12)));
    strip.colours.forEach((name, i) => {
      const x = PAD + (i % per) * (SWATCH.w + 12);
      const top = y + Math.floor(i / per) * (SWATCH.h + LABEL_H + 16);
      kids.push({
        id: id(),
        kind: "rect",
        name,
        parent: frame,
        box: { x, y: top, ...SWATCH },
        style: { fill: { token: name }, radius: { value: "6px" }, stroke: { value: "currentColor" }, strokeWidth: 0.5 },
      });
      text(name, x, top + SWATCH.h + 4, SWATCH.w, LABEL_H - 4);
    });
    y += Math.ceil(strip.colours.length / per) * (SWATCH.h + LABEL_H + 16) + 8;
  }
  if (strip.type.length) {
    text("Type", PAD, y, inner, HEADING_H, { bold: true });
    y += HEADING_H + 8;
    for (const t of strip.type) {
      const size = Math.min(64, Math.max(10, px(t.value) ?? 16));
      const h = Math.ceil(size * 1.4);
      const fam = strip.family ? `var(${strip.family}, sans-serif)` : "sans-serif";
      text(`Aa ${t.name} · ${t.value}`, PAD, y, inner, h, { typeStyle: { value: `var(${t.name}) / 1.3 ${fam}` } });
      y += h + 8;
    }
    y += 8;
  }
  if (strip.spacing.length) {
    text("Spacing", PAD, y, inner, HEADING_H, { bold: true });
    y += HEADING_H + 8;
    for (const s of strip.spacing) {
      const w = Math.min(inner - 200, Math.max(1, s.px));
      kids.push({
        id: id(),
        kind: "rect",
        name: s.name,
        parent: frame,
        box: { x: PAD, y: y + 2, w, h: 12 },
        style: { fill: { value: "currentColor" }, opacity: 0.6 },
      });
      text(`${s.name} · ${s.px}px`, PAD + w + 12, y, 240, 16);
      y += 24;
    }
  }
  const h = Math.max(400, y + PAD);
  const ops: SceneOp[] = [
    {
      op: "create",
      layer: {
        id: frame,
        kind: "frame",
        name: exploreDraftName(input.project),
        parent: null,
        box: { x: Math.round(at.x), y: Math.round(at.y), w: SEED_W, h },
        layout: { mode: "free" },
      },
    },
    ...kids.map((layer): SceneOp => ({ op: "create", layer })),
  ];
  return { frame, ops };
}
