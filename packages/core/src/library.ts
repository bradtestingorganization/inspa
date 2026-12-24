/**
 * The project's own library, as the Library screens show it: its parts (one per component file), the kinds each comes
 * in, and one real example of each taken from the project's own pages, so a preview is the part as it is really used.
 *
 * What the designer decides about the library is kept in `inspa/library.json`, in the repo: a note per part ("when to
 * use it"), which library new screens are built with, and repeats marked as not a component. The first two are read by
 * every agent run with the house rules (rules.ts).
 */
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import { writeFileAtomicSync } from "@inspa/agents";
import { type CallSite, type CatalogComponent, type ComponentProp, componentScan } from "./components.js";
import { type CatalogueUse, usedOnRoutes } from "./component-catalogue.js";
import { type InspaConfig, loadConfig, resolveInsideRoot, walkProjectFiles } from "./context.js";
import { draftImportResolver } from "./draft-imports.js";
import { FileCache } from "./file-cache.js";
import { discoverRoutes } from "./routes.js";
import { scriptKind } from "./edit/move.js";
import { findJsxElement } from "./edit/text.js";

export const LIBRARY_FILE = "inspa/library.json";
const MAX_NOTE = 2000;

export interface LibrarySettings {
  /** The library new screens use ({@link DESIGN_LIBRARIES} id); unset: the project's own parts. */
  newScreens?: string;
  /** When to use a part, by its id (`file#Name`). */
  notes: Record<string, string>;
  /** Repeats the designer said are not a component, by their shape. */
  notComponents: string[];
}

export function readLibrarySettings(root: string): LibrarySettings {
  let raw: Record<string, unknown> = {};
  try {
    const v: unknown = JSON.parse(readFileSync(path.join(root, LIBRARY_FILE), "utf8"));
    if (v && typeof v === "object" && !Array.isArray(v)) raw = v as Record<string, unknown>;
  } catch {
    /* none yet, or unreadable: the defaults */
  }
  const notes: Record<string, string> = {};
  if (raw.notes && typeof raw.notes === "object") {
    for (const [id, text] of Object.entries(raw.notes)) if (typeof text === "string" && text.trim()) notes[id] = text.slice(0, MAX_NOTE);
  }
  return {
    ...(typeof raw.newScreens === "string" && libraryById(raw.newScreens) ? { newScreens: raw.newScreens } : {}),
    notes,
    notComponents: Array.isArray(raw.notComponents) ? raw.notComponents.filter((x): x is string => typeof x === "string") : [],
  };
}

export function writeLibrarySettings(root: string, next: LibrarySettings): void {
  const file = path.join(root, LIBRARY_FILE);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomicSync(file, `${JSON.stringify(next, null, 2)}\n`, "utf8");
}

/** The settings with one part's note set, or taken off when it is empty. */
export function withNote(s: LibrarySettings, id: string, text: string): LibrarySettings {
  const notes = { ...s.notes };
  if (text.trim()) notes[id] = text.trim().slice(0, MAX_NOTE);
  else delete notes[id];
  return { ...s, notes };
}

/** What every agent run is told about the library; empty when the designer has said nothing. */
export function libraryRules(root: string): string {
  const s = readLibrarySettings(root);
  const lib = libraryById(s.newScreens);
  const lines: string[] = [];
  if (lib) {
    lines.push(
      lib.packages.length
        ? `New screens and prototypes are built with ${lib.name} (${lib.packages[0]}). Leave existing screens on the parts they already use.`
        : `New screens and prototypes are built with the ${lib.name} parts copied into this project. Leave existing screens on the parts they already use.`,
    );
  }
  for (const [id, text] of Object.entries(s.notes)) {
    const [file, name] = id.split("#");
    lines.push(`When to use <${name}> (${file}): ${text.replace(/\s*\n\s*/g, " ")}`);
  }
  return lines.join("\n");
}

// ---- Libraries that can be added ----

export interface DesignLibrary {
  id: string;
  name: string;
  /** The packages its documentation says to install; empty when its parts are copied into the project instead. */
  packages: string[];
  /** The package that says it is already in use. */
  marker: string;
  docs: string;
  /** What else its documentation asks for before its parts look right. `wrap`: it goes round a screen, not the app. */
  setup?: string;
  needs?: { react?: number; tailwind?: number };
}

/** Install steps checked against each library's own documentation, December 2026. */
export const DESIGN_LIBRARIES: readonly DesignLibrary[] = [
  {
    id: "shadcn",
    name: "shadcn/ui",
    packages: [],
    marker: "",
    docs: "https://ui.shadcn.com/docs/installation/manual",
    needs: { tailwind: 4 },
  },
  {
    id: "mui",
    name: "Material UI",
    packages: ["@mui/material", "@emotion/react", "@emotion/styled"],
    marker: "@mui/material",
    docs: "https://mui.com/material-ui/getting-started/installation/",
    needs: { react: 17 },
  },
  {
    id: "radix",
    name: "Radix Themes",
    packages: ["@radix-ui/themes"],
    marker: "@radix-ui/themes",
    docs: "https://www.radix-ui.com/themes/docs/overview/getting-started",
    setup: `Each new screen imports "@radix-ui/themes/styles.css" and wraps its content in <Theme> from "@radix-ui/themes".`,
  },
  {
    id: "mantine",
    name: "Mantine",
    packages: ["@mantine/core", "@mantine/hooks"],
    marker: "@mantine/core",
    docs: "https://mantine.dev/getting-started/",
    needs: { react: 19 },
    setup: `Each new screen imports "@mantine/core/styles.css" and wraps its content in <MantineProvider> from "@mantine/core".`,
  },
  {
    id: "chakra",
    name: "Chakra UI",
    packages: ["@chakra-ui/react", "@emotion/react"],
    marker: "@chakra-ui/react",
    docs: "https://chakra-ui.com/docs/get-started/installation",
    setup: `Each new screen wraps its content in <ChakraProvider value={system}> from "@chakra-ui/react", with system = createSystem(defaultConfig, { preflight: false }) so existing screens keep their styles.`,
  },
  {
    id: "heroui",
    name: "HeroUI",
    packages: ["@heroui/styles", "@heroui/react"],
    marker: "@heroui/react",
    docs: "https://heroui.com/docs/react/getting-started/quick-start",
    needs: { react: 19, tailwind: 4 },
    setup: `Each new screen imports a stylesheet of its own that has @import "tailwindcss"; then @import "@heroui/styles";.`,
  },
  { id: "antd", name: "Ant Design", packages: ["antd"], marker: "antd", docs: "https://ant.design/docs/react/getting-started" },
  {
    id: "react-aria",
    name: "React Aria",
    packages: ["react-aria-components"],
    marker: "react-aria-components",
    docs: "https://react-aria.adobe.com/getting-started",
    setup: "It has no look of its own: style its parts with this project's colors, text styles and corners.",
  },
];

export const libraryById = (id: string | undefined): DesignLibrary | undefined => DESIGN_LIBRARIES.find((l) => l.id === id);

export interface LibraryStatus {
  id: string;
  name: string;
  packages: string[];
  docs: string;
  setup?: string;
  /** Already in the project. */
  inUse: boolean;
  /** Why it can't be added here, in plain words. */
  blocked?: string;
}

/** The first number of a declared range (`^19.1.0` → 19). */
const major = (range: string | undefined): number | undefined => {
  const m = /(\d+)/.exec(range ?? "");
  return m ? Number(m[1]) : undefined;
};

/** Each well-known library against this project: in use already, addable, or why not. */
export function libraryStatuses(root: string): LibraryStatus[] {
  let deps: Record<string, string> = {};
  let pkg = false;
  try {
    const p = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as Record<string, Record<string, string> | undefined>;
    pkg = true;
    deps = { ...p.peerDependencies, ...p.devDependencies, ...p.dependencies };
  } catch {
    /* no package.json: nothing can be installed */
  }
  return DESIGN_LIBRARIES.map((l) => {
    const inUse = l.id === "shadcn" ? existsSync(path.join(root, "components.json")) : !!deps[l.marker];
    const react = major(deps.react);
    const tailwind = major(deps.tailwindcss);
    const blocked = inUse
      ? undefined
      : !pkg || !deps.react
        ? `${l.name} needs a React project.`
        : l.needs?.tailwind && !tailwind
          ? `${l.name} needs Tailwind, which this project doesn't use.`
          : l.needs?.tailwind && tailwind! < l.needs.tailwind
            ? `${l.name} needs Tailwind ${l.needs.tailwind}. This project has ${tailwind}.`
            : l.needs?.react && react !== undefined && react < l.needs.react
              ? `${l.name} needs React ${l.needs.react}. This project has ${react}.`
              : undefined;
    return {
      id: l.id,
      name: l.name,
      packages: l.packages,
      docs: l.docs,
      ...(l.setup ? { setup: l.setup } : {}),
      inUse,
      ...(blocked ? { blocked } : {}),
    };
  });
}

// ---- Parts ----

export interface PartKind {
  prop: string;
  values: string[];
  default?: string;
}

/** One import an example needs: `local` is `imported` ("default", "*" or a name) of `file` (in the project) or of the package `spec`. */
export interface ExampleImport {
  local: string;
  imported: string;
  spec: string;
  file?: string;
}

/** A real use of the part that stands on its own, as `h(…)` calls. */
export interface PartExample {
  code: string;
  imports: ExampleImport[];
  /** Where it is used: `file:line:column`. */
  src: string;
  /** What it says, when all that is inside it is words. */
  words?: string;
}

export interface LibraryPart {
  /** `file#Name`. */
  id: string;
  name: string;
  file: string;
  line: number;
  uses: number;
  /** Where it is used, `file:line:column` each. */
  places: string[];
  /** The pages that show it, most used on first. */
  pages: CatalogueUse[];
  props: ComponentProp[];
  description?: string;
  /** The other components its file exports (`CardHeader`, `CardTitle`). */
  with: string[];
  /** The props that pick a look, with their values. */
  kinds: PartKind[];
  exportName: string;
  /** Takes text or parts inside it. */
  takesChildren: boolean;
  example: PartExample | null;
  /** With no example of its own on a page: the props it needs, or null when they can't be made up. */
  props0: Record<string, string | number | boolean> | null;
  note?: string;
}

const textOf = (n: ts.PropertyName | undefined): string | undefined =>
  n && (ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isNumericLiteral(n)) ? n.text : undefined;

/** The variants of every `cva(…, { variants, defaultVariants })` in a file: the kinds of a part whose types don't list them. */
export function cvaKinds(code: string, file: string): (PartKind & { of: string })[] {
  if (!code.includes("cva(")) return [];
  const out: (PartKind & { of: string })[] = [];
  const objectAt = (o: ts.ObjectLiteralExpression, key: string): ts.ObjectLiteralExpression | undefined => {
    const p = o.properties.find((x): x is ts.PropertyAssignment => ts.isPropertyAssignment(x) && textOf(x.name) === key);
    return p && ts.isObjectLiteralExpression(p.initializer) ? p.initializer : undefined;
  };
  const visit = (n: ts.Node): void => {
    const options = ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "cva" ? n.arguments[1] : undefined;
    if (options && ts.isObjectLiteralExpression(options) && ts.isVariableDeclaration(n.parent) && ts.isIdentifier(n.parent.name)) {
      const of = n.parent.name.text;
      const defaults = objectAt(options, "defaultVariants");
      for (const p of objectAt(options, "variants")?.properties ?? []) {
        if (!ts.isPropertyAssignment(p) || !ts.isObjectLiteralExpression(p.initializer)) continue;
        const prop = textOf(p.name);
        const values = p.initializer.properties.map((v) => textOf(v.name)).filter((v): v is string => !!v);
        const d = defaults?.properties.find((x): x is ts.PropertyAssignment => ts.isPropertyAssignment(x) && textOf(x.name) === prop);
        if (prop && values.length > 1 && !out.some((k) => k.of === of && k.prop === prop))
          out.push({ of, prop, values, ...(d && ts.isStringLiteral(d.initializer) ? { default: d.initializer.text } : {}) });
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file)));
  return out;
}

const GLOBALS = new Set([
  "undefined",
  "Math",
  "Date",
  "JSON",
  "Number",
  "String",
  "Boolean",
  "Array",
  "Object",
  "Intl",
  "NaN",
  "Infinity",
  "console",
  "window",
  "document",
]);
/** Elements and attributes together. */
const MAX_EXAMPLE_SIZE = 120;

/** An identifier that stands for a value, not a property, an attribute's name or a type. */
function isReference(n: ts.Identifier): boolean {
  const p = n.parent;
  if (ts.isPropertyAccessExpression(p)) return p.expression === n;
  if (ts.isJsxAttribute(p) || ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p)) return ts.isPropertyAssignment(p) && p.initializer === n;
  if (ts.isBindingElement(p) && p.propertyName === n) return false;
  if ((ts.isJsxOpeningElement(p) || ts.isJsxSelfClosingElement(p) || ts.isJsxClosingElement(p)) && p.tagName === n) return /^[A-Z_$]/.test(n.text);
  for (let q: ts.Node = p; q && !ts.isJsxElement(q) && !ts.isStatement(q); q = q.parent) if (ts.isTypeNode(q)) return false;
  return true;
}

/** The names a file's imports bind, by local name. */
export function importsOf(sf: ts.SourceFile): Map<string, { spec: string; imported: string; typeOnly: boolean }> {
  const out = new Map<string, { spec: string; imported: string; typeOnly: boolean }>();
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !st.importClause || !ts.isStringLiteral(st.moduleSpecifier)) continue;
    const spec = st.moduleSpecifier.text;
    const c = st.importClause;
    if (c.name) out.set(c.name.text, { spec, imported: "default", typeOnly: c.isTypeOnly });
    const b = c.namedBindings;
    if (b && ts.isNamespaceImport(b)) out.set(b.name.text, { spec, imported: "*", typeOnly: c.isTypeOnly });
    if (b && ts.isNamedImports(b))
      for (const e of b.elements) out.set(e.name.text, { spec, imported: (e.propertyName ?? e.name).text, typeOnly: c.isTypeOnly || e.isTypeOnly });
  }
  return out;
}

/** A source file for what an import points at (`./Button.js` is `Button.tsx`), root-relative. */
function importedFile(root: string, resolve: ReturnType<typeof draftImportResolver>, spec: string, fromFile: string): string | undefined {
  const target = resolve(spec, path.dirname(path.join(root, fromFile)));
  if (!target) return undefined;
  const base = target.replace(/\.[cm]?jsx?$/, "");
  for (const p of [
    target,
    ...[".tsx", ".ts", ".jsx", ".js"].map((e) => base + e),
    ...["index.tsx", "index.ts", "index.jsx", "index.js"].map((f) => path.join(target, f)),
  ]) {
    try {
      if (statSync(p).isFile()) return path.relative(root, p).split(path.sep).join("/");
    } catch {
      /* try the next */
    }
  }
  return undefined;
}

/** The names `node` uses that it doesn't declare itself (globals left out), or null when it can't stand on its own (`this`, `await`). */
export function outsideNames(node: ts.Node, sf: ts.SourceFile, skip: (a: ts.JsxAttribute) => boolean = () => false): Set<string> | null {
  const bound = new Set<string>();
  const refs = new Set<string>();
  let alone = true;
  const visit = (n: ts.Node): void => {
    if (ts.isJsxAttribute(n) && skip(n)) return;
    if (n.kind === ts.SyntaxKind.ThisKeyword || ts.isAwaitExpression(n)) alone = false;
    if ((ts.isParameter(n) || ts.isVariableDeclaration(n) || ts.isBindingElement(n)) && ts.isIdentifier(n.name)) bound.add(n.name.text);
    if (ts.isIdentifier(n) && isReference(n)) refs.add(n.text);
    ts.forEachChild(n, visit);
  };
  visit(node);
  if (!alone) return null;
  return new Set([...refs].filter((r) => !bound.has(r) && !GLOBALS.has(r)));
}

/** Handlers do nothing in a preview, and `key` and `ref` belong to the page. */
const dropped = (a: ts.JsxAttribute, sf: ts.SourceFile) => /^(on[A-Z].*|key|ref)$/.test(a.name.getText(sf));

/** The JSX of an example as `h(…)` calls. */
function compile(jsx: string): string {
  const out = ts.transpileModule(`(${jsx})`, {
    fileName: "example.tsx",
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.React, jsxFactory: "h", jsxFragmentFactory: "Fragment" },
  });
  return out.outputText.trim().replace(/;$/, "");
}

/** The piece at `file:line:column` as an example, or null when it can't stand on its own. */
export function exampleAt(root: string, src: string): PartExample | null {
  const m = /^(.+):(\d+):(\d+)$/.exec(src);
  if (!m) return null;
  let code: string;
  try {
    code = readFileSync(resolveInsideRoot(root, m[1]!), "utf8");
  } catch {
    return null;
  }
  const sf = ts.createSourceFile(m[1]!, code, ts.ScriptTarget.Latest, true, scriptKind(m[1]!));
  const e = standalone(m[1]!, sf, { line: Number(m[2]), column: Number(m[3]), src }, root, draftImportResolver(root));
  return e && { code: compile(e.code), imports: e.imports, src };
}

/**
 * The element at a use, as JSX, when it needs nothing from the page round it: every name in it is imported, declared inside it
 * or a browser global.
 */
function standalone(
  file: string,
  sf: ts.SourceFile,
  site: Pick<CallSite, "line" | "column" | "src">,
  root: string,
  resolve: ReturnType<typeof draftImportResolver>,
): (PartExample & { size: number; text: boolean }) | null {
  const el = findJsxElement(sf, site.line, site.column);
  const names = el && outsideNames(el, sf, (a) => dropped(a, sf));
  if (!el || !names) return null;
  const drop: ts.JsxAttribute[] = [];
  let size = 0;
  let text = false;
  const visit = (n: ts.Node): void => {
    if (ts.isJsxAttribute(n)) {
      if (dropped(n, sf)) return void drop.push(n);
      size++;
    }
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) size++;
    if (ts.isJsxText(n) && n.text.trim()) text = true;
    ts.forEachChild(n, visit);
  };
  visit(el);
  if (size > MAX_EXAMPLE_SIZE) return null;
  const known = importsOf(sf);
  const imports: ExampleImport[] = [];
  for (const name of names) {
    const i = known.get(name);
    if (!i || i.typeOnly) return null;
    const at = importedFile(root, resolve, i.spec, file);
    imports.push({ local: name, imported: i.imported, spec: i.spec, ...(at ? { file: at } : {}) });
  }
  const start = el.getStart(sf);
  let code = sf.text.slice(start, el.end);
  for (const a of [...drop].reverse()) code = code.slice(0, a.getStart(sf) - start) + code.slice(a.end - start);
  const inside = ts.isJsxElement(el) ? el.children : [];
  const words =
    inside.length && inside.every((c) => ts.isJsxText(c))
      ? inside
          .map((c) => c.getText(sf))
          .join("")
          .replace(/\s+/g, " ")
          .trim()
      : "";
  return { code, imports, src: site.src, size, text, ...(words ? { words } : {}) };
}

const pascal = (s: string) => s.replace(/(^|[-_.])(\w)/g, (_, __, c: string) => c.toUpperCase());

/** Props a part can't do without that a literal can fill; null when one needs real data. */
function neededProps(props: readonly ComponentProp[]): Record<string, string | number | boolean> | null {
  const out: Record<string, string | number | boolean> = {};
  for (const p of props) {
    if (p.optional || p.default !== undefined || p.inherited || p.name === "children" || /^on[A-Z]/.test(p.name)) continue;
    if (p.values?.length) out[p.name] = p.values[0]!;
    else if (/^\s*number\s*$/.test(p.type)) out[p.name] = 1;
    else if (/^\s*boolean\s*$/.test(p.type)) out[p.name] = false;
    else if (/string|ReactNode/.test(p.type)) out[p.name] = p.name;
    else return null;
  }
  return out;
}

/** Every part of the project's library, most used first. */
export function libraryParts(root: string, config: InspaConfig = loadConfig(root)): LibraryPart[] {
  const { components, callSites } = componentScan(root, config);
  const notes = readLibrarySettings(root).notes;
  const byFile = new Map<string, Omit<CatalogComponent, "uses">[]>();
  // The components folders are the library; a project without one gets every component that is used more than once.
  const anyShared = components.some((c) => c.shared);
  for (const c of components) {
    if (anyShared ? c.shared : (callSites.get(c.name)?.length ?? 0) > 1) byFile.set(c.file, [...(byFile.get(c.file) ?? []), c]);
  }
  const files = new Map<string, ts.SourceFile>();
  const source = (file: string): ts.SourceFile => {
    let sf = files.get(file);
    if (!sf) {
      let code = "";
      try {
        code = readFileSync(path.join(root, file), "utf8");
      } catch {
        /* gone since the scan: it has no example */
      }
      files.set(file, (sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file))));
    }
    return sf;
  };
  const resolve = draftImportResolver(root);
  const used = usedOnRoutes(components, callSites, discoverRoutes(root));
  const parts: LibraryPart[] = [];
  for (const [file, all] of byFile) {
    const text = source(file).text;
    const exported = all.filter((c) =>
      new RegExp(
        `export\\s+(?:default\\s+)?(?:async\\s+)?(?:function|const|class)\\s+${c.name}\\b|export\\s*(?:default\\s+${c.name}\\b|\\{[^}]*\\b${c.name}\\b)`,
      ).test(text),
    );
    if (!exported.length) continue;
    const base = pascal(path.posix.basename(file).replace(/\.[^.]+$/, ""));
    const main = exported.find((c) => c.name === base) ?? exported.find((c) => c.name.toLowerCase() === base.toLowerCase()) ?? exported[0]!;
    // A use inside the part's own file is how it is built, not where it is used.
    const sites = (callSites.get(main.name) ?? []).filter((s) => s.file !== file);
    const kinds: PartKind[] = [];
    for (const p of main.props) {
      if (p.values && p.values.length > 1 && !p.slot)
        kinds.push({ prop: p.name, values: p.values, ...(p.default !== undefined ? { default: p.default } : {}) });
    }
    // `buttonVariants` is Button's, not another part's of the same file.
    for (const { of, ...k } of cvaKinds(text, file)) {
      if (of.toLowerCase().startsWith(main.name.toLowerCase()) && !kinds.some((x) => x.prop === k.prop)) kinds.push(k);
    }
    // What reads best at a glance: one that says something, of the usual kind, and small.
    const rank = (e: { text: boolean; size: number }, kind: boolean) => (e.text ? 0 : 1000) + (kind ? 500 : 0) + e.size;
    let example: ReturnType<typeof standalone> = null;
    let best = Infinity;
    for (const s of sites.slice(0, 40)) {
      const e = standalone(s.file, source(s.file), s, root, resolve);
      const at = e
        ? rank(
            e,
            s.props.some((p) => kinds.some((k) => k.prop === p.name && k.default !== p.value)),
          )
        : Infinity;
      if (at < best) [example, best] = [e, at];
    }
    // A type that allows children says little (every HTML element's does): a part nobody puts anything in takes nothing.
    const takesChildren =
      main.props.some((p) => p.name === "children") ||
      (main.extends.some((t) => /HTMLAttributes|PropsWithChildren|ComponentProps/.test(t)) && (!sites.length || sites.some((s) => /[^/]>$/.test(s.text))));
    const id = `${file}#${main.name}`;
    parts.push({
      id,
      name: main.name,
      file,
      line: main.line,
      uses: sites.length,
      places: sites.map((s) => s.src),
      pages: used.get(main.name) ?? [],
      props: main.props,
      ...(main.description ? { description: main.description } : {}),
      with: exported.filter((c) => c !== main).map((c) => c.name),
      kinds,
      exportName: new RegExp(`export\\s+default\\s+(?:(?:async\\s+)?function\\s+|class\\s+)?${main.name}\\b`).test(text) ? "default" : main.name,
      takesChildren,
      example: example ? { code: compile(example.code), imports: example.imports, src: example.src, ...(example.words ? { words: example.words } : {}) } : null,
      props0: neededProps(main.props),
      ...(notes[id] ? { note: notes[id] } : {}),
    });
  }
  return parts.sort((a, b) => b.uses - a.uses || a.name.localeCompare(b.name));
}

// ---- Where a color, a text style or a corner is used ----

const STYLE_FILE = /\.(tsx|jsx|ts|js|css|scss|html|vue|svelte)$/;
/** A Tailwind class that names one: `bg-primary`, `hover:text-muted-foreground/80`, `rounded-md`. */
const STYLE_CLASS =
  /(?<![\w-])(rounded(?:-[trblse]{1,2})?|bg|text|border(?:-[xytrblse])?|ring(?:-offset)?|fill|stroke|from|via|to|outline|divide|accent|caret|decoration|shadow|placeholder|font)-([a-z0-9][\w-]*)(?![\w-]*[:([])/g;
const styleCaches = new Map<string, FileCache<Map<string, number>>>();

/** A token's name as classes and `var()` share it: `--color-primary` and `--primary` are both `primary`. */
const styleKey = (name: string) => name.replace(/^--/, "").replace(/^(color|text|font)-(?=.)/, "");

function stylesIn(abs: string): Map<string, number> {
  const out = new Map<string, number>();
  let code: string;
  try {
    code = readFileSync(abs, "utf8");
  } catch {
    return out;
  }
  const add = (k: string) => void out.set(k, (out.get(k) ?? 0) + 1);
  for (const line of code.split("\n")) {
    // A token made from another is one place it is defined, not a use of it.
    if (/^\s*--[\w-]+\s*:/.test(line)) continue;
    for (const m of line.matchAll(/var\(\s*(--[\w-]+)/g)) add(styleKey(m[1]!));
    for (const m of line.matchAll(STYLE_CLASS)) add(m[1]!.startsWith("rounded") ? `radius-${m[2]}` : m[2]!);
  }
  return out;
}

/** How often each token is used and in which files, in classes and in `var()`; a token nothing uses is left out. */
export function styleUses(root: string, names: readonly string[]): Record<string, { n: number; files: Array<{ file: string; n: number }> }> {
  const top = path.resolve(root);
  const cache = styleCaches.get(top) ?? new FileCache<Map<string, number>>();
  styleCaches.set(top, cache);
  const by = new Map<string, Array<{ file: string; n: number }>>();
  const seen = new Set<string>();
  for (const abs of walkProjectFiles(top)) {
    if (!STYLE_FILE.test(abs)) continue;
    seen.add(abs);
    const file = path.relative(top, abs).split(path.sep).join("/");
    for (const [k, n] of cache.get(abs, () => stylesIn(abs)) ?? []) by.set(k, [...(by.get(k) ?? []), { file, n }]);
  }
  cache.prune(seen);
  const out: Record<string, { n: number; files: Array<{ file: string; n: number }> }> = {};
  for (const name of names) {
    const files = by.get(styleKey(name));
    if (files) out[name] = { n: files.reduce((a, f) => a + f.n, 0), files: [...files].sort((a, b) => b.n - a.n) };
  }
  return out;
}
