/**
 * Token edits land in the source, not the build output (TK-4, #1693; master doc › PM-Specs-TK).
 *
 * When a token is declared in a generated CSS file (../token-generated.ts) and a tokens JSON source
 * defines the same token (`--a-b-c` ↔ `a.b.c`, per mode), a value edit is a **dual write**: the JSON
 * source gets the new value (spliced in place, as ./token-json.ts writes), and the generated CSS is
 * spliced too, so the frame updates live without waiting for the user's token build. Both files are
 * written by one call, so the caller records them as one session step (one Undo).
 *
 * A token whose only definitions are in generated files, with no source found, is refused
 * (`TokenValueError("generated")`) with a reason naming the file: writing the build output alone
 * would be undone by the next build.
 */
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic } from "../atomic-write.js";
import { discoverTokens, loadConfig, type InspaConfig } from "../context.js";
import { assertInDesignerScope } from "../designer-scope.js";
import { generatedNotice, generatedReason, headerSources, tokenRoles } from "../token-generated.js";
import { resolverFileOf, type ResolverLayout } from "../token-resolver.js";
import { BASE_MODE, scanCssTokenDeclarations } from "../token-themes.js";
import { scanJsonTokens, setJsonTokenValue } from "./token-json.js";
import { setTokenModeValueInCss, TokenValueError } from "./token-value.js";

/** Where a token declared in generated files is really edited. */
export type TokenSourcePlan =
  /** Edit `source` (JSON) and splice each of `generated` (CSS) too. */
  | { kind: "source"; source: string; generated: string[] }
  /** Only generated files define it and no source was found. */
  | { kind: "refuse"; generated: string[]; why: string };

/**
 * Finds the JSON source of tokens declared in generated files, for one discovery: JSON scans are
 * cached for the life of the finder, so the model can ask once per token cheaply.
 */
export function tokenSourceFinder(root: string, config: InspaConfig, files: readonly string[], resolver?: ResolverLayout) {
  const names = new Map<string, Set<string> | null>();
  const namesIn = (rel: string): Set<string> | null => {
    if (!names.has(rel)) {
      try {
        names.set(rel, new Set(scanJsonTokens(readFileSync(path.join(root, rel), "utf8")).declarations.map((d) => d.name)));
      } catch {
        names.set(rel, null);
      }
    }
    return names.get(rel)!;
  };
  const roles = tokenRoles(config);
  // A file a DTCG resolver lists holds one mode's values: edits to it go through the resolver (TK-7, ../token-resolver.ts).
  const json = files.filter((f) => f.endsWith(".json") && !resolverFileOf(resolver, f));
  /** The JSON source of `name` for the generated file `rel` (contents `text`), or null. */
  return (name: string, rel: string, text: string): string | null => {
    const cands = [...headerSources(root, rel, text), ...roles.source.filter((f) => f.endsWith(".json")), ...json];
    for (const c of [...new Set(cands)]) if (namesIn(c)?.has(name)) return c;
    return null;
  };
}

/**
 * How an edit of `name` must go: null when no generated file declares it (or a hand-written CSS file
 * does too, and no source was found: the edit goes there as before).
 */
export function tokenSourcePlan(root: string, name: string): TokenSourcePlan | null {
  let config: InspaConfig;
  let files: string[];
  let resolver: ResolverLayout | undefined;
  try {
    config = loadConfig(root);
    const set = discoverTokens(root, config);
    files = set.files;
    resolver = set.resolver;
  } catch {
    return null;
  }
  const generated: Array<{ file: string; text: string; why: string }> = [];
  let handWritten = false;
  for (const file of files.filter((f) => f.endsWith(".css"))) {
    let text: string;
    try {
      text = readFileSync(path.join(root, file), "utf8");
    } catch {
      continue;
    }
    if (!scanCssTokenDeclarations(text).declarations.some((d) => d.name === name)) continue;
    const why = generatedReason(root, file, config, text);
    if (why) generated.push({ file, text, why });
    else handWritten = true;
  }
  if (!generated.length) return null;
  const find = tokenSourceFinder(root, config, files, resolver);
  for (const g of generated) {
    const source = find(name, g.file, g.text);
    if (source) return { kind: "source", source, generated: generated.map((x) => x.file) };
  }
  if (handWritten) return null;
  return { kind: "refuse", generated: generated.map((x) => x.file), why: generated[0]!.why };
}

/** The refusal for a token defined only in generated files: names the file and what to do. */
export function generatedRefusal(name: string, plan: Extract<TokenSourcePlan, { kind: "refuse" }>): string {
  const file = plan.generated[0]!;
  return (
    `${name} is defined only in ${file}, which is generated (${plan.why}), and no tokens source for it was found, so an edit ` +
    `there would be undone by the next token build. Edit its source and rebuild, or list the source in inspa.config.json ` +
    `under "tokens": { "source": [...] }.`
  );
}

/** A CSS value for the JSON source: `var(--a-b-c)` of a token the source defines becomes `{a.b.c}`. */
function jsonValue(value: string, scan: ReturnType<typeof scanJsonTokens>): string {
  const m = /^var\(\s*(--[A-Za-z0-9_-]+)\s*\)$/.exec(value.trim());
  if (!m) return value;
  const d = scan.declarations.find((x) => x.name === m[1]);
  return d ? `{${d.path.join(".")}}` : value;
}

/** A JSON value for the generated CSS: a `{a.b.c}` reference becomes `var(--a-b-c)`. */
function cssValue(value: string): string {
  return value.trim().replace(/^\{([^{}]+)\}$/, (_, ref: string) => `var(--${ref.split(".").join("-")})`);
}

export interface SourceWriteResult {
  previous: string;
  /** The JSON source, then each generated file that changed. */
  files: string[];
  source: string;
  generated: string[];
  notice: string;
}

/** `ALL` is `token-value.ts`'s `all` mode (every mode the source declares). */
const ALL = "all";

/**
 * The dual write (see the module comment). `mode` absent is the base value. Throws JsonTokenError
 * (./token-json.ts) from the source write; a generated file with no place for the mode is left for the build.
 */
export async function writeTokenToSource(
  root: string,
  plan: Extract<TokenSourcePlan, { kind: "source" }>,
  edit: { name: string; value: string; mode?: string },
): Promise<SourceWriteResult> {
  const srcText = await readFile(path.join(root, plan.source), "utf8");
  const scan = scanJsonTokens(srcText);
  const decls = scan.declarations.filter((d) => d.name === edit.name);
  const mode = edit.mode ?? BASE_MODE;
  const modes = mode === ALL ? [...new Set(decls.map((d) => d.mode))] : [mode];
  const prev = decls.find((d) => d.mode === modes[0]) ?? decls.find((d) => d.mode === BASE_MODE);
  const jv = jsonValue(edit.value, scan);
  let nextSrc = srcText;
  for (const m of modes) nextSrc = setJsonTokenValue(nextSrc, edit.name, jv, m);

  // The built CSS, in the shape the build writes: `var(--…)` for a reference.
  const cv = cssValue(jv);
  const writes = new Map<string, { before: string; after: string }>();
  writes.set(plan.source, { before: srcText, after: nextSrc });
  for (const g of plan.generated) {
    let before: string;
    try {
      before = await readFile(path.join(root, g), "utf8");
    } catch {
      continue;
    }
    let after = before;
    try {
      after = setTokenModeValueInCss(before, edit.name, cv, mode);
    } catch (e) {
      // No place for that mode in the built file: the user's next build adds it.
      if (!(e instanceof TokenValueError)) throw e;
    }
    writes.set(g, { before, after });
  }
  const changed = [...writes].filter(([, w]) => w.after !== w.before);
  if (changed.length)
    assertInDesignerScope(
      root,
      changed.map(([f]) => path.join(root, f)),
    );
  // The source first: if the splice of the built file fails, the edit still survives the next build.
  for (const [f, w] of changed) await writeFileAtomic(path.join(root, f), w.after, "utf8");
  const generated = changed.map(([f]) => f).filter((f) => f !== plan.source);
  return {
    previous: prev?.value ?? "",
    files: [plan.source, ...generated],
    source: plan.source,
    generated: plan.generated,
    notice: generatedNotice(plan.source, plan.generated),
  };
}
