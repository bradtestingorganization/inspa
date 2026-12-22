// Design tokens: list, where used, make, new, edit value, rename (`/api/tokens*`, `/api/make-token`).
import type { Token } from "../tokens.js";
import { parseFixPlan, parseSystemAudit, type SystemAudit, type SystemFix, type SystemFixPlan } from "../systemHealthModel.js";
import { parseTokenRefs, type TokenRef } from "../tokenUsage.js";
import { ApiError, type Http } from "./http.js";

/** Rename a token (#454): one line the rename changes. */
export interface TokenRenameChange {
  file: string;
  line: number;
  before: string;
  after: string;
}

/** Rename a token (#454): the preview. `truncated` means the rename is refused (too many lines). */
export interface TokenRenamePlan {
  from: string;
  to: string;
  changes: TokenRenameChange[];
  files: string[];
  truncated: boolean;
}

export function parseTokenRenamePlan(raw: unknown): TokenRenamePlan {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const changes = (Array.isArray(o.changes) ? o.changes : []).filter(
    (c): c is TokenRenameChange =>
      !!c && typeof c === "object" && typeof c.file === "string" && typeof c.line === "number" && typeof c.before === "string" && typeof c.after === "string",
  );
  return {
    from: typeof o.from === "string" ? o.from : "",
    to: typeof o.to === "string" ? o.to : "",
    changes: changes.map(({ file, line, before, after }) => ({ file, line, before, after })),
    files: Array.isArray(o.files) ? o.files.filter((f): f is string => typeof f === "string") : [],
    truncated: o.truncated === true,
  };
}

/** What `POST /api/tokens/value` changed. `mode` and `files` come back for a per-mode edit. */
export interface TokenValueResult {
  tokensFile: string;
  previous: string;
  mode?: string;
  files?: string[];
  /** TK-4 (#1693): the edit went to a tokens source and these built files were spliced to match. */
  generated?: string[];
  /** TK-4: e.g. "Saved to tokens/tokens.json. src/tokens.css is generated; run your token build to regenerate it." */
  notice?: string;
}

/** One mode's declaration of a token (`GET /api/tokens/modes`). */
export interface TokenModeSource {
  /** `base` or a theme id. */
  mode: string;
  value: string;
  file: string;
  line: number;
}

/** One place a token's value is written, as far as the editor needs it (`GET /api/tokens/model`, TK-4 #1693). */
export interface TokenDefinitionLite {
  file: string;
  /** `base` or a theme id. */
  mode: string;
  /** This file is generated from that tokens source: an edit goes there. */
  generatedFrom?: string;
  /** `true`, or why an edit of this definition is refused. */
  editable: true | { reason: string };
}

/** `GET /api/tokens/model` from untrusted JSON: each token's definitions, keyed by name. Malformed entries are dropped. */
export function parseTokenModel(raw: unknown): Record<string, TokenDefinitionLite[]> {
  const out: Record<string, TokenDefinitionLite[]> = {};
  const tokens = raw && typeof raw === "object" && Array.isArray((raw as { tokens?: unknown }).tokens) ? (raw as { tokens: unknown[] }).tokens : [];
  for (const t of tokens) {
    if (!t || typeof t !== "object") continue;
    const { name, definitions } = t as { name?: unknown; definitions?: unknown };
    if (typeof name !== "string" || !Array.isArray(definitions)) continue;
    const defs: TokenDefinitionLite[] = [];
    for (const d of definitions as unknown[]) {
      if (!d || typeof d !== "object") continue;
      const { file, mode, generatedFrom, editable } = d as Record<string, unknown>;
      if (typeof file !== "string" || typeof mode !== "string") continue;
      const reason = editable && typeof editable === "object" ? (editable as { reason?: unknown }).reason : undefined;
      defs.push({
        file,
        mode,
        ...(typeof generatedFrom === "string" ? { generatedFrom } : {}),
        editable: editable === true ? true : { reason: typeof reason === "string" ? reason : `${file} can't be edited here.` },
      });
    }
    out[name] = defs;
  }
  return out;
}

/** A token's per-theme values (#747) from untrusted JSON: string values only; nothing when there are none. */
function themesOf(v: unknown): { themes?: Record<string, string> } {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out = Object.fromEntries(Object.entries(v as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string"));
  return Object.keys(out).length ? { themes: out } : {};
}

export interface TokensApi {
  /** The project's design tokens (`GET /api/tokens`): the same list the agent gets. */
  getTokens?(): Promise<{ files: string[]; tokens: Token[] }>;
  /** Tokens "Where used" (#356): the source lines that reference a token (`GET /api/tokens/usage`). */
  getTokenRefs?(name: string): Promise<{ refs: TokenRef[]; truncated: boolean }>;
  /**
   * Make token (#409): `GET /api/make-token`, a dry run. Resolves with the tokens file a new
   * token goes in (checking `name` when given); rejects with why not (no tokens file, name in use).
   */
  checkToken?(q?: { name: string; value: string; kind?: string }): Promise<{ tokensFile: string }>;
  /**
   * Edit a token's value (#423): `POST /api/tokens/value`, one `tokens` step in the tokens file.
   * `mode` (`base`, a theme id such as `dark`, or `all`) changes only that mode's declaration;
   * without it, the server's pre-mode behaviour. Call it through `editToken` (../tokenEdits.ts).
   */
  setTokenValue?(name: string, value: string, mode?: string): Promise<TokenValueResult>;
  /** Every token's definitions, with where an edit goes and why one is refused (`GET /api/tokens/model`, TK-4 #1693). */
  getTokenModel?(): Promise<Record<string, TokenDefinitionLite[]>>;
  /** Where each mode of a token is declared: `GET /api/tokens/modes?name=`. */
  getTokenModes?(name: string): Promise<TokenModeSource[]>;
  /** Rename a token (#454) preview: `GET /api/tokens/rename`, every file and line that changes. Rejects with why not. */
  planTokenRename?(from: string, to: string): Promise<TokenRenamePlan>;
  /** Rename a token (#454): `POST /api/tokens/rename`, definition + every reference as one `tokens` step. */
  renameToken?(from: string, to: string): Promise<{ files: string[] }>;
  /** New token (#494): `POST /api/tokens/new`, added to the CSS tokens file in its group as one `tokens` step. */
  addToken?(token: { name: string; value: string; kind?: string }): Promise<{ tokensFile: string }>;
  /** The design system in one read (`GET /api/system/audit`): every token's uses, the values written by hand, local imports. */
  getSystemAudit?(): Promise<SystemAudit>;
  /** A one-click fix (`POST /api/system/fix`): `dryRun` previews every line it changes; without it, one undoable step. */
  systemFix?(fix: SystemFix, dryRun?: boolean): Promise<SystemFixPlan>;
}

export function tokensApi({ call }: Http): TokensApi {
  let inflightTokens: Promise<{ files: string[]; tokens: Token[] }> | null = null;
  return {
    getTokens() {
      if (inflightTokens) return inflightTokens;
      inflightTokens = (async () => {
        const body = await call<{ files?: unknown; tokens?: unknown }>("/api/tokens");
        const files = Array.isArray(body.files) ? body.files.filter((f): f is string => typeof f === "string") : [];
        const tokens = Array.isArray(body.tokens)
          ? (body.tokens as Array<Record<string, unknown>>)
              .filter(
                (t): t is Record<string, unknown> & Token => !!t && typeof t.name === "string" && typeof t.value === "string" && typeof t.file === "string",
              )
              .map(({ name, value, file, themes }) => ({ name, value, file, ...themesOf(themes) }))
          : [];
        return { files, tokens };
      })().finally(() => {
        inflightTokens = null;
      });
      return inflightTokens;
    },
    async getTokenRefs(name: string) {
      return parseTokenRefs(await call<unknown>(`/api/tokens/usage?name=${encodeURIComponent(name)}`));
    },
    async checkToken(q) {
      const qs = q ? `?${new URLSearchParams({ name: q.name, value: q.value, ...(q.kind ? { kind: q.kind } : {}) }).toString()}` : "";
      const body = await call<{ tokensFile?: unknown }>(`/api/make-token${qs}`);
      if (typeof body.tokensFile !== "string") throw new ApiError("The server didn't say which tokens file to use", 500);
      return { tokensFile: body.tokensFile };
    },
    async setTokenValue(name, value, mode) {
      const body = await call<{ tokensFile?: unknown; previous?: unknown; mode?: unknown; files?: unknown; generated?: unknown; notice?: unknown }>(
        "/api/tokens/value",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(mode ? { name, value, mode } : { name, value }),
        },
      );
      if (typeof body.tokensFile !== "string") throw new ApiError("The server didn't say which tokens file it changed", 500);
      const out: TokenValueResult = { tokensFile: body.tokensFile, previous: typeof body.previous === "string" ? body.previous : "" };
      if (typeof body.mode === "string") out.mode = body.mode;
      if (Array.isArray(body.files)) out.files = body.files.filter((f): f is string => typeof f === "string");
      if (Array.isArray(body.generated)) out.generated = body.generated.filter((f): f is string => typeof f === "string");
      if (typeof body.notice === "string" && body.notice) out.notice = body.notice;
      return out;
    },
    async getTokenModel() {
      return parseTokenModel(await call<unknown>("/api/tokens/model"));
    },
    async getTokenModes(name) {
      const body = await call<{ modes?: unknown }>(`/api/tokens/modes?name=${encodeURIComponent(name)}`);
      return (Array.isArray(body.modes) ? (body.modes as Array<Record<string, unknown>>) : [])
        .filter(
          (m): m is Record<string, unknown> & TokenModeSource =>
            !!m && typeof m.mode === "string" && typeof m.value === "string" && typeof m.file === "string" && typeof m.line === "number",
        )
        .map(({ mode, value, file, line }) => ({ mode, value, file, line }));
    },
    async planTokenRename(from, to) {
      return parseTokenRenamePlan(await call<unknown>(`/api/tokens/rename?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`));
    },
    async renameToken(from, to) {
      const body = await call<{ files?: unknown }>("/api/tokens/rename", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ from, to }),
      });
      return { files: Array.isArray(body.files) ? body.files.filter((f): f is string => typeof f === "string") : [] };
    },
    async addToken(token) {
      const body = await call<{ tokensFile?: unknown }>("/api/tokens/new", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(token),
      });
      if (typeof body.tokensFile !== "string") throw new ApiError("The server didn't say which tokens file it changed", 500);
      return { tokensFile: body.tokensFile };
    },
    async getSystemAudit() {
      return parseSystemAudit(await call<unknown>("/api/system/audit"));
    },
    async systemFix(fix, dryRun) {
      return parseFixPlan(
        await call<unknown>("/api/system/fix", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(dryRun ? { ...fix, dryRun: true } : fix),
        }),
      );
    },
  };
}
