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
import { setTokenValueInCss, tokenValueFile } from "./edit/token-value.js";
import { FIGMA_API, FigmaImportError, type FigmaFetch } from "./figma-import.js";
import { checkpoint, type Checkpoint, type Session } from "./session/session.js";
import { addTokenToCss, tokensWriteFile } from "./tokens-write.js";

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
    variableCollections: Record<string, { id: string; name: string; defaultModeId: string }>;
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

/**
 * Every Figma variable (its collection's default mode) as a token proposal, diffed against the repo's tokens.
 * Booleans and remote (library) variables are skipped.
 */
export function figmaTokenProposals(vars: FigmaVariablesResponse, repoTokens: ReadonlyArray<{ name: string; value: string }>): TokenProposal[] {
  const repo = new Map<string, string>();
  for (const t of repoTokens) if (!repo.has(t.name)) repo.set(t.name, t.value);
  const all = Object.values(vars.meta.variables).filter((v) => !v.remote && v.resolvedType !== "BOOLEAN");
  const byId = new Map(all.map((v) => [v.id, figmaVariableToCssName(v.name)]));
  const out: TokenProposal[] = [];
  for (const v of all) {
    const mode = vars.meta.variableCollections[v.variableCollectionId]?.defaultModeId;
    const raw = mode !== undefined ? v.valuesByMode[mode] : Object.values(v.valuesByMode)[0];
    const value = raw === undefined ? null : cssValue(raw, v.resolvedType, byId);
    if (value === null) continue;
    const name = byId.get(v.id)!;
    const current = repo.get(name);
    const base = { figma: v.name, name, value };
    if (current === undefined) out.push({ ...base, status: "new" });
    else if (norm(current) === norm(value)) out.push({ ...base, status: "same", current });
    else if (/^var\(/.test(current.trim()) && !/^var\(/.test(value))
      out.push({ ...base, status: "conflict", current, reason: `${name} is an alias in the repo (${current}); change it in code` });
    else if (kindOf(current) !== kindOf(value))
      out.push({ ...base, status: "conflict", current, reason: `${name} is a ${kindOf(current)} in the repo and a ${kindOf(value)} in Figma` });
    else out.push({ ...base, status: "changed", current });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** {@link figmaTokenProposals} against the project's own tokens. */
export function figmaTokenProposalsFor(root: string, vars: FigmaVariablesResponse): TokenProposal[] {
  let tokens: Array<{ name: string; value: string }> = [];
  try {
    tokens = discoverTokens(root, loadConfig(root)).tokens;
  } catch {
    // No tokens yet: everything is new.
  }
  return figmaTokenProposals(vars, tokens);
}

export interface AcceptedTokens {
  accepted: TokenProposal[];
  files: string[];
  step: Checkpoint;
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
  const texts = new Map<string, string>();
  const read = async (file: string) => texts.get(file) ?? (await readFile(path.join(s.root, file), "utf8"));
  for (const p of accepted) {
    const file = p.status === "new" ? tokensWriteFile(s.root) : tokenValueFile(s.root, p.name);
    const css = await read(file);
    texts.set(file, p.status === "new" ? addTokenToCss(css, { name: p.name, value: p.value }) : setTokenValueInCss(css, p.name, p.value));
  }
  const abs = [...texts.keys()].map((f) => path.join(s.root, f));
  assertInDesignerScope(s.root, abs);
  for (const [file, text] of texts) await writeFileAtomic(path.join(s.root, file), text, "utf8");
  const summary = `Tokens from Figma: ${accepted.map((p) => p.name).join(", ")}`;
  const step = await checkpoint(s, { kind: "manual", summary, direct: true });
  return { accepted, files: [...texts.keys()], step };
}
