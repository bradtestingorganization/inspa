/**
 * Gradients and shadows as the Design panel edits them: read out of what the browser computed, and written back as CSS.
 * A picture, a pattern or several layers are read as null: the panel leaves those as the code has them.
 */

export interface Stop {
  color: string;
  /** 0 to 100. */
  at: number;
}

export interface Gradient {
  kind: "linear" | "radial";
  /** A linear one's direction in degrees: 0 up, 90 to the right. */
  angle: number;
  /** What a radial one says before its colours (`circle at 50% 50%`), kept as it is. */
  shape: string;
  /** How its colours blend (`in oklab`), kept as it is. */
  blend: string;
  stops: Stop[];
}

const SIDES: Record<string, number> = {
  "to top": 0,
  "to top right": 45,
  "to right top": 45,
  "to right": 90,
  "to bottom right": 135,
  "to right bottom": 135,
  "to bottom": 180,
  "to bottom left": 225,
  "to left bottom": 225,
  "to left": 270,
  "to top left": 315,
  "to left top": 315,
};

/** `a, b(c, d)` at its top-level commas. */
export function layersOf(value: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "(") depth++;
    else if (value[i] === ")") depth--;
    else if (value[i] === "," && depth === 0) {
      out.push(value.slice(from, i).trim());
      from = i + 1;
    }
  }
  return [...out, value.slice(from).trim()].filter(Boolean);
}

const isPaint = (v: string) => /^(#|(rgb|hsl|hwb|lab|lch|oklab|oklch|color|color-mix|var)a?\(|(?!circle$|ellipse$)[a-z]+$)/i.test(v);

export function parseGradient(value: string | undefined): Gradient | null {
  const m = /^(linear|radial)-gradient\((.*)\)$/is.exec((value ?? "").trim());
  if (!m || layersOf(value!).length !== 1) return null;
  const parts = layersOf(m[2]!);
  const kind = m[1]!.toLowerCase() as Gradient["kind"];
  const out: Gradient = { kind, angle: 180, shape: "", blend: "", stops: [] };
  const paints = parts.map((p) => /^(.*?)((?:\s+-?[\d.]+%)*)$/s.exec(p)!);
  if (!isPaint(paints[0]?.[1] ?? "")) {
    const blend = /(?:^|\s)(in\s+[a-z0-9-]+(?:\s+(?:shorter|longer|increasing|decreasing)\s+hue)?)(?=\s|$)/i.exec(parts[0]!);
    out.blend = blend?.[1] ?? "";
    const rest = parts[0]!
      .replace(blend?.[1] ?? "", "")
      .trim()
      .replace(/\s+/g, " ")
      .toLowerCase();
    if (kind === "radial") out.shape = rest;
    else if (rest) {
      const turn = /^(-?[\d.]+)(deg|turn)$/.exec(rest);
      const angle = turn ? Number(turn[1]) * (turn[2] === "turn" ? 360 : 1) : SIDES[rest];
      if (angle === undefined) return null;
      out.angle = ((Math.round(angle) % 360) + 360) % 360;
    }
    paints.shift();
  }
  const at: Array<number | null> = [];
  for (const p of paints) {
    if (!isPaint(p[1]!)) return null;
    const places = p[2]!.trim().split(/\s+/).filter(Boolean).map(parseFloat);
    // `red 0% 50%` is the same colour at both.
    for (const x of places.length ? places : [null]) {
      out.stops.push({ color: p[1]!, at: 0 });
      at.push(x);
    }
  }
  if (out.stops.length < 2) return null;
  // Where it doesn't say, the first is at the start, the last at the end, and the ones between are spread evenly.
  at[0] ??= 0;
  at[at.length - 1] ??= 100;
  for (let i = 1; i < at.length; i++) {
    if (at[i] !== null) continue;
    const next = at.findIndex((x, j) => j > i && x !== null);
    at[i] = at[i - 1]! + (at[next]! - at[i - 1]!) / (next - i + 1);
  }
  out.stops.forEach((s, i) => (s.at = Math.round(at[i]! * 100) / 100));
  return out;
}

/** The gradient as CSS; `paint` says what a stop's colour is there (its token, or the colour itself). */
export function gradientCss(g: Gradient, paint: (color: string) => string = (c) => c): string {
  const lead = [g.kind === "linear" ? `${g.angle}deg` : g.shape, g.blend].filter(Boolean).join(" ");
  // A start at 0% and an end at 100% go without saying.
  const stops = [...g.stops]
    .sort((a, b) => a.at - b.at)
    .map((s, i, all) => (s.at === (i === 0 ? 0 : i === all.length - 1 ? 100 : null) ? paint(s.color) : `${paint(s.color)} ${s.at}%`));
  return `${g.kind}-gradient(${[...(lead ? [lead] : []), ...stops].join(", ")})`;
}

/** A colour for a stop added at `at`: the nearest one's. */
export function addStop(g: Gradient, at: number): Gradient {
  const near = [...g.stops].sort((a, b) => Math.abs(a.at - at) - Math.abs(b.at - at))[0]!;
  return { ...g, stops: [...g.stops, { color: near.color, at }] };
}

/** The middle of the widest space between two stops: where + puts one. */
export function widestGap(g: Gradient): number {
  const at = [...g.stops.map((s) => s.at)].sort((a, b) => a - b);
  let best = { size: -1, mid: 50 };
  for (let i = 1; i < at.length; i++) {
    const size = at[i]! - at[i - 1]!;
    if (size > best.size) best = { size, mid: Math.round((at[i]! + at[i - 1]!) / 2) };
  }
  return best.mid;
}

export interface Shadow {
  x: number;
  y: number;
  blur: number;
  spread: number;
  color: string;
  inset: boolean;
}

/** A shadow that is one layer you can see (Tailwind adds clear ones around it); null for more, or none. */
export function parseShadow(value: string | undefined): Shadow | null {
  const seen = layersOf(value ?? "").filter((l) => l !== "none" && !/rgba\(0, 0, 0, 0\)|transparent/.test(l));
  if (seen.length !== 1) return null;
  const inset = /(^|\s)inset(\s|$)/.test(seen[0]!);
  const rest = seen[0]!.replace(/(^|\s)inset(?=\s|$)/, " ");
  const sizes = [...rest.matchAll(/(?:^|\s)(-?[\d.]+)(?:px)?(?=\s|$)/g)];
  const color = sizes.reduce((s, m) => s.replace(m[0], " "), rest).trim();
  if (sizes.length < 2 || !color || !isPaint(color)) return null;
  const [x, y, blur = 0, spread = 0] = sizes.map((m) => Number(m[1]));
  return { x: x!, y: y!, blur, spread, color, inset };
}

export function shadowCss(s: Shadow, paint: (color: string) => string = (c) => c): string {
  const sizes = [s.x, s.y, s.blur, ...(s.spread ? [s.spread] : [])].map((n) => (n ? `${n}px` : "0"));
  return [...(s.inset ? ["inset"] : []), ...sizes, paint(s.color)].join(" ");
}
