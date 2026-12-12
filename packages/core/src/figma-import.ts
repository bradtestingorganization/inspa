/**
 * Figma on-ramp, frames (#557, was #450; master doc › Product features › Explore without Figma, FR-20, P1-1):
 * a pasted Figma frame link comes in as a lo-fi explore draft built from the repo's components.
 *
 * One way in, permanently (Decisions › Figma, 29 Nov): this module only ever sends `GET` requests to Figma's REST
 * API, with the user's own token. There is no export, no sync and no write of any kind to Figma.
 *
 * - {@link fetchFigmaFrame} reads one frame (`GET /v1/files/:key/nodes?ids=…`) and, when asked, its rendered image
 *   (`GET /v1/images/:key`), which lands beside the draft as `reference.png`.
 * - {@link mapFigmaFrame} maps layers to the repo's components: a Code Connect mapping first (by component key or
 *   node id), else the nearest repo component by name (the instance's main component, its component set, then the
 *   layer's own name). Layers that map to nothing become plain markup and are listed, never guessed silently.
 * - {@link importFigmaFrame} keeps the result as an explore draft (`createExploreDraft`), so nothing reaches the
 *   working tree, the branch or a hand-off until Make it real.
 *
 * `fetch` is a parameter so tests never call Figma.
 */
import { type Dirent, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { ExploreDraftRecord, ExploreParent, FigmaReference } from "@inspa/protocol";
import { discoverComponents, loadConfig, type DesignSystemComponent } from "./context.js";
import { createExploreDraft } from "./explore-drafts.js";
import { parseFigmaUrl } from "./figma.js";
import type { OnSystemScore } from "@inspa/protocol";
import { discoverTokens } from "./context.js";
import { onSystemScore, type ScoreComponent } from "./edit/check-pass.js";
import { checkDiff, type TokenInput } from "./guardrails/offSystem.js";

export const FIGMA_API = "https://api.figma.com";

/** The subset of Figma's REST node shape the on-ramp reads. */
export interface FigmaNode {
  id: string;
  name: string;
  type: string;
  children?: FigmaNode[];
  /** INSTANCE only: the main component's node id (a key of the response's `components`). */
  componentId?: string;
  /** TEXT only. */
  characters?: string;
  layoutMode?: "NONE" | "HORIZONTAL" | "VERTICAL";
  itemSpacing?: number;
  /** Size on the canvas; the nearest match reads its shape (a 1 px rule, a 40 px tall control). */
  absoluteBoundingBox?: { x?: number; y?: number; width: number; height: number };
  /** Paints; an IMAGE fill makes a rectangle a picture. */
  fills?: Array<{ type: string }>;
}

interface FigmaComponentMeta {
  key?: string;
  name?: string;
  componentSetId?: string;
  /** True when the component comes from a published library file, not this file. */
  remote?: boolean;
}

/** `GET /v1/files/:key/nodes` (one entry of `nodes`). */
export interface FigmaNodesEntry {
  document: FigmaNode;
  components?: Record<string, FigmaComponentMeta>;
  componentSets?: Record<string, { key?: string; name?: string; remote?: boolean }>;
}

export interface FigmaFrame {
  ref: FigmaReference;
  entry: FigmaNodesEntry;
  /** The frame rendered as PNG, when it was asked for and Figma gave one. */
  image?: Uint8Array;
}

export type FigmaFetch = (
  url: string,
  init: { method: "GET"; headers: Record<string, string> },
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

export type FigmaImportErrorCode = "bad-link" | "no-token" | "figma" | "not-found";

/** A Figma import that can't be done. The message is written for the designer. */
export class FigmaImportError extends Error {
  constructor(
    readonly code: FigmaImportErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "FigmaImportError";
  }
}

export interface FigmaReadOptions {
  /** The user's own Figma token (Settings › Connections). Sent only to api.figma.com. */
  token: string;
  /** Defaults to the global `fetch`. Tests pass a fake. */
  fetch?: FigmaFetch;
  /** Also read the frame as a PNG for the reference image. */
  image?: boolean;
}

/** Only GETs, only with the token header. The one door to Figma. */
async function figmaGet(fetchFn: FigmaFetch, url: string, token: string, what: string) {
  const res = await fetchFn(url, { method: "GET", headers: { "X-Figma-Token": token } });
  if (res.status === 403 || res.status === 401)
    throw new FigmaImportError("figma", `Figma refused the token reading ${what}: check it in Settings › Connections`);
  if (res.status === 404) throw new FigmaImportError("not-found", `Figma has no ${what} at that link`);
  if (!res.ok) throw new FigmaImportError("figma", `Figma answered ${res.status} reading ${what}`);
  return res;
}

/** Read one frame from a figma.com link through Figma's REST API. Read-only. */
export async function fetchFigmaFrame(link: string | FigmaReference, opts: FigmaReadOptions): Promise<FigmaFrame> {
  const ref = typeof link === "string" ? parseFigmaUrl(link) : link;
  if (!ref) throw new FigmaImportError("bad-link", "That isn't a Figma design link");
  if (!ref.nodeId) throw new FigmaImportError("bad-link", "Pick a frame in Figma and copy its link (it needs a node-id)");
  const token = String(opts.token ?? "").trim();
  if (!token) throw new FigmaImportError("no-token", "Add your Figma token in Settings › Connections first");
  const fetchFn = opts.fetch ?? (globalThis.fetch as unknown as FigmaFetch);
  const key = encodeURIComponent(ref.fileKey);
  const ids = encodeURIComponent(ref.nodeId);
  const res = await figmaGet(fetchFn, `${FIGMA_API}/v1/files/${key}/nodes?ids=${ids}`, token, "that frame");
  const body = (await res.json()) as { nodes?: Record<string, FigmaNodesEntry | null> };
  const entry = body.nodes?.[ref.nodeId];
  if (!entry?.document) throw new FigmaImportError("not-found", "Figma has no frame at that link");
  const frame: FigmaFrame = { ref, entry };
  if (opts.image) {
    const img = await figmaGet(fetchFn, `${FIGMA_API}/v1/images/${key}?ids=${ids}&format=png&scale=1`, token, "the frame's image");
    const url = ((await img.json()) as { images?: Record<string, string | null> }).images?.[ref.nodeId];
    // The rendered image is served from Figma's image host; still a GET, still read-only.
    if (url && /^https:\/\//.test(url)) {
      const bytes = await fetchFn(url, { method: "GET", headers: {} });
      if (bytes.ok) frame.image = new Uint8Array(await bytes.arrayBuffer());
    }
  }
  return frame;
}

// ---- mapping -----------------------------------------------------------

export interface FigmaLayerRef {
  id: string;
  name: string;
  type: string;
}

export interface FigmaMappedLayer extends FigmaLayerRef {
  component: string;
  file: string;
  via: "code-connect" | "component" | "component-set" | "layer-name";
  /** Not an exact name: the nearest repo component by name and structure (shown as a name match). */
  nearest?: true;
}

export interface FigmaMapping {
  mapped: FigmaMappedLayer[];
  /** Layers that became plain markup. Always listed. */
  unmapped: FigmaLayerRef[];
  /** mapped / (mapped + unmapped); 1 for a frame with nothing to map. */
  score: number;
}

/** Figma component id, component key or node id → repo component name. */
export type CodeConnectMap = Readonly<Record<string, string>>;

const CONTAINERS = new Set(["FRAME", "GROUP", "SECTION", "COMPONENT", "COMPONENT_SET"]);

/** "Button/Primary", "Type=Primary, Size=L", "  card " → a lookup key ("button", "type", "card"). */
export function figmaNameKey(name: string): string {
  const head = name.split("/")[0]!.split(/[=,]/)[0]!;
  return head.toLowerCase().replace(/[^a-z0-9]/g, "");
}

// ---- nearest match: name and structure ------------------------------------

/** What a part is, read from its structure: a repo component's root element, or a Figma layer's shape. */
export type PartRole = "button" | "link" | "field" | "image" | "divider" | "list" | "table" | "heading";

/** Repo component name → the role of the element it renders at its root, when that element says one. */
export type ComponentRoles = Readonly<Record<string, PartRole>>;

const TAG_ROLES: Record<string, PartRole> = {
  button: "button",
  a: "link",
  input: "field",
  textarea: "field",
  select: "field",
  img: "image",
  picture: "image",
  svg: "image",
  hr: "divider",
  ul: "list",
  ol: "list",
  table: "table",
  h1: "heading",
  h2: "heading",
  h3: "heading",
  h4: "heading",
  h5: "heading",
  h6: "heading",
};

/** Words that name a variant, not a part: "Button/Primary/Large" is a button. */
const NOISE = new Set(
  "primary secondary tertiary ghost outline solid small medium large default size state type variant style the and of with item frame group layer copy instance on off true false hover pressed active disabled focus".split(
    " ",
  ),
);
/** Same part, other word. Each word maps to the group's first word. */
const SYNONYMS = new Map<string, string>(
  [
    ["button", "btn", "cta"],
    ["divider", "separator", "rule", "hr"],
    ["field", "input", "textfield", "textbox"],
    ["image", "img", "photo", "picture", "thumbnail"],
    ["badge", "pill", "tag", "chip", "lozenge"],
    ["link", "anchor", "hyperlink"],
    ["avatar", "profile"],
    ["icon", "glyph"],
    ["modal", "dialog"],
    ["dropdown", "select", "picker"],
    ["toggle", "switch"],
  ].flatMap((group) => group.map((w) => [w, group[0]!] as [string, string])),
);

/** "StatusPill", "Status badge", "Button/Primary", "Tone=Red" → ["status", "badge"], ["button"], ["red"]. */
export function nameWords(name: string): string[] {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !NOISE.has(w) && !/^\d+$/.test(w));
  return [...new Set(words.map((w) => SYNONYMS.get(w) ?? w))];
}

/**
 * A Figma layer's role from its structure alone: a 1–2 px rule is a divider, an image fill or a vector is an image, a
 * short box holding one line of text (and at most one icon) is a control. Undefined when the shape says nothing.
 */
export function figmaLayerRole(node: FigmaNode): PartRole | "control" | undefined {
  const box = node.absoluteBoundingBox;
  if (node.type === "LINE") return "divider";
  if ((node.type === "RECTANGLE" || node.type === "ELLIPSE") && node.fills?.some((f) => f.type === "IMAGE")) return "image";
  if (node.type === "RECTANGLE" && box && Math.min(box.width, box.height) <= 2 && Math.max(box.width, box.height) >= 16) return "divider";
  if (node.type === "VECTOR" || node.type === "BOOLEAN_OPERATION") return "image";
  const kids = node.children ?? [];
  if (kids.length && box && box.height <= 56) {
    const texts = kids.filter((k) => k.type === "TEXT").length;
    const icons = kids.filter((k) => k.type === "VECTOR" || k.type === "INSTANCE" || k.type === "BOOLEAN_OPERATION").length;
    if (texts === 1 && icons <= 1 && texts + icons === kids.length) return "control";
  }
  if (kids.length >= 3 && node.layoutMode === "VERTICAL" && new Set(kids.map((k) => k.name)).size === 1) return "list";
  return undefined;
}

const CONTROL_ROLES = new Set<PartRole>(["button", "link", "field"]);

/** true: the shapes agree; false: they say different things; undefined: one of them says nothing. */
function rolesAgree(layer: PartRole | "control" | undefined, component: PartRole | undefined): boolean | undefined {
  if (!layer || !component) return undefined;
  if (layer === "control") return CONTROL_ROLES.has(component);
  if (layer === "list") return component === "list" || component === "table";
  return layer === component;
}

/** The repo component's root element: the first intrinsic JSX tag it returns, read from its source near `line`. */
export function componentRoles(root: string, components: readonly DesignSystemComponent[]): Record<string, PartRole> {
  const out: Record<string, PartRole> = {};
  const files = new Map<string, string[]>();
  for (const c of components) {
    let lines = files.get(c.file);
    if (!lines) {
      try {
        lines = readFileSync(path.join(root, c.file), "utf8").split(/\r?\n/);
      } catch {
        lines = [];
      }
      files.set(c.file, lines);
    }
    const body = lines.slice(Math.max(0, c.line - 1), c.line + 59).join("\n");
    const tag = /(?:return|=>)\s*\(?\s*<([a-z][a-z0-9]*)\b/.exec(body)?.[1];
    const role = tag ? TAG_ROLES[tag] : undefined;
    if (role) out[c.name] = role;
  }
  return out;
}

/**
 * Which layers count, and what each maps to. A layer counts when it is an INSTANCE (its children are the
 * component's own and are not walked), a leaf that isn't text (rectangles, vectors, images), or a container whose
 * name is a repo component. Text is content and plain containers are structure: neither counts, so the score says
 * how much of the frame's parts are the repo's components.
 *
 * Matching, in order: Code Connect; the exact component name (the instance's main component, its set, the layer);
 * then the nearest component by name and structure (`nearest: true`): the repo component sharing the most name words
 * with the layer (synonyms count: btn and Button, pill and Badge), whose root element doesn't contradict the layer's
 * shape ({@link figmaLayerRole} against {@link componentRoles}; a shape that agrees breaks ties). Two equally near
 * components are a guess, so the layer is listed instead.
 */
export function mapFigmaFrame(
  entry: FigmaNodesEntry,
  components: readonly DesignSystemComponent[],
  codeConnect: CodeConnectMap = {},
  roles: ComponentRoles = {},
): FigmaMapping {
  const byKey = new Map<string, DesignSystemComponent>();
  for (const c of components) if (!byKey.has(figmaNameKey(c.name))) byKey.set(figmaNameKey(c.name), c);
  const byName = new Map(components.map((c) => [c.name, c]));
  const mapped: FigmaMappedLayer[] = [];
  const unmapped: FigmaLayerRef[] = [];

  const resolve = (node: FigmaNode): Omit<FigmaMappedLayer, keyof FigmaLayerRef> | null => {
    const meta = node.componentId ? entry.components?.[node.componentId] : undefined;
    // Code Connect links usually point at the component set; an instance's componentId is one variant of it.
    const setMeta = meta?.componentSetId ? entry.componentSets?.[meta.componentSetId] : undefined;
    for (const k of [node.componentId, meta?.key, meta?.componentSetId, setMeta?.key, node.id]) {
      const c = k ? byName.get(codeConnect[k] ?? "") : undefined;
      if (c) return { component: c.name, file: c.file, via: "code-connect" };
    }
    const set = meta?.componentSetId ? entry.componentSets?.[meta.componentSetId]?.name : undefined;
    const tries: Array<[string | undefined, FigmaMappedLayer["via"]]> = [
      [meta?.name, "component"],
      [set, "component-set"],
      [node.name, "layer-name"],
    ];
    for (const [name, via] of tries) {
      const c = name ? byKey.get(figmaNameKey(name)) : undefined;
      if (c) return { component: c.name, file: c.file, via };
    }
    return null;
  };

  const nearest = (node: FigmaNode): Omit<FigmaMappedLayer, keyof FigmaLayerRef> | null => {
    const meta = node.componentId ? entry.components?.[node.componentId] : undefined;
    const set = meta?.componentSetId ? entry.componentSets?.[meta.componentSetId]?.name : undefined;
    const words = new Set([node.name, meta?.name, set].flatMap((n) => (n ? nameWords(n) : [])));
    if (!words.size) return null;
    const role = figmaLayerRole(node);
    let best: { c: DesignSystemComponent; score: number } | null = null;
    let tie = false;
    for (const c of components) {
      const overlap = nameWords(c.name).filter((w) => words.has(w)).length;
      if (!overlap) continue;
      const agree = rolesAgree(role, roles[c.name]);
      if (agree === false) continue;
      const score = overlap * 2 + (agree ? 1 : 0);
      if (!best || score > best.score) [best, tie] = [{ c, score }, false];
      else if (score === best.score && best.c.name !== c.name) tie = true;
    }
    // Two components equally near is a guess: the layer is listed instead.
    return best && !tie ? { component: best.c.name, file: best.c.file, via: "layer-name", nearest: true } : null;
  };

  const walk = (node: FigmaNode, top: boolean) => {
    const layer = { id: node.id, name: node.name, type: node.type };
    if (node.type === "TEXT") return;
    const isInstance = node.type === "INSTANCE";
    const isContainer = CONTAINERS.has(node.type) && !isInstance;
    // Exact matches first; the nearest match only for the parts that count (instances and leaves), never containers.
    const hit = top ? null : (resolve(node) ?? (isInstance || (!isContainer && !node.children?.length) ? nearest(node) : null));
    if (isInstance || (!isContainer && !node.children?.length) || hit) {
      if (hit) mapped.push({ ...layer, ...hit });
      else unmapped.push(layer);
      if (isInstance || hit) return;
    }
    for (const child of node.children ?? []) walk(child, false);
  };
  walk(entry.document, true);
  const total = mapped.length + unmapped.length;
  return { mapped, unmapped, score: total ? mapped.length / total : 1 };
}

const CODE_CONNECT_FILE = /\.figma\.(t|j)sx?$/;
const CODE_CONNECT_CALL = /figma\.connect\(\s*([A-Za-z_$][\w$]*)\s*,\s*(["'`])(https?:\/\/[^"'`\s]+)\2/g;
const SKIP_DIRS = new Set(["node_modules", ".git", ".inspa", "dist", "build", ".next", "coverage"]);

/** One `figma.connect(Component, url)` in the repo: the Figma file and node it points at. */
export interface CodeConnectLink {
  fileKey: string;
  nodeId: string;
  component: string;
}

/** Every `figma.connect(Button, "https://figma.com/design/…?node-id=1-2")` in the repo's `*.figma.tsx` files. Read from disk only. */
export function discoverCodeConnectLinks(root: string, maxFiles = 2000): CodeConnectLink[] {
  const out: CodeConnectLink[] = [];
  let seen = 0;
  const walk = (dir: string, depth: number) => {
    if (depth > 12 || seen >= maxFiles) return;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (seen >= maxFiles) return;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) walk(path.join(dir, e.name), depth + 1);
      } else if (e.isFile() && CODE_CONNECT_FILE.test(e.name)) {
        seen++;
        let text: string;
        try {
          text = readFileSync(path.join(dir, e.name), "utf8");
        } catch {
          continue;
        }
        for (const m of text.matchAll(CODE_CONNECT_CALL)) {
          const ref = parseFigmaUrl(m[3]!);
          if (ref?.nodeId) out.push({ fileKey: ref.fileKey, nodeId: ref.nodeId, component: m[1]! });
        }
      }
    }
  };
  walk(root, 0);
  return out;
}

/**
 * The repo's Code Connect mappings into one Figma file, as node id → component name (`1:2` → `Button`).
 *
 * Node ids are only unique within one Figma file, so with `fileKey` only links into that file count: a mapping for
 * `1:2` in a library file must never label layer `1:2` of another file. A published library's components are matched
 * by {@link libraryCodeConnect} instead, through their component keys.
 */
export function discoverCodeConnect(root: string, fileKey?: string, maxFiles = 2000): Record<string, string> {
  const out: Record<string, string> = {};
  for (const l of discoverCodeConnectLinks(root, maxFiles)) {
    if (fileKey !== undefined && l.fileKey !== fileKey) continue;
    if (!(l.nodeId in out)) out[l.nodeId] = l.component;
  }
  return out;
}

/** At most this many library components are looked up per import: one GET each. */
export const LIBRARY_LOOKUP_LIMIT = 40;

/**
 * Code Connect across files. A frame that uses a published library's components holds them as `remote` components
 * whose node ids belong to the library file, so the repo's `figma.connect` links point into that library, not into
 * the frame's file. For each remote component set and component in the frame, Figma's `GET /v1/component_sets/:key`
 * (`/v1/components/:key`) names the library file and node it lives at; when the repo has a Code Connect link to
 * exactly that file and node, the key maps to that repo component. Returns component key → component name, which
 * {@link mapFigmaFrame} already looks up (an instance's `meta.key` and its set's `setMeta.key`).
 *
 * Only GETs, only when the repo has links into another file, at most {@link LIBRARY_LOOKUP_LIMIT} of them. A lookup
 * Figma refuses (a library the token can't read) is skipped: that layer falls back to name matching, and is listed
 * if nothing matches.
 */
export async function libraryCodeConnect(
  entry: FigmaNodesEntry,
  fileKey: string,
  links: readonly CodeConnectLink[],
  opts: Pick<FigmaReadOptions, "token" | "fetch">,
): Promise<Record<string, string>> {
  const byNode = new Map<string, string>();
  for (const l of links) {
    const at = `${l.fileKey} ${l.nodeId}`;
    if (l.fileKey !== fileKey && !byNode.has(at)) byNode.set(at, l.component);
  }
  const out: Record<string, string> = {};
  if (!byNode.size) return out;
  const wanted: Array<[key: string, kind: "components" | "component_sets"]> = [];
  const seen = new Set<string>();
  const want = (key: string | undefined, kind: "components" | "component_sets") => {
    if (key && !seen.has(key)) {
      seen.add(key);
      wanted.push([key, kind]);
    }
  };
  // Sets first: Code Connect links usually point at the component set, and one set covers all its variants.
  for (const set of Object.values(entry.componentSets ?? {})) if (set.remote) want(set.key, "component_sets");
  for (const c of Object.values(entry.components ?? {})) if (c.remote) want(c.key, "components");
  const fetchFn = opts.fetch ?? (globalThis.fetch as unknown as FigmaFetch);
  for (const [key, kind] of wanted.slice(0, LIBRARY_LOOKUP_LIMIT)) {
    try {
      const res = await figmaGet(fetchFn, `${FIGMA_API}/v1/${kind}/${encodeURIComponent(key)}`, opts.token, "a library component");
      const meta = ((await res.json()) as { meta?: { file_key?: string; node_id?: string } }).meta;
      const component = meta?.file_key && meta.node_id ? byNode.get(`${meta.file_key} ${meta.node_id}`) : undefined;
      if (component) out[key] = component;
    } catch {
      // Not readable with this token: name matching still applies.
    }
  }
  return out;
}

// ---- the draft's code ---------------------------------------------------

// Every name and text here comes from the Figma file, which may be shared with anyone. It reaches the draft's code
// only as a JS string literal inside an expression (`{"…"}`), as JSX text with nothing JSX reads in it, or inside a
// comment it cannot close. Never in a quoted JSX attribute: JSX attribute strings have no escapes, so `\"` ends one.

/** A JS string literal. `JSON.stringify` escapes quotes, backslashes and control characters. */
const jsString = (s: string) => JSON.stringify(s);
/** An attribute value that is always a string expression: `={"…"}`. */
const jsxAttr = (s: string) => `{${jsString(s)}}`;
/** Plain words stay JSX text; anything JSX reads (`{ } < > &`), a line break or edge spaces becomes one string expression. */
const jsxText = (s: string) => (/^[^{}<>&\r\n\u2028\u2029]+$/.test(s) && s.trim() === s ? s : `{${jsString(s)}}`);
/** Inside `/* … *\/`: no `*\/` to close it early, and on one line. */
const jsxComment = (s: string) => s.replace(/\*\//g, "* /").replace(/[\r\n\u2028\u2029]+/g, " ");
/** A Figma node type is a plain word (`VECTOR`); anything else is left out. */
const layerType = (s: string) => (/^[A-Z][A-Z_]*$/.test(s) ? s : "layer");
/** Component names are written into the code as identifiers, so only plain identifiers are. */
const isIdentifier = (s: string) => /^[A-Za-z_$][\w$]*$/.test(s);

/** Where a repo file is from `inspa/drafts/<id>/A.tsx`, without its extension. */
function importPath(file: string): string {
  return `../../../${file.replace(/\.[jt]sx?$/, "")}`;
}

/** The lo-fi take: mapped layers as the repo's components, the rest as plain flex markup, each one named. */
export function figmaFrameToTsx(entry: FigmaNodesEntry, mapping: FigmaMapping): string {
  // A mapping whose component isn't a plain identifier is not written as one: that layer comes in as plain markup.
  const usable = mapping.mapped.filter((m) => isIdentifier(m.component));
  const hits = new Map(usable.map((m) => [m.id, m]));
  const misses = new Set([...mapping.unmapped.map((m) => m.id), ...mapping.mapped.filter((m) => !hits.has(m.id)).map((m) => m.id)]);
  const imports = new Map<string, string>();
  for (const m of usable) imports.set(m.component, m.file);

  const render = (node: FigmaNode, depth: number): string => {
    const pad = "  ".repeat(depth);
    const hit = hits.get(node.id);
    if (hit) return `${pad}<${hit.component} />`;
    if (node.type === "TEXT") return `${pad}<p>${jsxText(node.characters ?? node.name)}</p>`;
    if (misses.has(node.id))
      return `${pad}{/* Figma layer not mapped to a component: ${jsxComment(node.name)} (${layerType(node.type)}) */}\n${pad}<div data-figma-layer=${jsxAttr(node.name)} />`;
    const dir = node.layoutMode === "HORIZONTAL" ? "row" : "column";
    const sp = node.itemSpacing;
    const gap = typeof sp === "number" && Number.isFinite(sp) && sp > 0 ? `, gap: ${Math.round(sp)}` : "";
    const kids = (node.children ?? []).map((c) => render(c, depth + 1)).join("\n");
    const open = `${pad}<div data-figma-layer=${jsxAttr(node.name)} style={{ display: "flex", flexDirection: "${dir}"${gap} }}>`;
    return kids ? `${open}\n${kids}\n${pad}</div>` : `${open}</div>`;
  };

  const head = [...imports]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, file]) => `import { ${name} } from ${jsString(importPath(file))};`)
    .join("\n");
  const body = render(entry.document, 2);
  return `${head ? `${head}\n\n` : ""}/** Brought in from Figma: ${jsxComment(entry.document.name)}. A lo-fi explore draft; nothing is in the code until Make it real. */\nexport default function FigmaFrame() {\n  return (\n${body}\n  );\n}\n`;
}

// ---- landing ------------------------------------------------------------

export interface FigmaImportOptions extends FigmaReadOptions {
  /** The screen the draft sits beside, if any. */
  parent?: ExploreParent | null;
  /** Who brought it in, for the intent record. */
  by?: string;
  /** Code Connect mappings, when the file has them. */
  codeConnect?: CodeConnectMap;
}

export interface FigmaImportResult {
  draft: ExploreDraftRecord;
  mapping: FigmaMapping;
  /** The check pass's on-system score of the draft's code (RN-12); also kept in `figma.json` as `onSystem`. */
  onSystem: OnSystemScore;
}

/**
 * How much of a Figma import's code is on-system, scored the way the check pass scores an agent step (RN-12,
 * {@link onSystemScore}): every use of a repo component and every project token counts as on-system, every raw value
 * the off-system guardrail flags (an unmapped layer's `gap: 12` when the project has spacing tokens) as raw. The whole
 * file is new, so every line counts. PF-Explore: "The check pass scores how much is on-system."
 */
export function figmaOnSystemScore(tsx: string, components: readonly ScoreComponent[], tokens?: TokenInput): OnSystemScore {
  const before = {};
  const after = { "A.tsx": tsx };
  const findings = checkDiff({ before, after, ...(tokens ? { tokens } : {}) });
  return onSystemScore({ before, after, findings, components, ...(tokens ? { tokens } : {}) });
}

/**
 * Bring a Figma frame in as a lo-fi explore draft: `A.tsx` built from the repo's components, `figma.json` (the
 * mapping, with every unmapped layer listed) and `reference.png` (the original frame) when Figma rendered one.
 * Nothing on disk changes and nothing is written to Figma.
 */
export async function importFigmaFrame(root: string, sessionId: string, link: string | FigmaReference, opts: FigmaImportOptions): Promise<FigmaImportResult> {
  const frame = await fetchFigmaFrame(link, { ...opts, image: opts.image ?? true });
  let components: DesignSystemComponent[] = [];
  try {
    components = discoverComponents(root, loadConfig(root));
  } catch {
    // No inventory: every layer comes in as plain markup, and is listed.
  }
  let codeConnect = opts.codeConnect;
  if (!codeConnect) {
    const links = discoverCodeConnectLinks(root);
    const local: Record<string, string> = {};
    for (const l of links) if (l.fileKey === frame.ref.fileKey && !(l.nodeId in local)) local[l.nodeId] = l.component;
    codeConnect = { ...(await libraryCodeConnect(frame.entry, frame.ref.fileKey, links, opts)), ...local };
  }
  const mapping = mapFigmaFrame(frame.entry, components, codeConnect, componentRoles(root, components));
  const files: Record<string, string | Uint8Array> = {
    "A.tsx": figmaFrameToTsx(frame.entry, mapping),
  };
  let tokens: TokenInput | undefined;
  try {
    tokens = discoverTokens(root, loadConfig(root)).tokens;
  } catch {
    // No token list: any `var(--x)` counts as a token, as in the check pass.
  }
  const onSystem = figmaOnSystemScore(files["A.tsx"] as string, components, tokens?.length ? tokens : undefined);
  files["figma.json"] = `${JSON.stringify({ source: frame.ref.url, frame: frame.entry.document.name, ...mapping, onSystem }, null, 2)}\n`;
  if (frame.image) files["reference.png"] = frame.image;
  const name = frame.entry.document.name;
  const draft = await createExploreDraft(root, sessionId, {
    name,
    parent: opts.parent ?? null,
    intent: { asked: `Bring in the Figma frame "${name}"`, ...(opts.by ? { by: opts.by } : {}), references: [frame.ref.url] },
    fidelity: "lo-fi",
    files,
  });
  return { draft, mapping, onSystem };
}
