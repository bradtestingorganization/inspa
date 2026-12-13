/**
 * One model per design token (#1505): wherever the repo keeps its tokens (Tailwind v4 `@theme`,
 * plain CSS custom properties in `:root` and theme / mode blocks, W3C design-token JSON), each
 * token comes back as one entry with its value per mode, the alias chain each mode follows
 * (`var(--brand)`, `{color.brand}`), every place it is defined (file, line, mode) and, on request,
 * every place it is used.
 *
 * Read-only. Edits go through `setTokenValue` (per mode), `writeToken` / `addJsonToken` (add) and
 * `renameToken` (rename everywhere), which all splice the source in its own format.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { discoverTokens, loadConfig } from "./context.js";
import { scanJsonTokens } from "./edit/token-json.js";
import { tokenSourceFinder } from "./edit/token-source.js";
import { generatedReason } from "./token-generated.js";
import { isTailwindV4Css } from "./tailwind-tokens.js";
import { refsInText, tokenSourceFiles } from "./token-refs.js";
import { resolverFileOf, resolverTarget } from "./token-resolver.js";
import { BASE_MODE, scanCssTokenDeclarations } from "./token-themes.js";

export type TokenFormat = "tailwind" | "css" | "json";

/** One place a token's value is written. */
export interface TokenDefinition {
  /** Root-relative, POSIX. */
  file: string;
  line: number;
  /** {@link BASE_MODE} or a theme id. */
  mode: string;
  value: string;
  format: TokenFormat;
  /** TK-4 (#1693): this file is generated, from that tokens source; an edit goes there (and is spliced back here). */
  generatedFrom?: string;
  /** Whether an edit of this definition can be written, and if not, why (a generated file with no source). */
  editable: true | { reason: string };
}

/** One line that uses a token (not a definition). */
export interface TokenUsage {
  file: string;
  line: number;
  text: string;
}

export interface TokenModelEntry {
  /** `--color-accent`. */
  name: string;
  /** The format of the file that holds its base value. */
  format: TokenFormat;
  /** That file, root-relative. */
  file: string;
  /** The value as written, per mode: `base` first, then theme ids. */
  values: Record<string, string>;
  /**
   * Per mode, the tokens its value points through, nearest first: `--color-link: var(--color-accent)`
   * with `--color-accent: var(--blue-500)` gives `["--color-accent", "--blue-500"]`. Empty: a literal.
   */
  aliases: Record<string, string[]>;
  /** Per mode, the value at the end of the alias chain (the value as written when it isn't an alias). */
  resolved: Record<string, string>;
  /** Every declaration of the token in the tokens files, in file order. */
  definitions: TokenDefinition[];
  /** With `{ usages: true }`: every line outside its definitions that names it. */
  usages?: TokenUsage[];
}

/** The token a value points at: `var(--x)` / `var(--x, fallback)` or a W3C `{a.b}` reference; else null. */
export function tokenAliasTarget(value: string): string | null {
  const v = value.trim();
  const css = /^var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,[\s\S]*)?\)$/.exec(v);
  if (css) return css[1]!;
  const json = /^\{([^{}]+)\}$/.exec(v);
  return json ? `--${json[1]!.split(".").join("-")}` : null;
}

const MAX_CHAIN = 32;

function formatOf(file: string, text: string): TokenFormat {
  if (file.endsWith(".json")) return "json";
  return isTailwindV4Css(text) ? "tailwind" : "css";
}

/** Every token of the project at `root`, one entry each (see the module comment). */
export function readTokenModel(root: string, opts: { usages?: boolean } = {}): TokenModelEntry[] {
  const config = loadConfig(root);
  const set = discoverTokens(root, config);
  const sourceOf = tokenSourceFinder(root, config, set.files, set.resolver);
  // A generated file built from a resolver: its source for a token is the resolver file an edit in that mode writes (TK-7).
  const resolverSourceOf = (name: string, modes: readonly string[]): string | null => {
    if (!set.resolver) return null;
    const t = resolverTarget(set.resolver, modes[0] ?? BASE_MODE, (f) => jsonNames(f).has(name));
    return t && "file" in t ? t.file : null;
  };
  const jsonNameCache = new Map<string, Set<string>>();
  const jsonNames = (rel: string): Set<string> => {
    let n = jsonNameCache.get(rel);
    if (!n) {
      try {
        n = new Set(scanJsonTokens(readFileSync(path.join(root, rel), "utf8")).declarations.map((d) => d.name));
      } catch {
        n = new Set();
      }
      jsonNameCache.set(rel, n);
    }
    return n;
  };
  const defs = new Map<string, TokenDefinition[]>();
  const formats = new Map<string, TokenFormat>();
  const names = new Set(set.tokens.map((t) => t.name));
  for (const file of set.files) {
    let text: string;
    try {
      text = readFileSync(path.join(root, file), "utf8");
    } catch {
      continue;
    }
    const format = formatOf(file, text);
    formats.set(file, format);
    if (format === "json") {
      let scanned: ReturnType<typeof scanJsonTokens>;
      try {
        scanned = scanJsonTokens(text);
      } catch {
        continue;
      }
      // TK-7 (#1695): a file a resolver lists holds the values of its context's mode.
      const rf = resolverFileOf(set.resolver, file);
      for (const d of scanned.declarations) {
        if (!names.has(d.name)) continue;
        const list = defs.get(d.name) ?? [];
        const mode = rf && d.mode === BASE_MODE ? rf.mode : d.mode;
        list.push({ file, line: d.line, mode, value: d.value, format, editable: rf?.readOnly ? { reason: rf.readOnly } : true });
        defs.set(d.name, list);
      }
      continue;
    }
    // TK-4 (#1693): a generated file's definitions say where their edits go, or why they can't be edited.
    const generated = generatedReason(root, file, config, text);
    for (const d of scanCssTokenDeclarations(text).declarations) {
      if (!names.has(d.name) || d.modes.length === 0) continue;
      const list = defs.get(d.name) ?? [];
      const source = generated ? (sourceOf(d.name, file, text) ?? resolverSourceOf(d.name, d.modes)) : null;
      const edit: Pick<TokenDefinition, "generatedFrom" | "editable"> = !generated
        ? { editable: true }
        : source
          ? { generatedFrom: source, editable: true }
          : { editable: { reason: `${file} is generated (${generated}) and no tokens source defines ${d.name}` } };
      for (const mode of d.modes) list.push({ file, line: d.line, mode, value: d.value, format, ...edit });
      defs.set(d.name, list);
    }
  }
  const valuesOf = new Map<string, Record<string, string>>();
  for (const t of set.tokens) valuesOf.set(t.name, { [BASE_MODE]: t.value, ...(t.themes ?? {}) });
  const valueIn = (name: string, mode: string) => {
    const v = valuesOf.get(name);
    return v ? (v[mode] ?? v[BASE_MODE]) : undefined;
  };
  const entries: TokenModelEntry[] = set.tokens.map((t) => {
    const values = valuesOf.get(t.name)!;
    const aliases: Record<string, string[]> = {};
    const resolved: Record<string, string> = {};
    for (const mode of Object.keys(values)) {
      const chain: string[] = [];
      let v = values[mode]!;
      const seen = new Set([t.name]);
      for (let target = tokenAliasTarget(v); target && chain.length < MAX_CHAIN; target = tokenAliasTarget(v)) {
        chain.push(target);
        const next = valueIn(target, mode);
        if (next === undefined || seen.has(target)) break;
        seen.add(target);
        v = next;
      }
      aliases[mode] = chain;
      resolved[mode] = v;
    }
    return { name: t.name, format: formats.get(t.file) ?? formatOf(t.file, ""), file: t.file, values, aliases, resolved, definitions: defs.get(t.name) ?? [] };
  });
  if (opts.usages) {
    const byName = new Map(entries.map((e) => [e.name, e]));
    for (const e of entries) e.usages = [];
    for (const f of tokenSourceFiles(root)) {
      for (const e of entries) {
        const bare = e.name.slice(2);
        if (!f.text.includes(bare)) continue;
        const defLines = new Set(e.definitions.filter((d) => d.file === f.rel).map((d) => d.line));
        for (const r of refsInText(f.text, e.name, f.rel)) {
          if (r.definition || defLines.has(r.line)) continue;
          byName.get(e.name)!.usages!.push({ file: r.file, line: r.line, text: r.text });
        }
      }
      // W3C JSON aliases name a token by its dotted path: `{color.brand}`.
      if (f.rel.endsWith(".json")) {
        f.text.split(/\r?\n/).forEach((raw, i) => {
          for (const m of raw.matchAll(/\{([A-Za-z0-9_.-]+)\}/g)) {
            const e = byName.get(`--${m[1]!.split(".").join("-")}`);
            if (e && !e.usages!.some((u) => u.file === f.rel && u.line === i + 1)) e.usages!.push({ file: f.rel, line: i + 1, text: raw.trim() });
          }
        });
      }
    }
  }
  return entries;
}
