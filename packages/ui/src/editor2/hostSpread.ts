/**
 * Spread is your view only (E04 FR-7: "Spread is your view only; teammates still see one frame").
 *
 * Which screens this person has spread, and into which states, lives in this browser, never in the layout file: the
 * frames are composed from the layout plus this record (`withSpread`, run by `docOf` and `factsOf`), so the layout on
 * disk never changes when someone spreads or collapses. Spreading makes room in the view only (`setScreenStates` moves
 * the screens the row would cover); Collapse drops the record, so those screens are back where the file has them.
 *
 * A screen's entry is its spread states; an empty list means "folded in my view" (it also hides a row of states an
 * older layout saved). No entry means the layout decides.
 */
import { extentWidth, screenTitle, setScreenStates, STATE_GAP, stateLabel, type Screen, type WorkspaceDoc } from "../canvasModel.js";

const KEY = "inspa.editor.spread";

export type SpreadRecord = Record<string, string[]>;

/** This person's spread, by screen id. Empty when storage is blocked or holds something else. */
export function readSpread(): SpreadRecord {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}") as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const out: SpreadRecord = {};
    for (const [id, list] of Object.entries(v)) if (Array.isArray(list)) out[id] = list.filter((s): s is string => typeof s === "string");
    return out;
  } catch {
    return {};
  }
}

/** Spread `screen` into `states` in this person's view, or fold it back (`[]`). */
export function setSpread(screen: string, states: readonly string[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...readSpread(), [screen]: [...states] }));
  } catch {
    /* kept for nobody: the view stays as the layout says */
  }
}

/** The layout as this person sees it: each spread screen with its row of states, made room for; each folded one without. */
export function withSpread(ws: WorkspaceDoc, spread: SpreadRecord = readSpread(), axes: Record<string, SpreadAxes> = readAxes()): WorkspaceDoc {
  let out = ws;
  for (const [id, states] of Object.entries(spread)) out = setScreenStates(out, id, states);
  return withAxesRoom(out, axes);
}

// ---- Spread sizes and themes (FR-7: it "fans the selected frame's states, sizes (every breakpoint) or themes out") ----

const AXES_KEY = "inspa.editor.spread.axes";

/** The app themes a frame can be spread into (System is whichever of these the person's machine picks). */
export type SpreadTheme = "light" | "dark";

/** A screen spread by size (each width in CSS px) or by theme, in this person's view. */
export interface SpreadAxes {
  sizes?: number[];
  themes?: SpreadTheme[];
  /**
   * States × sizes in one Spread: under the size row, one row per spread state, each state at every width, so the
   * sizes are columns and the states are rows (`<screen>~state-<s>~size-<w>`), 80 px apart.
   */
  grid?: boolean;
}

/** This person's size and theme spreads, by screen id. Empty when storage is blocked or holds something else. */
export function readAxes(): Record<string, SpreadAxes> {
  try {
    const v = JSON.parse(localStorage.getItem(AXES_KEY) ?? "{}") as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const out: Record<string, SpreadAxes> = {};
    for (const [id, a] of Object.entries(v as Record<string, unknown>)) {
      if (!a || typeof a !== "object") continue;
      const { sizes, themes, grid } = a as SpreadAxes;
      const s = Array.isArray(sizes) ? [...new Set(sizes.filter((w) => Number.isInteger(w) && w > 0))] : [];
      const t = Array.isArray(themes) ? [...new Set(themes.filter((x) => x === "light" || x === "dark"))] : [];
      if (s.length || t.length)
        out[id] = { ...(s.length ? { sizes: s } : {}), ...(t.length ? { themes: t } : {}), ...(grid === true && s.length ? { grid: true } : {}) };
    }
    return out;
  } catch {
    return {};
  }
}

/** Spread `screen` by these sizes or themes in this person's view, or drop its size and theme spread (`null`). */
export function setAxes(screen: string, axes: SpreadAxes | null): void {
  try {
    const all = readAxes();
    if (axes && (axes.sizes?.length || axes.themes?.length)) all[screen] = axes;
    else delete all[screen];
    localStorage.setItem(AXES_KEY, JSON.stringify(all));
  } catch {
    /* kept for nobody: the view stays as the layout says */
  }
}

/** One frame of a size or theme spread: the screen at `viewport` px wide, in `theme`. `x`/`y`/`w`/`h` in canvas px. */
export interface AxisFrame {
  id: string;
  screen: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
  viewport: number;
  theme: "light" | "dark" | "system";
  /** A states × sizes cell's data state (`grid`); absent for a size or theme frame, which shows the screen's own. */
  state?: string;
}

const themeName = (t: SpreadTheme) => (t === "dark" ? "Dark" : "Light");

/**
 * Screen `s`'s size and theme frames: a row to the right of its states and pins (`extentWidth`), 80 px apart and
 * top-aligned. A size frame is the screen at that width (one per breakpoint); a theme frame is the screen at its own
 * width in that theme. Their ids are `<screen>~size-<w>` and `<screen>~theme-<t>`, so they move and go with the screen.
 */
export function axisFrames(s: Screen, axes: SpreadAxes | undefined): AxisFrame[] {
  if (!axes) return [];
  const out: AxisFrame[] = [];
  let x = s.x + extentWidth(s) + STATE_GAP;
  const theme = s.theme === "light" || s.theme === "dark" ? s.theme : "system";
  for (const w of axes.sizes ?? []) {
    out.push({ id: `${s.id}~size-${w}`, screen: s.id, label: `${screenTitle(s)} · ${w}`, x, y: s.y, w, h: s.h, viewport: w, theme });
    x += w + STATE_GAP;
  }
  // States × sizes: each spread state is a row under the size row, its cells in the size columns.
  if (axes.grid && axes.sizes?.length) {
    const cols = out.slice();
    (s.states ?? []).forEach((state, i) => {
      const y = s.y + (i + 1) * (s.h + STATE_GAP);
      for (const c of cols)
        out.push({
          id: `${s.id}~state-${state}~size-${c.viewport}`,
          screen: s.id,
          label: `${stateLabel(state)} · ${c.viewport}`,
          x: c.x,
          y,
          w: c.w,
          h: s.h,
          viewport: c.viewport,
          theme,
          state,
        });
    });
  }
  for (const t of axes.themes ?? []) {
    out.push({ id: `${s.id}~theme-${t}`, screen: s.id, label: `${screenTitle(s)} · ${themeName(t)}`, x, y: s.y, w: s.w, h: s.h, viewport: s.w, theme: t });
    x += s.w + STATE_GAP;
  }
  return out;
}

/**
 * The layout with room made for each size or theme row, in this person's view only: a screen the row covers moves
 * right, past it, and so on for what that one then covers, left to right. Collapse drops the record, so they are back.
 */
export function withAxesRoom(ws: WorkspaceDoc, axes: Record<string, SpreadAxes>): WorkspaceDoc {
  let screens = ws.screens;
  for (const [id, a] of Object.entries(axes)) {
    const s = screens.find((x) => x.id === id);
    const row = s ? axisFrames(s, a) : [];
    if (!s || !row.length) continue;
    const right = Math.max(...row.map((r) => r.x + r.w));
    const bottom = Math.max(s.y + s.h, ...row.map((r) => r.y + r.h));
    const fixed: Box[] = [{ x: s.x, y: s.y, w: right - s.x, h: bottom - s.y }];
    for (const o of screens.filter((x) => x.id !== id && x.x + extentWidth(x) > s.x).sort((p, q) => p.x - q.x)) {
      let cur = o;
      for (let guard = 0; guard <= fixed.length; guard++) {
        const hit = fixed.find((f) => overlap(boxOf(cur), f));
        if (!hit) break;
        cur = { ...cur, x: Math.round(hit.x + hit.w + STATE_GAP) };
      }
      if (cur !== o) {
        const at = cur;
        screens = screens.map((x) => (x.id === o.id ? at : x));
      }
      fixed.push(boxOf(cur));
    }
  }
  return screens === ws.screens ? ws : { ...ws, screens };
}

type Box = { x: number; y: number; w: number; h: number };
const boxOf = (s: Screen): Box => ({ x: s.x, y: s.y, w: extentWidth(s), h: s.h });
const overlap = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
