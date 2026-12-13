/**
 * Figma on-ramp, variables (#557, was #451; master doc › Product features › Explore without Figma, P1-1): Figma
 * variables come in as token proposals, diffed against the repo's tokens and accepted per token. The repo stays the
 * design system's source of truth; nothing is ever written back to Figma (only `GET` requests, as in
 * `figma-import.ts`).
 *
 * - {@link fetchFigmaVariables} reads `GET /v1/files/:key/variables/local` with the user's token.
 * - {@link figmaTokenProposals} turns each variable (its collection's default mode) into a CSS custom property
 *   (`color/brand/primary` → `--color-brand-primary`) and diffs it: `new` (the repo has no such token), `changed`
 *   (same kind, another value), `conflict` (the repo's token is another kind, e.g. a colour where Figma has a size,
 *   or an alias of another token: accepting would change what it means, so it is settled in code, not here) or
 *   `same`.
 * - {@link acceptTokenProposals} writes the accepted `new` and `changed` ones to the tokens file as one session step.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { discoverTokens, loadConfig } from "./context.js";
import { assertInDesignerScope } from "./designer-scope.js";
import { setTokenModeValueInCss, setTokenValueInCss, TokenValueError, tokenValueFile } from "./edit/token-value.js";
import { FIGMA_API, FigmaImportError, type FigmaFetch } from "./figma-import.js";
import { checkpoint, type Checkpoint, type Session } from "./session/session.js";
import { addTokenToCss, tokensWriteFile, tokenValueProblem } from "./tokens-write.js";

interface FigmaColor {
  r: number;
  g: number;
  b: number;
  a?: number;
}
type FigmaValue = FigmaColor | number | string | boolean | { type: "VARIABLE_ALIAS"; id: string };

/** The subset of `GET /v1/files/:key/variables/local` the on-ramp reads. */
export interface FigmaVariablesResponse {
  meta: {
    variables: Record<
      string,
      {
        id: string;
        name: string;
        resolvedType: "COLOR" | "FLOAT" | "STRING" | "BOOLEAN";
        variableCollectionId: string;
        valuesByMode: Record<string, FigmaValue>;
        remote?: boolean;
      }
    >;
    variableCollections: Record<string, { id: string; name: string; defaultModeId: string; modes?: Array<{ modeId: string; name: string }> }>;
  };
}

/** Read a file's local variables. Read-only. */
export async function fetchFigmaVariables(fileKey: string, opts: { token: string; fetch?: FigmaFetch }): Promise<FigmaVariablesResponse> {
  const token = String(opts.token ?? "").trim();
  if (!token) throw new FigmaImportError("no-token", "Add your Figma token in Settings › Connections first");
  if (!/^[A-Za-z0-9]+$/.test(fileKey)) throw new FigmaImportError("bad-link", "That isn't a Figma file");
  const fetchFn = opts.fetch ?? (globalThis.fetch as unknown as FigmaFetch);
  const res = await fetchFn(`${FIGMA_API}/v1/files/${fileKey}/variables/local`, { method: "GET", headers: { "X-Figma-Token": token } });
  if (res.status === 401 || res.status === 403)
    throw new FigmaImportError("figma", "Figma refused the token reading the file's variables: check it in Settings › Connections");
  if (!res.ok) throw new FigmaImportError("figma", `Figma answered ${res.status} reading the file's variables`);
  const body = (await res.json()) as FigmaVariablesResponse;
  if (!body?.meta?.variables) throw new FigmaImportError("figma", "Figma sent no variables for that file");
  return body;
}

export type TokenProposalStatus = "new" | "changed" | "conflict" | "same";

/** One non-default mode of a proposal (a theme id such as `dark`): Figma's value and the repo's, if it has one. */
export interface TokenModeProposal {
  value: string;
  current?: string;
}

/** A repo token as the diff reads it: the base value and its theme values. */
export interface RepoToken {
  name: string;
  value: string;
  themes?: Record<string, string>;
}
type Kind = "color" | "dimension" | "other";

export interface TokenProposal {
  /** The Figma variable's name, e.g. `color/brand/primary`. */
  figma: string;
  /** The CSS custom property it becomes, e.g. `--color-brand-primary`. */
  name: string;
  value: string;
  status: TokenProposalStatus;
  /** The repo's value, for `changed`, `conflict` and `same`. */
  current?: string;
  /** Why it is a conflict, for the designer. */
  reason?: string;
  /**
   * Figma's other modes, by repo theme id (`Dark` → `dark`), only for themes the repo already has. `value` above is
   * the collection's default mode, which lands as the base (`:root`) value.
   */
  modes?: Record<string, TokenModeProposal>;
}

/** `color/Brand Primary` → `--color-brand-primary`. */
export function figmaVariableToCssName(name: string): string {
  const slug = name
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `--${slug}`;
}

const hex2 = (n: number) =>
  Math.round(Math.max(0, Math.min(1, n)) * 255)
    .toString(16)
    .padStart(2, "0");

function cssValue(v: FigmaValue, type: string, byId: Map<string, string>): string | null {
  if (v && typeof v === "object" && "type" in v && v.type === "VARIABLE_ALIAS") {
    const target = byId.get(v.id);
    return target ? `var(${target})` : null;
  }
  if (type === "COLOR" && v && typeof v === "object" && "r" in v) {
    const a = v.a ?? 1;
    return `#${hex2(v.r)}${hex2(v.g)}${hex2(v.b)}${a < 1 ? hex2(a) : ""}`;
  }
  if (type === "FLOAT" && typeof v === "number") return v === 0 ? "0" : `${Number(v.toFixed(3))}px`;
  if (type === "STRING" && typeof v === "string") return v;
  return null;
}

function kindOf(value: string): Kind {
  const v = value.trim().toLowerCase();
  if (/^#[0-9a-f]{3,8}$/.test(v) || /^(rgb|rgba|hsl|hsla|oklch|oklab|lab|lch|color)\(/.test(v)) return "color";
  if (/^-?\d*\.?\d+(px|rem|em|%)?$/.test(v)) return "dimension";
  return "other";
}

const norm = (v: string) => v.trim().toLowerCase().replace(/\s+/g, " ");

/** A value Figma has, as the CSS custom property it would become: what {@link diffTokenCandidates} diffs. */
export interface TokenCandidate {
  figma: string;
  name: string;
  value: string;
  /** Values in the variable's other modes, by theme id (`Dark` → `dark`). Styles have none. */
  modes?: Record<string, string>;
}

/** A Figma mode name as a repo theme id: `Dark` → `dark`, `High Contrast` → `high-contrast`. Empty when nothing is left. */
export function figmaModeToThemeId(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Each variable as a candidate: its collection's default mode is the value, and every other named mode (the
 * collection's `modes`) goes in `modes` by theme id. Booleans and remote (library) variables are skipped.
 */
export function figmaVariableCandidates(vars: FigmaVariablesResponse): TokenCandidate[] {
  const all = Object.values(vars.meta.variables).filter((v) => !v.remote && v.resolvedType !== "BOOLEAN");
  const byId = new Map(all.map((v) => [v.id, figmaVariableToCssName(v.name)]));
  const out: TokenCandidate[] = [];
  for (const v of all) {
    const coll = vars.meta.variableCollections[v.variableCollectionId];
    const mode = coll?.defaultModeId;
    const raw = mode !== undefined ? v.valuesByMode[mode] : Object.values(v.valuesByMode)[0];
    const value = raw === undefined ? null : cssValue(raw, v.resolvedType, byId);
    if (value === null) continue;
    const modes: Record<string, string> = {};
    for (const m of coll?.modes ?? []) {
      const theme = figmaModeToThemeId(m.name);
      if (m.modeId === mode || !theme || theme === "base" || theme === "all" || theme in modes) continue;
      const other = v.valuesByMode[m.modeId];
      const css = other === undefined ? null : cssValue(other, v.resolvedType, byId);
      if (css !== null) modes[theme] = css;
    }
    out.push({ figma: v.name, name: byId.get(v.id)!, value, ...(Object.keys(modes).length ? { modes } : {}) });
  }
  return out;
}

/**
 * Every Figma variable (its collection's default mode) as a token proposal, diffed against the repo's tokens.
 * Booleans and remote (library) variables are skipped.
 */
export function figmaTokenProposals(vars: FigmaVariablesResponse, repoTokens: readonly RepoToken[]): TokenProposal[] {
  return diffTokenCandidates(figmaVariableCandidates(vars), repoTokens);
}

/**
 * Diff candidates (variables, styles or both; the first of a name wins) against the repo's tokens.
 *
 * Modes: a Figma mode counts only when some repo token has that theme, so a repo with no dark block never sees
 * Figma's Dark (it can't turn every token `changed`, and accepting couldn't write it anyway). A token whose base
 * matches but whose dark value differs, or is missing in the repo, is `changed`. Conflicts are judged on the base
 * value only.
 */
export function diffTokenCandidates(candidates: readonly TokenCandidate[], repoTokens: readonly RepoToken[]): TokenProposal[] {
  const repo = new Map<string, RepoToken>();
  const themes = new Set<string>();
  for (const t of repoTokens) {
    if (!repo.has(t.name)) repo.set(t.name, t);
    for (const k of Object.keys(t.themes ?? {})) themes.add(k);
  }
  const out: TokenProposal[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    if (seen.has(c.name)) continue;
    seen.add(c.name);
    const { name, value } = c;
    const have = repo.get(name);
    const current = have?.value;
    const modes: Record<string, TokenModeProposal> = {};
    let modeDiffers = false;
    for (const [theme, v] of Object.entries(c.modes ?? {})) {
      if (!themes.has(theme)) continue;
      const cur = have?.themes?.[theme];
      // No override in the repo means the theme inherits the base: a Figma mode equal to Figma's base is no change.
      if (cur === undefined && norm(v) === norm(value)) continue;
      modes[theme] = cur === undefined ? { value: v } : { value: v, current: cur };
      if (cur === undefined || norm(cur) !== norm(v)) modeDiffers = true;
    }
    const base = { figma: c.figma, name, value, ...(Object.keys(modes).length ? { modes } : {}) };
    if (current === undefined) out.push({ ...base, status: "new" });
    else if (norm(current) === norm(value) && !modeDiffers) out.push({ ...base, status: "same", current });
    else if (/^var\(/.test(current.trim()) && !/^var\(/.test(value))
      out.push({ ...base, status: "conflict", current, reason: `${name} is an alias in the repo (${current}); change it in code` });
    else if (kindOf(current) !== kindOf(value))
      out.push({ ...base, status: "conflict", current, reason: `${name} is a ${kindOf(current)} in the repo and a ${kindOf(value)} in Figma` });
    else out.push({ ...base, status: "changed", current });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function repoTokensOf(root: string): RepoToken[] {
  try {
    return discoverTokens(root, loadConfig(root)).tokens;
  } catch {
    return []; // No tokens yet: everything is new.
  }
}

/** {@link figmaTokenProposals} against the project's own tokens. */
export function figmaTokenProposalsFor(root: string, vars: FigmaVariablesResponse): TokenProposal[] {
  return figmaTokenProposals(vars, repoTokensOf(root));
}

/** {@link diffTokenCandidates} against the project's own tokens. */
export function figmaCandidateProposalsFor(root: string, candidates: readonly TokenCandidate[]): TokenProposal[] {
  return diffTokenCandidates(candidates, repoTokensOf(root));
}

// ---- styles -------------------------------------------------------------

interface FigmaPaint {
  type: string;
  visible?: boolean;
  opacity?: number;
  color?: FigmaColor;
}

/** The subset of a style's node (`GET /v1/files/:key/nodes`) the on-ramp reads. */
export interface FigmaStyleNode {
  name: string;
  fills?: FigmaPaint[];
  style?: { fontFamily?: string; fontWeight?: number; fontSize?: number; lineHeightPx?: number; letterSpacing?: number };
}

export interface FigmaStyles {
  styles: Array<{ node_id: string; name: string; style_type: "FILL" | "TEXT" | "EFFECT" | "GRID" | string }>;
  nodes: Record<string, FigmaStyleNode | undefined>;
}

/**
 * Figma styles as candidates. Every plan has styles (the variables endpoint is Enterprise-only), so this is the path
 * most teams take. FILL → a colour (the first visible solid paint; gradients and images are skipped); TEXT → one
 * token per property (`--heading-font-size`, `-line-height`, `-font-weight`, `-font-family`, `-letter-spacing`), so
 * each can be accepted on its own. EFFECT and GRID styles have no token kind here. Figma styles have no spacing or
 * radius: those only come from variables.
 */
export function figmaStyleCandidates(styles: FigmaStyles): TokenCandidate[] {
  const out: TokenCandidate[] = [];
  const px = (n: number) => (n === 0 ? "0" : `${Number(n.toFixed(3))}px`);
  for (const s of styles.styles) {
    const node = styles.nodes[s.node_id];
    if (!node) continue;
    const base = figmaVariableToCssName(s.name);
    if (s.style_type === "FILL") {
      const paint = (node.fills ?? []).find((p) => p.type === "SOLID" && p.visible !== false && p.color);
      if (!paint?.color) continue;
      const c = { ...paint.color, a: (paint.color.a ?? 1) * (paint.opacity ?? 1) };
      out.push({ figma: s.name, name: base, value: cssValue(c, "COLOR", new Map())! });
    } else if (s.style_type === "TEXT" && node.style) {
      const t = node.style;
      const add = (suffix: string, value: string | undefined) => {
        if (value !== undefined) out.push({ figma: `${s.name} · ${suffix.replace(/-/g, " ")}`, name: `${base}-${suffix}`, value });
      };
      add("font-family", t.fontFamily);
      add("font-size", typeof t.fontSize === "number" ? px(t.fontSize) : undefined);
      add("font-weight", typeof t.fontWeight === "number" ? String(t.fontWeight) : undefined);
      add("line-height", typeof t.lineHeightPx === "number" ? px(t.lineHeightPx) : undefined);
      add("letter-spacing", typeof t.letterSpacing === "number" && t.letterSpacing !== 0 ? px(t.letterSpacing) : undefined);
    }
  }
  return out;
}

/** Read a file's styles and the nodes that hold their values (two GETs). Read-only. */
export async function fetchFigmaStyles(fileKey: string, opts: { token: string; fetch?: FigmaFetch }): Promise<FigmaStyles> {
  const token = String(opts.token ?? "").trim();
  if (!token) throw new FigmaImportError("no-token", "Add your Figma token in Settings › Connections first");
  if (!/^[A-Za-z0-9]+$/.test(fileKey)) throw new FigmaImportError("bad-link", "That isn't a Figma file");
  const fetchFn = opts.fetch ?? (globalThis.fetch as unknown as FigmaFetch);
  const get = async (url: string) => {
    const res = await fetchFn(url, { method: "GET", headers: { "X-Figma-Token": token } });
    if (res.status === 401 || res.status === 403)
      throw new FigmaImportError("figma", "Figma refused the token reading the file's styles: check it in Settings › Connections");
    if (res.status === 404) throw new FigmaImportError("not-found", "Figma has no file at that link");
    if (!res.ok) throw new FigmaImportError("figma", `Figma answered ${res.status} reading the file's styles`);
    return res.json();
  };
  const list = ((await get(`${FIGMA_API}/v1/files/${fileKey}/styles`)) as { meta?: { styles?: FigmaStyles["styles"] } }).meta?.styles ?? [];
  const wanted = list.filter((s) => s.style_type === "FILL" || s.style_type === "TEXT").slice(0, 400);
  const nodes: FigmaStyles["nodes"] = {};
  if (wanted.length) {
    const ids = encodeURIComponent(wanted.map((s) => s.node_id).join(","));
    const body = (await get(`${FIGMA_API}/v1/files/${fileKey}/nodes?ids=${ids}`)) as { nodes?: Record<string, { document?: FigmaStyleNode } | null> };
    for (const s of wanted) {
      const doc = body.nodes?.[s.node_id]?.document;
      if (doc) nodes[s.node_id] = doc;
    }
  }
  return { styles: wanted, nodes };
}

/**
 * Everything Figma has for a file as candidates: variables first (they win on a name), then styles. A plan without
 * the variables endpoint (it is Enterprise-only) still gets its styles; if styles fail too, that error is thrown,
 * so a refused token still says so.
 */
export async function fetchFigmaTokenCandidates(fileKey: string, opts: { token: string; fetch?: FigmaFetch }): Promise<TokenCandidate[]> {
  let vars: TokenCandidate[] = [];
  let varsError: unknown = null;
  try {
    vars = figmaVariableCandidates(await fetchFigmaVariables(fileKey, opts));
  } catch (e) {
    if (e instanceof FigmaImportError && (e.code === "no-token" || e.code === "bad-link")) throw e;
    varsError = e;
  }
  let styles: TokenCandidate[] = [];
  try {
    styles = figmaStyleCandidates(await fetchFigmaStyles(fileKey, opts));
  } catch (e) {
    if (varsError) throw e;
  }
  return [...vars, ...styles];
}

export interface AcceptedTokens {
  accepted: TokenProposal[];
  files: string[];
  step: Checkpoint;
  /** Modes no tokens file had a block for (`--color-bg: dark`): nothing was written for them. */
  skippedModes: Array<{ name: string; mode: string }>;
}

/**
 * Write the accepted proposals (by CSS name) to the tokens file(s) and record them as one session step, which
 * hands off like any other. Only `new` and `changed` proposals can be accepted; a name that isn't one of those
 * throws and nothing is written.
 */
export async function acceptTokenProposals(s: Session, proposals: readonly TokenProposal[], names: readonly string[]): Promise<AcceptedTokens> {
  const byName = new Map(proposals.map((p) => [p.name, p]));
  const accepted: TokenProposal[] = [];
  for (const n of new Set(names)) {
    const p = byName.get(n);
    if (!p) throw new FigmaImportError("not-found", `No Figma proposal for ${n}`);
    if (p.status === "conflict") throw new FigmaImportError("figma", `${n} conflicts: ${p.reason ?? "settle it in code"}`);
    if (p.status === "same") continue;
    accepted.push(p);
  }
  if (!accepted.length) throw new FigmaImportError("not-found", "Pick at least one new or changed token");
  // #1325: a value comes from the Figma file unchanged (a STRING variable, a style's font family), so every one this
  // could write, new, changed or per mode, goes through the tokens file's one value check before anything is read or
  // written. One bad value refuses the whole accept.
  for (const p of accepted) {
    const values: Array<[string, string]> = [["", p.value], ...Object.entries(p.modes ?? {}).map(([mode, m]): [string, string] => [mode, m.value])];
    for (const [mode, value] of values) {
      const problem = tokenValueProblem(value);
      if (problem)
        throw new FigmaImportError("figma", `Figma's ${mode ? `${mode} value` : "value"} for ${p.name} can't be used: ${problem}. Nothing was written.`);
    }
  }
  const texts = new Map<string, string>();
  const read = async (file: string) => texts.get(file) ?? (await readFile(path.join(s.root, file), "utf8"));
  const skippedModes: AcceptedTokens["skippedModes"] = [];
  for (const p of accepted) {
    const file = p.status === "new" ? tokensWriteFile(s.root) : tokenValueFile(s.root, p.name);
    const css = await read(file);
    if (p.status === "new") texts.set(file, addTokenToCss(css, { name: p.name, value: p.value }));
    else if (norm(p.current ?? "") !== norm(p.value)) texts.set(file, setTokenValueInCss(css, p.name, p.value));
    for (const [mode, m] of Object.entries(p.modes ?? {})) {
      if (m.current !== undefined && norm(m.current) === norm(m.value)) continue;
      if (!(await writeMode(s.root, texts, read, file, p.name, m.value, mode))) skippedModes.push({ name: p.name, mode });
    }
  }
  if (!texts.size) throw new FigmaImportError("not-found", "No tokens file has a place for those values; nothing was written");
  const abs = [...texts.keys()].map((f) => path.join(s.root, f));
  assertInDesignerScope(s.root, abs);
  for (const [file, text] of texts) await writeFileAtomic(path.join(s.root, file), text, "utf8");
  const summary = `Tokens from Figma: ${accepted.map((p) => p.name).join(", ")}`;
  const step = await checkpoint(s, { kind: "manual", summary, direct: true });
  return { accepted, files: [...texts.keys()], step, skippedModes };
}

/**
 * Write one mode's value of a token: in the token's own file when it has a block for that mode (or already declares
 * it there), else in the first other CSS tokens file that does (a separate `tokens-dark.css`). False when none can.
 */
async function writeMode(
  root: string,
  texts: Map<string, string>,
  read: (file: string) => Promise<string>,
  own: string,
  name: string,
  value: string,
  mode: string,
): Promise<boolean> {
  let others: string[] = [];
  try {
    others = discoverTokens(root, loadConfig(root)).files.filter((f) => f.endsWith(".css") && f !== own);
  } catch {
    // Only the token's own file.
  }
  for (const file of [own, ...others]) {
    let css: string;
    try {
      css = await read(file);
    } catch {
      continue;
    }
    try {
      texts.set(file, setTokenModeValueInCss(css, name, value, mode));
      return true;
    } catch (e) {
      if (!(e instanceof TokenValueError)) throw e;
    }
  }
  return false;
}
