/**
 * Blank-canvas drafts, part 2 (#222, master doc › PANEL-Actions P0-7, gate test 5): the layout tree
 * from part 1 ({@link inferDraftLayout}, `draft-layout.ts`) written as the draft's real code,
 * `inspa/drafts/<name>/A.tsx`, in the project's own styling system with 0 off-token values.
 *
 * - {@link blankDraftSource} turns a tree into source: one default-exported component; one import
 *   line per module, each placed component imported from its real module (the components index that
 *   re-exports it when there is one, else its own file), relative to the draft file; props written
 *   as JSX attributes.
 * - Styling follows the project ({@link blankDraftStyling}): Tailwind classes when it uses Tailwind;
 *   else a co-located `A.module.css` (CSS Modules) or `A.css` (plain CSS) using `var(--space-*)`.
 *   No inline styles, no px, no colours: every space is a token name from the tree.
 * - A draft with no design system places the wireframe kit's parts ({@link WIREFRAME_KIT_IMPORT}, master doc ›
 *   Decisions › Wireframe kit): its take imports the kit's stylesheet once ({@link WIREFRAME_KIT_CSS}), and when the
 *   project has no spacing tokens its layout snaps to the kit's scale ({@link WIREFRAME_KIT_SPACING}, #649).
 * - {@link createBlankDraft} makes an empty draft; {@link writeBlankDraft} stores the arrangement as
 *   `arrangement.json` (so a later edit re-derives the code from it) and rewrites `A.tsx`.
 *
 * The format is in `docs/drafts.md` ("Blank drafts").
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import ts from "typescript";
import { writeFileAtomic } from "./atomic-write.js";
import { discoverTokens, walkProjectFiles } from "./context.js";
import { DRAFT_FIRST_TAKE, draftDir, ensureDesignWorkspace, isDraftName } from "./design-workspace.js";
import { resolveDraftImport } from "./draft-imports.js";
import { readIntent, writeIntent, type IntentRecord } from "./draft-intent.js";
import { inferDraftLayout, type DraftLayout, type DraftLayoutNode, type DraftOffToken, type DraftPlacement } from "./draft-layout.js";
import { nearestSpaceToken } from "./edit/wrap.js";
import { detectTailwind, tailwindTokens } from "./tailwind/theme.js";

/** The module a draft imports the wireframe kit's parts from (`WF-Box` ... in `@inspa/kit/wireframe`, #569). */
export const WIREFRAME_KIT_IMPORT = "@inspa/kit/wireframe";
/** The wireframe kit's stylesheet: a take that places a kit part imports it once, or the parts render unstyled (#649). */
export const WIREFRAME_KIT_CSS = "@inspa/kit/wireframe.css";
/**
 * The wireframe kit's spacing scale (`WIREFRAME_SPACING` in `@inspa/kit/wireframe`, #648; master doc ›
 * DS-Foundations › Space), which `wireframe.css` declares on `:root`. Copied, not imported: the kit's module
 * loads React, which core doesn't. `draft-blank.test.ts` checks this copy against the kit's.
 */
export const WIREFRAME_KIT_SPACING: ReadonlyArray<{ readonly name: string; readonly value: string }> = Object.freeze(
  [4, 8, 12, 16, 24, 32, 48, 64].map((px, i) => Object.freeze({ name: `--wf-space-${i + 1}`, value: `${px}px` })),
);

/** A blank draft's free arrangement, beside its takes. */
export const DRAFT_ARRANGEMENT_FILE = "arrangement.json";
/** What `intent.md` says was asked for a blank draft. */
export const BLANK_DRAFT_ASKED = "blank canvas";

/** How the draft's layout is styled: Tailwind classes, a CSS Module, or a plain stylesheet. */
export type BlankDraftStyling = "tailwind" | "css-modules" | "css";

export interface BlankDraftSourceOptions {
  /** The draft's name; names the component (`welcome` → `WelcomeDraft`) and plain-CSS classes. Default `draft`. */
  name?: string;
  /** Default: {@link blankDraftStyling} of `root`. */
  styling?: BlankDraftStyling;
  /** The take's file name without extension; the stylesheet is named after it. Default `A`. */
  take?: string;
}

export interface BlankDraftSource {
  styling: BlankDraftStyling;
  /** The take's TSX. */
  code: string;
  /** The co-located stylesheet's file name (`A.module.css`, `A.css`); none for Tailwind. */
  cssFile?: string;
  css?: string;
}

const EXTENSIONS = [".tsx", ".ts", ".jsx", ".js"];
const COMPONENT_NAME = /^[A-Z][A-Za-z0-9_$]*$/;
const ATTRIBUTE_NAME = /^[A-Za-z_$][\w$-]*$/;
const INDENT = "  ";

/**
 * The project's styling system for drafts: `tailwind` when it uses Tailwind (`detectTailwind`);
 * else `css-modules` when it has a `*.module.css` file or a bundler that reads them (Vite, Next.js,
 * Create React App); else plain `css`.
 */
export function blankDraftStyling(root: string): BlankDraftStyling {
  if (detectTailwind(root)) return "tailwind";
  const deps = declaredDeps(root);
  if (["vite", "next", "react-scripts", "@vitejs/plugin-react", "@vitejs/plugin-react-swc"].some((d) => deps.has(d))) return "css-modules";
  let files: string[] = [];
  try {
    files = walkProjectFiles(root);
  } catch {
    // no files to read: plain CSS
  }
  return files.some((f) => f.endsWith(".module.css")) ? "css-modules" : "css";
}

/**
 * The spacing tokens a blank draft's layout snaps to: the Tailwind scale (`--spacing-4`, so every
 * space is a class) for a Tailwind project, else the project's own tokens (`discoverTokens`). When
 * the project has no spacing token and `placements` put a wireframe kit part in the draft, the kit's
 * scale is added ({@link WIREFRAME_KIT_SPACING}), so a draft with no design system still has 0
 * off-token values (#649). A project's own spacing scale always wins over the kit's.
 */
export function blankDraftTokens(
  root: string,
  styling: BlankDraftStyling = blankDraftStyling(root),
  placements: readonly DraftPlacement[] = [],
): Array<{ name: string; value: string }> {
  if (styling === "tailwind") {
    const info = detectTailwind(root);
    if (info) return tailwindTokens(info.theme).filter((t) => t.name.startsWith("--spacing-"));
  }
  const own = discoverTokens(root).tokens.map((t) => ({ name: t.name, value: t.value }));
  // No token a space can snap to (the layout's own test) and a kit part in the draft: the kit's scale.
  if (!nearestSpaceToken(own, 1) && placements.some(usesWireframeKit)) return [...own, ...WIREFRAME_KIT_SPACING.map((t) => ({ ...t }))];
  return own;
}

/** True when the placement is a wireframe kit part ({@link WIREFRAME_KIT_IMPORT}). */
function usesWireframeKit(p: DraftPlacement): boolean {
  return p.importPath === WIREFRAME_KIT_IMPORT;
}

/**
 * The TSX (and stylesheet) for a blank draft's layout tree. Throws when a placed component's module
 * can't be found or a component or prop name can't be written as JSX. Reads only.
 */
export function blankDraftSource(root: string, tree: DraftLayout | DraftLayoutNode, options: BlankDraftSourceOptions = {}): BlankDraftSource {
  const top = path.resolve(root);
  const node = "root" in tree ? tree.root : tree;
  const name = options.name ?? "draft";
  const take = options.take ?? "A";
  const styling = options.styling ?? blankDraftStyling(top);
  const fromDir = draftDir(top, isDraftName(name) ? name : "draft");
  const componentName = draftComponentName(name);

  // Imports: one binding per distinct (module, component), named from the sorted list, so moving a
  // box never renames or reorders them.
  const all: DraftPlacement[] = [];
  collect(node, all);
  // A sketch's drawn text is plain text: no component, nothing to import (#1795).
  const placements = all.filter((p) => p.sketch?.kind !== "text");
  const moduleOf = new Map<string, string>();
  for (const p of placements) {
    if (!COMPONENT_NAME.test(p.component)) throw new Error(`"${p.component}" is not a component name a draft can render`);
    const key = `${p.importPath}\0${p.component}`;
    if (!moduleOf.has(key)) moduleOf.set(key, moduleSpecifier(top, fromDir, p));
  }
  const pairs = [...new Set([...moduleOf.entries()].map(([key, spec]) => `${spec}\0${key.split("\0")[1]}`))]
    .map((k) => k.split("\0") as [string, string])
    .sort((a, b) => cmp(a[0], b[0]) || cmp(a[1], b[1]));
  const used = new Set<string>([componentName, "styles"]);
  const local = new Map<string, string>(); // `${spec}\0${component}` → local name
  for (const [spec, component] of pairs) {
    let id = component;
    for (let n = 2; used.has(id); n++) id = `${component}${n}`;
    used.add(id);
    local.set(`${spec}\0${component}`, id);
  }
  const bySpec = new Map<string, string[]>();
  for (const [spec, component] of pairs) {
    const id = local.get(`${spec}\0${component}`)!;
    const list = bySpec.get(spec) ?? [];
    list.push(id === component ? component : `${component} as ${id}`);
    bySpec.set(spec, list);
  }
  const imports = [...bySpec.entries()].map(([spec, names]) => `import { ${names.join(", ")} } from ${JSON.stringify(spec)};`);
  // The kit's look, once, before the draft's own stylesheet so the draft's rules win (#649).
  if (placements.some(usesWireframeKit)) imports.push(`import ${JSON.stringify(WIREFRAME_KIT_CSS)};`);

  const cssFile = styling === "css-modules" ? `${take}.module.css` : styling === "css" ? `${take}.css` : undefined;
  if (styling === "css-modules") imports.push(`import styles from "./${cssFile}";`);
  if (styling === "css") imports.push(`import "./${cssFile}";`);

  const rules: string[] = [];
  const className = (n: Exclude<DraftLayoutNode, { kind: "item" }>, at: number[]): string => {
    if (styling === "tailwind") return `className="${tailwindClasses(n)}"`;
    const cls = at.length ? `n${at.join("_")}` : "root";
    const selector = styling === "css-modules" ? cls : `${plainCssPrefix(name)}__${cls}`;
    rules.push(
      `.${selector} {\n${cssDeclarations(n)
        .map((d) => `${INDENT}${d};`)
        .join("\n")}\n}`,
    );
    return styling === "css-modules" ? `className={styles.${cls}}` : `className="${selector}"`;
  };
  const render = (n: DraftLayoutNode, at: number[], depth: number): string[] => {
    const pad = INDENT.repeat(depth);
    if (n.kind === "item") {
      const p = n.placement;
      if (p.sketch?.kind === "text") return [`${pad}<p data-sketch="text" style={{ margin: 0 }}>${jsxText(String(p.props?.children ?? ""))}</p>`];
      const spec = moduleOf.get(`${p.importPath}\0${p.component}`)!;
      const el = element(local.get(`${spec}\0${p.component}`)!, p.props);
      if (p.sketch?.kind !== "box") return [pad + el];
      // The drawn box as a placeholder block at its size, so the draft shows the drawing even when the component is empty.
      const size = `width: ${Math.round(p.width)}, height: ${Math.round(p.height)}`;
      const label = p.sketch.label ? [`${pad}${INDENT}<span>${jsxText(p.sketch.label)}</span>`] : [];
      return [
        `${pad}<div data-sketch="box" style={{ ${size}, boxSizing: "border-box", border: "1px dashed", overflow: "hidden" }}>`,
        `${pad}${INDENT}${el}`,
        ...label,
        `${pad}</div>`,
      ];
    }
    const attr = className(n, at);
    if (!n.children.length) return [`${pad}<div ${attr} />`];
    return [`${pad}<div ${attr}>`, ...n.children.flatMap((c, i) => render(c, [...at, i], depth + 1)), `${pad}</div>`];
  };
  const body = render(node, [], 2);
  const jsx = body.length === 1 ? [`${INDENT}return ${body[0]!.trim()};`] : [`${INDENT}return (`, ...body, `${INDENT});`];

  const code = [...(imports.length ? [...imports, ""] : []), `export default function ${componentName}() {`, ...jsx, "}", ""].join("\n");
  const out: BlankDraftSource = { styling, code };
  if (cssFile) {
    out.cssFile = cssFile;
    out.css = `${rules.join("\n\n")}\n`;
  }
  return out;
}

export interface BlankDraftWrite {
  /** The draft's folder, absolute. */
  dir: string;
  /** The files written, root-relative with `/`. */
  files: string[];
  layout: DraftLayout;
  /** Spaces that had no token to snap to (left out of the code); empty when the project has a spacing scale. */
  offToken: DraftOffToken[];
  source: BlankDraftSource;
  intent: IntentRecord;
}

/**
 * An empty blank draft: `inspa/drafts/<name>/` with `A.tsx` rendering an empty layout, an empty
 * `arrangement.json`, and `intent.md` (`status: sketch`, asked "blank canvas"). Refuses a bad name
 * and a draft that already exists.
 */
export async function createBlankDraft(root: string, name: string): Promise<BlankDraftWrite> {
  if (!isDraftName(name)) throw new Error(`"${name}" is not a draft name (lower-case letters, digits and hyphens)`);
  const dir = draftDir(root, name);
  if (existsSync(dir) && readdirSync(dir).length) throw new Error(`draft "${name}" already exists`);
  return writeBlankDraft(root, name, []);
}

/**
 * Store a blank draft's arrangement (`arrangement.json`) and rewrite its `A.tsx` (and stylesheet)
 * from it, through {@link inferDraftLayout} and {@link blankDraftSource}. Everything is worked out
 * before anything is written, and each file is written atomically: a component that can't be found
 * writes nothing. Writes `intent.md` when the draft has none.
 */
export async function writeBlankDraft(root: string, name: string, placements: readonly DraftPlacement[]): Promise<BlankDraftWrite> {
  if (!isDraftName(name)) throw new Error(`"${name}" is not a draft name (lower-case letters, digits and hyphens)`);
  const top = path.resolve(root);
  const list = placements.map(checkPlacement);
  const ids = new Set<string>();
  for (const p of list) {
    if (ids.has(p.id)) throw new Error(`two placements share the id "${p.id}"`);
    ids.add(p.id);
  }
  const styling = blankDraftStyling(top);
  const layout = inferDraftLayout(list, blankDraftTokens(top, styling, list));
  const source = blankDraftSource(top, layout, { name, styling });

  ensureDesignWorkspace(top);
  const dir = draftDir(top, name);
  await mkdir(dir, { recursive: true });
  const rel = (f: string) => path.relative(top, path.join(dir, f)).split(path.sep).join("/");
  const files: string[] = [];
  // The stylesheet first, so a dev server never sees a take importing a file that isn't there yet.
  if (source.cssFile && source.css !== undefined) {
    await writeFileAtomic(path.join(dir, source.cssFile), source.css);
    files.push(rel(source.cssFile));
  }
  await writeFileAtomic(path.join(dir, DRAFT_FIRST_TAKE), source.code);
  files.push(rel(DRAFT_FIRST_TAKE));
  await writeFileAtomic(path.join(dir, DRAFT_ARRANGEMENT_FILE), `${JSON.stringify({ placements: list }, null, 2)}\n`);
  files.push(rel(DRAFT_ARRANGEMENT_FILE));

  const intent =
    readIntent(top, name) ?? writeIntent(top, name, { draft: name, status: "sketch", references: [], asked: BLANK_DRAFT_ASKED, takes: [], offSystem: [] });
  return { dir, files, layout, offToken: layout.offToken, source, intent };
}

/** A blank draft's stored arrangement, or undefined when it has none (or it can't be read). */
export function readBlankArrangement(root: string, name: string): DraftPlacement[] | undefined {
  if (!isDraftName(name)) return undefined;
  try {
    const data = JSON.parse(readFileSync(path.join(draftDir(root, name), DRAFT_ARRANGEMENT_FILE), "utf8")) as { placements?: unknown };
    return Array.isArray(data.placements) ? data.placements.map(checkPlacement) : undefined;
  } catch {
    return undefined;
  }
}

/** `welcome` → `WelcomeDraft`, `stat-card-2` → `StatCard2Draft`. */
function draftComponentName(name: string): string {
  const pascal = name
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join("");
  return /^[A-Z]/.test(pascal) ? `${pascal}Draft` : `Draft${pascal}`;
}

function plainCssPrefix(name: string): string {
  return `inspa-draft-${isDraftName(name) ? name : "draft"}`;
}

function collect(node: DraftLayoutNode, out: DraftPlacement[]): void {
  if (node.kind === "item") out.push(node.placement);
  else for (const c of node.children) collect(c, out);
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function checkPlacement(raw: unknown): DraftPlacement {
  const p = raw as Partial<DraftPlacement> | null;
  const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
  if (
    !p ||
    typeof p !== "object" ||
    typeof p.id !== "string" ||
    typeof p.component !== "string" ||
    typeof p.importPath !== "string" ||
    !num(p.x) ||
    !num(p.y) ||
    !num(p.width) ||
    !num(p.height) ||
    p.width! < 0 ||
    p.height! < 0 ||
    (p.props !== undefined && (typeof p.props !== "object" || p.props === null || Array.isArray(p.props)))
  ) {
    throw new Error(`not a placement: ${JSON.stringify(raw)}`);
  }
  const out: DraftPlacement = { id: p.id, component: p.component, importPath: p.importPath, x: p.x!, y: p.y!, width: p.width!, height: p.height! };
  if (p.props) out.props = p.props;
  return out;
}

function declaredDeps(root: string): Set<string> {
  try {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as Record<string, unknown>;
    const out = new Set<string>();
    for (const field of ["dependencies", "devDependencies"]) {
      const deps = pkg[field];
      if (deps && typeof deps === "object") for (const d of Object.keys(deps)) out.add(d);
    }
    return out;
  } catch {
    return new Set();
  }
}

// ---- imports ----

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/** The source file a resolved path names: itself, with an extension, or its `index.*`. */
function sourceFile(target: string): string | undefined {
  if (isFile(target)) return target;
  for (const ext of EXTENSIONS) if (isFile(target + ext)) return target + ext;
  for (const ext of EXTENSIONS) if (isFile(path.join(target, `index${ext}`))) return path.join(target, `index${ext}`);
  return undefined;
}

/**
 * Where to import a placed component from, relative to the draft folder. `importPath` is resolved
 * as the app would (a relative path from the project root, a tsconfig alias, or a root-relative
 * path); a package import is kept as written. The module is the nearest components index that
 * exports the component, else the component's own file.
 */
function moduleSpecifier(root: string, fromDir: string, p: DraftPlacement): string {
  const spec = p.importPath;
  let target = resolveDraftImport(root, spec, root);
  if (!target && sourceFile(path.resolve(root, spec))) target = path.resolve(root, spec);
  if (!target) return spec; // a package: `checkDraftImports` says whether the app declares it
  const file = sourceFile(target);
  if (!file) throw new Error(`can't find ${p.component}'s module "${spec}"`);
  const mod = publicModule(root, file, p.component);
  const base = path.basename(mod).replace(/\.[jt]sx?$/, "");
  const noExt = base === "index" ? path.dirname(mod) : path.join(path.dirname(mod), base);
  let rel = path.relative(fromDir, noExt).split(path.sep).join("/");
  if (!rel.startsWith(".")) rel = `./${rel}`;
  return rel;
}

/** The nearest `index.*` from the file's folder up to (not including) the root that exports `name`, else the file. */
function publicModule(root: string, file: string, name: string): string {
  if (/^index\.[jt]sx?$/.test(path.basename(file))) return file;
  for (let dir = path.dirname(file); dir !== root && !path.relative(root, dir).startsWith(".."); dir = path.dirname(dir)) {
    for (const ext of EXTENSIONS) {
      const index = path.join(dir, `index${ext}`);
      if (isFile(index) && exportsName(index, name, file)) return index;
    }
    if (path.dirname(dir) === dir) break;
  }
  return file;
}

/** True when `index` exports `name`: by name (`export { Button } from …`, a local export) or `export *` from `file`. */
function exportsName(index: string, name: string, file: string): boolean {
  let text: string;
  try {
    text = readFileSync(index, "utf8");
  } catch {
    return false;
  }
  const sf = ts.createSourceFile(index, text, ts.ScriptTarget.Latest, false, index.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  for (const st of sf.statements) {
    if (ts.isExportDeclaration(st)) {
      if (st.isTypeOnly) continue;
      if (st.exportClause && ts.isNamedExports(st.exportClause)) {
        if (st.exportClause.elements.some((e) => !e.isTypeOnly && e.name.text === name)) return true;
      } else if (!st.exportClause && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)) {
        const target = st.moduleSpecifier.text.startsWith(".") ? sourceFile(path.resolve(path.dirname(index), st.moduleSpecifier.text)) : undefined;
        if (target && path.resolve(target) === path.resolve(file)) return true;
      }
    } else if (ts.canHaveModifiers(st) && ts.getModifiers(st)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
      if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name?.text === name) return true;
      if (ts.isVariableStatement(st) && st.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === name)) return true;
    }
  }
  return false;
}

// ---- JSX and styles ----

/** `<Button label="Save" />`, `<Heading>Welcome</Heading>`. */
function element(tag: string, props: Record<string, unknown> | undefined): string {
  const attrs: string[] = [];
  let children: string | undefined;
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined) continue;
    if (key === "children" && (typeof value === "string" || typeof value === "number")) {
      children = jsxText(String(value));
      continue;
    }
    if (!ATTRIBUTE_NAME.test(key)) throw new Error(`"${key}" is not a prop name a draft can write`);
    attrs.push(attribute(key, value));
  }
  const open = `<${tag}${attrs.map((a) => ` ${a}`).join("")}`;
  return children === undefined ? `${open} />` : `${open}>${children}</${tag}>`;
}

function attribute(key: string, value: unknown): string {
  if (value === true) return key;
  if (typeof value === "string") return /["\\&{}<>\n\r]/.test(value) ? `${key}={${JSON.stringify(value)}}` : `${key}="${value}"`;
  if (typeof value === "number" && !Number.isFinite(value)) throw new Error(`prop "${key}" is not a finite number`);
  if (typeof value === "function" || typeof value === "symbol" || typeof value === "bigint") throw new Error(`prop "${key}" can't be written as JSX`);
  return `${key}={${JSON.stringify(value)}}`;
}

function jsxText(text: string): string {
  return /^[^{}<>&\n\r]*$/.test(text) && text === text.trim() && text !== "" ? text : `{${JSON.stringify(text)}}`;
}

/** `--spacing-4` → `gap-4`, `--spacing-0_5` → `gap-0.5`; any other token → `gap-[var(--space-4)]`. */
function twSpace(prefix: string, token: string): string {
  const m = /^--spacing-([\w.]+)$/.exec(token);
  return m ? `${prefix}-${m[1]!.replace(/_/g, ".")}` : `${prefix}-[var(${token})]`;
}

const ALIGN_TW = { start: "items-start", center: "items-center", end: "items-end" } as const;
const ALIGN_CSS = { start: "flex-start", center: "center", end: "flex-end" } as const;

function tailwindClasses(n: Exclude<DraftLayoutNode, { kind: "item" }>): string {
  const out = n.kind === "grid" ? ["grid", `grid-cols-${n.columns}`] : ["flex", n.direction === "row" ? "flex-row" : "flex-col"];
  if (n.gap) out.push(twSpace("gap", n.gap));
  if (n.padding) out.push(twSpace("p", n.padding));
  if (n.kind === "flex") out.push(ALIGN_TW[n.align], "justify-start");
  return out.join(" ");
}

function cssDeclarations(n: Exclude<DraftLayoutNode, { kind: "item" }>): string[] {
  const out =
    n.kind === "grid" ? ["display: grid", `grid-template-columns: repeat(${n.columns}, minmax(0, 1fr))`] : ["display: flex", `flex-direction: ${n.direction}`];
  if (n.gap) out.push(`gap: var(${n.gap})`);
  if (n.padding) out.push(`padding: var(${n.padding})`);
  if (n.kind === "flex") out.push(`align-items: ${ALIGN_CSS[n.align]}`, "justify-content: flex-start");
  return out;
}
