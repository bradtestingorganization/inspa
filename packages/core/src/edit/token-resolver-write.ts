/**
 * Token edits through a DTCG resolver (TK-7, #1695; ../token-resolver.ts).
 *
 * An edit in mode X writes into the file of X's layer that defines the token (the last one in
 * resolution order, whose value wins); when none does, the token is added to that layer's last
 * source. A dark edit of `--color-brand-500` changes its line in `tokens/theme/dark.json` only.
 * Generated CSS built from the resolver (a "Do not edit" header) is spliced too, so the frame
 * updates before the user's token build runs; both files are one call, so one session step.
 * A token only a brand × theme (multi-modifier) resolver defines is refused with the reason.
 */
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic } from "../atomic-write.js";
import { discoverTokens, loadConfig } from "../context.js";
import { assertInDesignerScope } from "../designer-scope.js";
import { generatedNotice, generatedReason } from "../token-generated.js";
import { resolverTarget, type ResolverLayout } from "../token-resolver.js";
import { BASE_MODE, scanCssTokenDeclarations } from "../token-themes.js";
import { addJsonToken, JsonTokenError, scanJsonTokens, setJsonTokenValue } from "./token-json.js";
import { ALL_MODES, setTokenModeValueInCss, TokenValueError, type TokenValueEdit, type TokenValueResult } from "./token-value.js";

export interface ResolverWritePlan {
  layout: ResolverLayout;
  /** Mode → the target file (and whether it already defines the token). */
  targets: Array<{ mode: string; file: string; defined: boolean }>;
  /** Hand-written-or-generated CSS token files that declare the token and are generated. */
  generated: string[];
}

/** `light` and `default` name the base mode (the resolver's default context). */
const modeOf = (mode: string | undefined) => (!mode || mode === "default" || mode === "light" ? BASE_MODE : mode);

/**
 * How an edit of `edit.name` goes through a resolver; null when the project has no resolver, or no
 * file a resolver lists defines the token (the edit goes the usual way). Throws TokenValueError
 * ("read-only") for a token only a multi-modifier resolver defines, and ("no-mode") for a mode no
 * resolver has.
 */
export function resolverWritePlan(root: string, edit: TokenValueEdit): ResolverWritePlan | null {
  let set: ReturnType<typeof discoverTokens>;
  try {
    set = discoverTokens(root, loadConfig(root));
  } catch {
    return null;
  }
  const layout = set.resolver;
  if (!layout) return null;
  const names = new Map<string, Set<string>>();
  const defines = (file: string) => {
    let n = names.get(file);
    if (!n) {
      try {
        n = new Set(scanJsonTokens(readFileSync(path.join(root, file), "utf8")).declarations.map((d) => d.name));
      } catch {
        n = new Set();
      }
      names.set(file, n);
    }
    return n.has(edit.name);
  };
  if (!layout.files.some((f) => defines(f.file))) return null;
  const writable = layout.resolvers.filter((r) => !r.readOnly);
  const modes =
    edit.mode === ALL_MODES ? [...new Set(writable.flatMap((r) => Object.keys(r.layers ?? {})))] : [modeOf(edit.mode)];
  const targets: ResolverWritePlan["targets"] = [];
  for (const mode of modes.length ? modes : [BASE_MODE]) {
    const t = resolverTarget(layout, mode, defines);
    if (!t) {
      throw new TokenValueError(
        `${edit.name} has no ${mode} mode: ${writable.map((r) => r.file).join(", ") || "the resolver"} lists ${
          writable.flatMap((r) => Object.keys(r.modeMap ?? {})).join(", ") || "no editable modes"
        }. Nothing was written.`,
        "no-mode",
      );
    }
    if ("refuse" in t) throw new TokenValueError(`${edit.name} can't be edited: ${t.refuse}`, "read-only");
    targets.push({ mode, ...t });
  }
  const config = loadConfig(root);
  const generated: string[] = [];
  for (const file of set.files.filter((f) => f.endsWith(".css"))) {
    let text: string;
    try {
      text = readFileSync(path.join(root, file), "utf8");
    } catch {
      continue;
    }
    if (!scanCssTokenDeclarations(text).declarations.some((d) => d.name === edit.name)) continue;
    if (generatedReason(root, file, config, text)) generated.push(file);
  }
  return { layout, targets, generated };
}

/** A CSS value for a resolver file: `var(--a-b-c)` of a token some resolver file defines becomes `{a.b.c}`. */
function jsonValue(root: string, layout: ResolverLayout, value: string): string {
  const m = /^var\(\s*(--[A-Za-z0-9_-]+)\s*\)$/.exec(value.trim());
  if (!m) return value;
  for (const f of layout.files) {
    try {
      const d = scanJsonTokens(readFileSync(path.join(root, f.file), "utf8")).declarations.find((x) => x.name === m[1]);
      if (d) return `{${d.path.join(".")}}`;
    } catch {
      /* unreadable: try the next */
    }
  }
  return value;
}

/** The value in the generated CSS's shape: a `{a.b.c}` reference becomes `var(--a-b-c)`. */
const cssValue = (value: string) => value.trim().replace(/^\{([^{}]+)\}$/, (_, ref: string) => `var(--${ref.split(".").join("-")})`);

/** Write `edit` as {@link resolverWritePlan} planned it. */
export async function writeResolverToken(root: string, plan: ResolverWritePlan, edit: TokenValueEdit): Promise<TokenValueResult> {
  const jv = jsonValue(root, plan.layout, edit.value);
  const writes = new Map<string, { before: string; after: string }>();
  const text = async (f: string) => {
    const w = writes.get(f);
    if (w) return w.after;
    const before = await readFile(path.join(root, f), "utf8");
    writes.set(f, { before, after: before });
    return before;
  };
  let previous = "";
  try {
    for (const t of plan.targets) {
      const cur = await text(t.file);
      if (t.defined) {
        if (!previous) previous = scanJsonTokens(cur).declarations.find((d) => d.name === edit.name && d.mode === BASE_MODE)?.value ?? "";
        writes.get(t.file)!.after = setJsonTokenValue(cur, edit.name, jv, BASE_MODE);
      } else {
        writes.get(t.file)!.after = addJsonToken(cur, edit.name, jv);
      }
    }
  } catch (e) {
    if (e instanceof JsonTokenError) throw new TokenValueError(e.message, e.reason === "not-found" ? "not-found" : "invalid");
    throw e;
  }
  const sources = [...new Set(plan.targets.map((t) => t.file))];
  const cv = cssValue(jv);
  for (const g of plan.generated) {
    let after: string;
    try {
      after = await text(g);
      for (const t of plan.targets) after = setTokenModeValueInCss(after, edit.name, cv, t.mode);
    } catch (e) {
      // No place for that mode in the built file: the user's next build adds it.
      if (!(e instanceof TokenValueError)) throw e;
      continue;
    }
    writes.get(g)!.after = after;
  }
  const changed = [...writes].filter(([, w]) => w.after !== w.before);
  if (changed.length)
    assertInDesignerScope(
      root,
      changed.map(([f]) => path.join(root, f)),
    );
  // The sources first: if the splice of the built file fails, the edit still survives the next build.
  for (const [f, w] of [...changed].sort(([a], [b]) => Number(plan.generated.includes(a)) - Number(plan.generated.includes(b))))
    await writeFileAtomic(path.join(root, f), w.after, "utf8");
  const generated = changed.map(([f]) => f).filter((f) => plan.generated.includes(f));
  return {
    ...edit,
    previous,
    tokensFile: sources[0]!,
    files: [...sources, ...generated],
    ...(plan.generated.length ? { generated: plan.generated, notice: generatedNotice(sources.join(" and "), plan.generated) } : {}),
  };
}
