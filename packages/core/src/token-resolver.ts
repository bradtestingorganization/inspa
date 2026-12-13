/**
 * Token modes from a DTCG Resolver Module 2025.10 file (TK-7, #1695; master doc › PM-Specs-TK;
 * research docs/research/tokens-round-trip.md §2.4).
 *
 * A `*.resolver.json` lists `sets` (always applied), `modifiers` (each with `contexts`, e.g. `theme`
 * with `light` and `dark` files, and a `default`) and a `resolutionOrder`; later entries override
 * earlier ones. inspa reads it this way:
 *
 * - **One modifier**: its contexts become inspa modes. The default context is the base mode
 *   ({@link BASE_MODE}: the sets plus the default context's files), every other context is a mode of
 *   its own name (`theme: light | dark` → `base` (light) and `dark`).
 * - **Two or more modifiers** (brand × theme): a read-only matrix in v1. Its values are shown (each
 *   context's files as a mode of the context's name) and every edit is refused with a reason. A file a
 *   single-modifier resolver also lists stays editable through that resolver.
 * - `$extensions.mode` stays the fallback for every other tokens JSON file; inspa invents no `$modes`.
 *
 * An edit in mode X lands in the file of that mode's layer that defines the token (the last one in
 * resolution order, as that is the value that wins); when none does, in the layer's last source.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { BASE_MODE } from "./token-themes.js";

/** One token file a resolver lists, and the inspa mode its values are. */
export interface ResolverFile {
  /** Root-relative, POSIX. */
  file: string;
  /** {@link BASE_MODE} for sets and the default context, else the context's name. */
  mode: string;
  /** The resolver that gives this file its mode. */
  resolver: string;
  /** Set when only a multi-modifier resolver lists the file: why it can't be edited. */
  readOnly?: string;
}

export interface ResolverInfo {
  /** Root-relative, POSIX. */
  file: string;
  /** Modifier → its context names. */
  modifiers: Record<string, string[]>;
  /** Mode id → `<modifier>:<context>` (single-modifier resolvers only): `{ base: "theme:light", dark: "theme:dark" }`. */
  modeMap?: Record<string, string>;
  /** Mode id → the files of that mode's layer, in resolution order (single-modifier resolvers only). */
  layers?: Record<string, string[]>;
  /** Why the resolver is read-only (two or more modifiers), else absent. */
  readOnly?: string;
}

export interface ResolverLayout {
  resolvers: ResolverInfo[];
  /** Every token file the resolvers list, each once, in resolution order (single-modifier resolvers first). */
  files: ResolverFile[];
}

/** The refusal for a token only a brand × theme (multi-modifier) resolver defines. */
export const matrixReason = (resolver: string, modifiers: readonly string[]) =>
  `${resolver} has ${modifiers.length} modifiers (${modifiers.join(" × ")}), so its values are a matrix; inspa shows them but doesn't edit them yet. Edit the token files it lists.`;

/** A resolver file: `tokens.resolver.json`, `*.resolver.json` or `resolver.json`. */
export const isResolverFile = (name: string) => name === "resolver.json" || name.endsWith(".resolver.json");

const posix = (p: string) => p.split(path.sep).join("/");

/** `#/sets/base` → the node at that JSON pointer in `doc`. */
function pointer(doc: unknown, ref: string): unknown {
  return ref
    .replace(/^#\//, "")
    .split("/")
    .map((k) => k.replace(/~1/g, "/").replace(/~0/g, "~"))
    .reduce<unknown>((node, k) => (node && typeof node === "object" ? (node as Record<string, unknown>)[k] : undefined), doc);
}

/** The file `$ref`s of a list of sources, root-relative (relative to the resolver's folder); inline sources are skipped. */
function sourceFiles(root: string, resolverRel: string, sources: unknown): string[] {
  if (!Array.isArray(sources)) return [];
  const dir = path.posix.dirname(resolverRel);
  const out: string[] = [];
  for (const s of sources) {
    const ref = s && typeof s === "object" ? (s as Record<string, unknown>).$ref : undefined;
    if (typeof ref !== "string" || ref.startsWith("#")) continue;
    const file = path.posix.normalize(path.posix.join(dir, ref.split("#")[0]!));
    // Never outside the project.
    if (file.startsWith("../") || path.isAbsolute(file)) continue;
    out.push(posix(path.relative(root, path.join(root, file))));
  }
  return out;
}

interface ParsedResolver {
  info: ResolverInfo;
  /** In resolution order: a set's files (base), or a modifier's contexts. */
  order: Array<{ set: string[] } | { modifier: string; contexts: Record<string, string[]>; default: string | undefined }>;
}

/** Read one resolver file; null when it isn't a resolver (no `resolutionOrder`) or isn't valid JSON. */
function parseResolver(root: string, rel: string): ParsedResolver | null {
  let doc: Record<string, unknown>;
  try {
    doc = JSON.parse(readFileSync(path.join(root, rel), "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!doc || typeof doc !== "object" || !Array.isArray(doc.resolutionOrder)) return null;
  const order: ParsedResolver["order"] = [];
  const modifiers: Record<string, string[]> = {};
  for (const entry of doc.resolutionOrder as unknown[]) {
    const ref = entry && typeof entry === "object" ? (entry as Record<string, unknown>).$ref : undefined;
    // An inline set or modifier: its `sources` / `contexts` sit on the entry itself.
    const node = (typeof ref === "string" ? pointer(doc, ref) : entry) as Record<string, unknown> | undefined;
    if (!node || typeof node !== "object") continue;
    const kind = typeof ref === "string" ? ref.replace(/^#\//, "").split("/")[0] : (node.type as string | undefined);
    const name = typeof ref === "string" ? ref.replace(/^#\//, "").split("/")[1]! : String(node.name ?? "");
    if (kind === "modifiers" || kind === "modifier" || (node.contexts && typeof node.contexts === "object")) {
      const contexts: Record<string, string[]> = {};
      for (const [c, srcs] of Object.entries((node.contexts ?? {}) as Record<string, unknown>)) contexts[c] = sourceFiles(root, rel, srcs);
      const def = typeof node.default === "string" ? node.default : undefined;
      modifiers[name] = Object.keys(contexts);
      order.push({ modifier: name, contexts, default: def });
    } else {
      order.push({ set: sourceFiles(root, rel, node.sources) });
    }
  }
  const names = Object.keys(modifiers);
  const info: ResolverInfo = { file: rel, modifiers };
  if (names.length >= 2) {
    info.readOnly = matrixReason(rel, names);
  } else {
    const layers: Record<string, string[]> = { [BASE_MODE]: [] };
    const modeMap: Record<string, string> = {};
    for (const o of order) {
      if ("set" in o) {
        layers[BASE_MODE]!.push(...o.set);
        continue;
      }
      const def = o.default ?? Object.keys(o.contexts)[0];
      for (const [c, files] of Object.entries(o.contexts)) {
        const mode = c === def ? BASE_MODE : c;
        modeMap[mode] = `${o.modifier}:${c}`;
        (layers[mode] ??= []).push(...files);
      }
    }
    info.layers = layers;
    info.modeMap = modeMap;
  }
  return { info, order };
}

/**
 * The resolvers among `resolverFiles` (root-relative) and the mode of every token file they list.
 * Single-modifier resolvers come first and win a file's mode; a file only matrix resolvers list is read-only.
 */
export function readResolverLayout(root: string, resolverFiles: readonly string[]): ResolverLayout | null {
  const parsed = resolverFiles.map((f) => parseResolver(root, posix(f))).filter((p): p is ParsedResolver => p !== null);
  if (!parsed.length) return null;
  parsed.sort((a, b) => Number(!!a.info.readOnly) - Number(!!b.info.readOnly));
  const files: ResolverFile[] = [];
  const seen = new Set<string>();
  const add = (f: ResolverFile) => {
    if (seen.has(f.file)) return;
    seen.add(f.file);
    files.push(f);
  };
  for (const p of parsed) {
    if (!p.info.readOnly) {
      for (const [mode, list] of Object.entries(p.info.layers!)) for (const file of list) add({ file, mode, resolver: p.info.file });
      continue;
    }
    for (const o of p.order) {
      if ("set" in o) {
        for (const file of o.set) add({ file, mode: BASE_MODE, resolver: p.info.file, readOnly: p.info.readOnly });
        continue;
      }
      const def = o.default ?? Object.keys(o.contexts)[0];
      for (const [c, list] of Object.entries(o.contexts)) {
        for (const file of list) add({ file, mode: c === def ? BASE_MODE : c, resolver: p.info.file, readOnly: p.info.readOnly });
      }
    }
  }
  return { resolvers: parsed.map((p) => p.info), files };
}

/** The layout entry of a root-relative file, or undefined when no resolver lists it. */
export function resolverFileOf(layout: ResolverLayout | null | undefined, file: string): ResolverFile | undefined {
  return layout?.files.find((f) => f.file === file);
}

/**
 * Where an edit of the token in `mode` goes: the file of that mode's layer (in the first
 * single-modifier resolver that has the mode) that defines it, the last one in resolution order;
 * else that layer's last source. `defines(file)` says whether a file defines the token.
 * `{ refuse }` when only read-only files define it; null when no resolver has the mode.
 */
export function resolverTarget(
  layout: ResolverLayout,
  mode: string,
  defines: (file: string) => boolean,
): { file: string; defined: boolean } | { refuse: string } | null {
  const writable = layout.files.some((f) => !f.readOnly && defines(f.file));
  if (!writable) {
    const ro = layout.files.find((f) => f.readOnly && defines(f.file));
    return ro ? { refuse: ro.readOnly! } : null;
  }
  for (const r of layout.resolvers) {
    if (r.readOnly) continue;
    const layer = r.layers?.[mode];
    if (!layer?.length) continue;
    const hit = [...layer].reverse().find(defines);
    if (hit) return { file: hit, defined: true };
    return { file: layer[layer.length - 1]!, defined: false };
  }
  return null;
}
