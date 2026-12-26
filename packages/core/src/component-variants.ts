/**
 * The variants of the component used at one place in the code, for the Design panel: the props that pick a look from a
 * list (`variant`, `size`) or switch one on (`loading`), with what is written there now.
 *
 * The component is found through the file's imports, never by its name alone, so two `Button`s aren't mixed up. Its
 * choices are read from wherever the code says them: the props' own types, `cva`, `tv` and `recipe` styles, the
 * props of another component it passes on, `propTypes`, and an object of looks it picks from (`LOOKS[variant]`).
 * For a known library's parts, they are the ones the Library shows. Syntax only, like the rest of the catalog.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import { constKeys, type ExtractedComponent, extractComponents } from "./components.js";
import { draftImportResolver } from "./draft-imports.js";
import { scriptKind } from "./edit/move.js";
import { type JsxPropInfo, PropEditError, readJsxProps } from "./edit/props.js";
import { findJsxElement } from "./edit/text.js";
import { type CvaKind, cvaKinds, DESIGN_LIBRARIES, importedFile, importsOf } from "./library.js";
import { PACKAGE_EXAMPLES } from "./library-examples.js";
import { makeSelectionToken, readResolved, resolveSource } from "./source-resolve.js";

export interface VariantProp {
  name: string;
  /** `choice`: one of `values`. `switch`: on or off. */
  kind: "choice" | "switch";
  values: string[];
  /** Which of `values` are written as numbers. */
  numbers?: string[];
  /** What it is when nothing is written, where the code says. */
  default?: string;
  description?: string;
  /** What is written there now; absent when it isn't set. */
  current?: JsxPropInfo;
}

/** One component at the place, with at least one variant. */
export interface VariantGroup {
  /** As written: `Button`, `Tabs.Root`. */
  component: string;
  /** Where it is used, `file:line:column`: what a change is written at. */
  src: string;
  /** `src` as a selection token, when it isn't the place asked about: the page only proves that one. */
  token?: string;
  /** Props are also spread in (`{...rest}`), so leaving one out doesn't always mean its default. */
  spreads: boolean;
  /** The component itself, `file#Name`, when its choices are in the project's own file: a new one can be added there. */
  definition?: string;
  props: VariantProp[];
}

type Found = Omit<VariantProp, "current">;

const MAX_DEPTH = 6;
/** Switches that change what a part does or is made of, not how it looks. */
const NOT_A_LOOK = /^(asChild|open|isOpen|(default|initial|on)[A-Z].*|suppress.*|children|className|key|ref)$/;
const PASCAL = /^[A-Z][\w$]*$/;

/** A component's declaration: in a file of the project (root-relative), or a part of a package. */
type Home = { file: string; name: string } | { pkg: string; name: string };

class Reader {
  private readonly texts = new Map<string, ts.SourceFile | null>();
  private readonly resolve: ReturnType<typeof draftImportResolver>;

  constructor(private readonly root: string) {
    this.resolve = draftImportResolver(root);
  }

  source(file: string): ts.SourceFile | null {
    let sf = this.texts.get(file);
    if (sf === undefined) {
      try {
        sf = ts.createSourceFile(file, readFileSync(path.join(this.root, file), "utf8"), ts.ScriptTarget.Latest, true, scriptKind(file));
      } catch {
        sf = null;
      }
      this.texts.set(file, sf);
    }
    return sf;
  }

  /** Where the name `local` of `file` is declared: here, or through its imports. */
  home(file: string, local: string, depth = 0): Home | null {
    const sf = this.source(file);
    if (!sf || depth > MAX_DEPTH) return null;
    const i = importsOf(sf).get(local);
    if (!i) return declares(sf, local) ? { file, name: local } : null;
    return i.imported === "*" ? null : this.imported(file, i.spec, i.imported, depth + 1);
  }

  /** Where `name`, imported from `spec` by `file`, is declared, through files that only pass it on. */
  imported(file: string, spec: string, name: string, depth = 0): Home | null {
    const at = importedFile(this.root, this.resolve, spec, file);
    return at ? this.exported(at, name, depth) : spec.startsWith(".") ? null : { pkg: spec, name };
  }

  private exported(file: string, name: string, depth: number): Home | null {
    const sf = this.source(file);
    if (!sf || depth > MAX_DEPTH) return null;
    const stars: string[] = [];
    for (const s of sf.statements) {
      if (ts.isExportAssignment(s) && name === "default") {
        // `export default memo(Button)`
        let e: ts.Expression = s.expression;
        while (ts.isCallExpression(e) && e.arguments[0]) e = e.arguments[0];
        return ts.isIdentifier(e) ? this.home(file, e.text, depth + 1) : null;
      }
      if (name === "default" && ts.isFunctionDeclaration(s) && s.name && s.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword))
        return { file, name: s.name.text };
      if (!ts.isExportDeclaration(s)) continue;
      const from = s.moduleSpecifier && ts.isStringLiteral(s.moduleSpecifier) ? s.moduleSpecifier.text : undefined;
      if (!s.exportClause) {
        if (from) stars.push(from);
        continue;
      }
      if (!ts.isNamedExports(s.exportClause)) continue;
      const e = s.exportClause.elements.find((x) => x.name.text === name);
      if (!e) continue;
      const own = (e.propertyName ?? e.name).text;
      return from ? this.imported(file, from, own, depth + 1) : this.home(file, own, depth + 1);
    }
    if (declares(sf, name)) return { file, name };
    for (const from of stars) {
      const at = importedFile(this.root, this.resolve, from, file);
      const found = at && this.exported(at, name, depth + 1);
      if (found) return found;
    }
    return null;
  }

  /** The text of a relative import, for a type written there. */
  private reader(file: string) {
    return (spec: string): string | undefined => {
      const at = importedFile(this.root, this.resolve, spec, file);
      return at ? this.source(at)?.text : undefined;
    };
  }

  component(file: string, name: string): ExtractedComponent | undefined {
    const sf = this.source(file);
    return sf ? extractComponents(sf.text, file, this.reader(file), true).find((c) => c.name === name) : undefined;
  }

  /** The props a type of `file` names, as a component that takes them would show them. */
  typed(file: string, type: string): ExtractedComponent | undefined {
    const text = `${this.source(file)?.text ?? ""}\nexport function Inspa__(p: ${type}) { return <a />; }\n`;
    return extractComponents(text, file.replace(/\.[cm]?[jt]sx?$/, ".tsx"), this.reader(file)).find((c) => c.name === "Inspa__");
  }
}

/** Whether `name` is a top-level function, class, const, type or interface of the file. */
function declares(sf: ts.SourceFile, name: string): boolean {
  return sf.statements.some((s) =>
    ts.isVariableStatement(s)
      ? s.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === name)
      : (ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s) || ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s)) && s.name?.text === name,
  );
}

/** A list of values as a choice, or as a switch when they are only true and false; nothing when there is nothing to pick. */
function found(name: string, values: readonly string[], more: Partial<Found> = {}): Found[] {
  const real = values.filter((v) => v !== "null" && v !== "undefined");
  if (NOT_A_LOOK.test(name) || !real.length) return [];
  if (real.every((v) => v === "true" || v === "false")) return [{ ...more, name, kind: "switch", values: [] }];
  return real.length > 1 ? [{ ...more, name, kind: "choice", values: real }] : [];
}

const fromStyles = (k: CvaKind): Found[] =>
  found(k.prop, k.values, { ...(k.numbers ? { numbers: k.numbers } : {}), ...(k.default !== undefined ? { default: k.default } : {}) });

/** The variants of the styles kept in the variable `name` of `file`, or of the file it is imported from. */
function ofStyles(r: Reader, file: string, name: string): Found[] {
  const at = r.home(file, name);
  const sf = at && "file" in at ? r.source(at.file) : null;
  return sf
    ? cvaKinds(sf.text, sf.fileName, true)
        .filter((k) => at && k.of === at.name)
        .flatMap(fromStyles)
    : [];
}

function ofPackage(pkg: string, name: string): Found[] {
  // `@mui/material/Button` is `Button` of `@mui/material`, as its default.
  const lib = DESIGN_LIBRARIES.find((l) => l.marker && (pkg === l.marker || pkg.startsWith(`${l.marker}/`)));
  const part = lib && PACKAGE_EXAMPLES[lib.id]?.parts[name === "default" ? pkg.slice(pkg.lastIndexOf("/") + 1) : name];
  if (!part) return [];
  return [...Object.entries(part.kinds ?? {}).flatMap(([prop, values]) => found(prop, values)), ...(part.flags ?? []).flatMap((f) => found(f, ["true"]))];
}

/** What `type`, written in `file`, adds to a component's own props: `VariantProps<typeof x>`, another component's, picked or left out. */
function ofType(r: Reader, file: string, type: string, depth: number): Found[] {
  if (depth > MAX_DEPTH) return [];
  const sf = ts.createSourceFile("t.ts", `type T = ${type};`, ts.ScriptTarget.Latest, true);
  const read = (t: ts.TypeNode): Found[] => {
    if (ts.isParenthesizedTypeNode(t)) return read(t.type);
    if (ts.isIntersectionTypeNode(t)) return t.types.flatMap(read);
    const generic = ts.isTypeReferenceNode(t) || ts.isExpressionWithTypeArguments(t);
    if (!generic) return [];
    const name = (ts.isTypeReferenceNode(t) ? t.typeName : t.expression).getText(sf);
    const [first, second] = t.typeArguments ?? [];
    if (first && /^(Omit|Pick)$/.test(name) && second) {
      const keys = [...second.getText(sf).matchAll(/["']([^"']+)["']/g)].map((m) => m[1]!);
      return read(first).filter((p) => keys.includes(p.name) === (name === "Pick"));
    }
    if (first && ts.isTypeQueryNode(first)) {
      if (!ts.isIdentifier(first.exprName)) return [];
      const of = first.exprName.text;
      if (/Props(With(out)?Ref)?$/.test(name) && PASCAL.test(of)) return ofHome(r, r.home(file, of), depth + 1);
      return ofStyles(r, file, of);
    }
    if (first && /^(React\.)?(Partial|Required|Readonly|PropsWithChildren|PropsWithRef|PropsWithoutRef)$/.test(name)) return read(first);
    if (!PASCAL.test(name)) return [];
    const at = r.home(file, name);
    if (!at) return [];
    if ("pkg" in at) return ofPackage(at.pkg, at.name.replace(/Props$/, ""));
    const c = r.typed(at.file, at.name);
    return c ? ofShape(r, at.file, c, depth + 1) : [];
  };
  const alias = sf.statements[0];
  return alias && ts.isTypeAliasDeclaration(alias) ? read(alias.type) : [];
}

/** First come, first kept: a component's own word on a prop goes before what it passes on. */
function merged(all: readonly Found[]): Found[] {
  const out = new Map<string, Found>();
  for (const p of all) if (!out.has(p.name)) out.set(p.name, p);
  return [...out.values()];
}

function ofShape(r: Reader, file: string, c: ExtractedComponent, depth: number): Found[] {
  const own = c.props.flatMap((p): Found[] => {
    if (p.slot) return [];
    const more = { ...(p.default !== undefined ? { default: p.default } : {}), ...(p.description ? { description: p.description } : {}) };
    const values = p.values ?? (/^\s*boolean\s*$/.test(p.type) ? ["true", "false"] : []);
    return found(p.name, values, { ...more, ...(p.numbers ? { numbers: p.numbers } : {}) });
  });
  const passed = c.extends.flatMap((t) => ofType(r, file, t, depth));
  const said = new Map(c.props.flatMap((p) => (p.default !== undefined ? [[p.name, p.default] as const] : [])));
  const typed = new Set(c.props.filter((p) => p.type).map((p) => p.name));
  return merged([
    ...own,
    // One it types itself, as something else, is not the passed-on one.
    ...passed.filter((p) => !typed.has(p.name)).map((p) => (said.has(p.name) ? { ...p, default: said.get(p.name)! } : p)),
  ]);
}

/** What the code shows of a component with no types: `propTypes`, and the objects its props pick from. */
function ofCode(sf: ts.SourceFile, name: string): Found[] {
  const out: Found[] = [];
  const keys = constKeys(sf);
  const defaults = new Map<string, string>();
  let body: ts.Node | undefined;
  for (const s of sf.statements) {
    if (ts.isFunctionDeclaration(s) && s.name?.text === name) body = s;
    if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) if (ts.isIdentifier(d.name) && d.name.text === name) body = d;
    const set = ts.isExpressionStatement(s) && ts.isBinaryExpression(s.expression) ? s.expression : undefined;
    if (set?.left.getText(sf) !== `${name}.propTypes` || !ts.isObjectLiteralExpression(set.right)) continue;
    for (const p of set.right.properties) {
      if (!ts.isPropertyAssignment(p)) continue;
      const type = p.initializer.getText(sf);
      const list = /\boneOf\(\s*\[([^\]]*)\]/.exec(type)?.[1];
      const words = list ? [...list.matchAll(/["']([^"']*)["']/g)].map((m) => m[1]!) : /^(PropTypes\.)?bool\b/.test(type) ? ["true", "false"] : [];
      out.push(...found(p.name.getText(sf), words));
    }
  }
  if (!body) return out;
  const props = new Set<string>();
  const visit = (n: ts.Node): void => {
    if (ts.isParameter(n) && ts.isObjectBindingPattern(n.name) && !props.size) {
      for (const e of n.name.elements) {
        if (!ts.isIdentifier(e.name) || e.dotDotDotToken || e.propertyName) continue;
        props.add(e.name.text);
        if (e.initializer && ts.isStringLiteral(e.initializer)) defaults.set(e.name.text, e.initializer.text);
      }
    }
    if (ts.isElementAccessExpression(n) && ts.isIdentifier(n.expression) && ts.isIdentifier(n.argumentExpression)) {
      const prop = n.argumentExpression.text;
      const words = props.has(prop) ? keys.get(n.expression.text) : undefined;
      if (words) out.push(...found(prop, words));
    }
    ts.forEachChild(n, visit);
  };
  visit(body);
  return out.map((p) => (defaults.has(p.name) ? { ...p, default: defaults.get(p.name)! } : p));
}

function ofHome(r: Reader, at: Home | null, depth = 0): Found[] {
  if (!at || depth > MAX_DEPTH) return [];
  if ("pkg" in at) return ofPackage(at.pkg, at.name);
  const sf = r.source(at.file);
  if (!sf) return [];
  const c = r.component(at.file, at.name);
  const shape = c ? ofShape(r, at.file, c, depth) : [];
  // `buttonVariants` is Button's, though its types don't say so. Where they name their styles, only those are.
  const named = c?.extends.some((t) => /\bVariantProps</.test(t));
  const styles = named
    ? []
    : cvaKinds(sf.text, at.file, true)
        .filter((k) => k.of.toLowerCase().replace(/(variants?|styles?|recipe|classes)$/, "") === at.name.toLowerCase())
        .flatMap(fromStyles);
  const typed = new Set(c?.props.filter((p) => p.type && p.type !== "string").map((p) => p.name));
  return merged([...shape, ...styles, ...ofCode(sf, at.name).filter((p) => !typed.has(p.name))]);
}

/** Whether the component lists its choices in its own file, where a new one can be added (add-variant.ts). */
function listsItsOwn(r: Reader, at: { file: string; name: string }): boolean {
  return (
    !!r.component(at.file, at.name)?.props.some((p) => p.values) ||
    cvaKinds(r.source(at.file)?.text ?? "", at.file).some((k) => k.of.toLowerCase().startsWith(at.name.toLowerCase()))
  );
}

type Opening = ts.JsxOpeningElement | ts.JsxSelfClosingElement;
const hasAttr = (o: Opening, name: string) => o.attributes.properties.some((p) => ts.isJsxAttribute(p) && p.name.getText() === name);

/**
 * The component that draws itself as `el`: `<Button asChild><Link/></Button>` and `<Button render={<Link/>}>` are a
 * button on the page, and `el` is the link.
 */
function drawnAs(el: ts.Node): Opening | null {
  const p = el.parent;
  if (p && ts.isJsxElement(p)) return hasAttr(p.openingElement, "asChild") ? p.openingElement : null;
  if (!p || !ts.isJsxExpression(p) || !ts.isJsxAttribute(p.parent) || p.parent.name.getText() !== "render") return null;
  const open = p.parent.parent.parent;
  return ts.isJsxOpeningElement(open) || ts.isJsxSelfClosingElement(open) ? open : null;
}

/** The variants of what is used at `line`:`column` of `file` (root-relative), and of the components drawn as it. */
export function variantsAt(root: string, file: string, line: number, column: number): VariantGroup[] {
  const r = new Reader(path.resolve(root));
  const sf = r.source(file);
  const el = sf && findJsxElement(sf, line, column);
  if (!sf || !el)
    throw new PropEditError("not-found", `No JSX element starts at ${file}:${line}:${column}; the file may have changed. Reload the app and try again.`);
  const out: VariantGroup[] = [];
  for (let open: Opening | null = ts.isJsxElement(el) ? el.openingElement : el; open; open = drawnAs(ts.isJsxOpeningElement(open) ? open.parent : open)) {
    const tag = open.tagName.getText(sf);
    const [base, member] = tag.split(".") as [string, string | undefined];
    if (!PASCAL.test(base)) continue;
    const i = importsOf(sf).get(base);
    const at = member ? (i?.imported === "*" ? r.imported(file, i.spec, member) : member === "Root" ? r.home(file, base) : null) : r.home(file, base);
    // Lists before switches.
    const props = ofHome(r, at).sort((a, b) => Number(a.kind === "switch") - Number(b.kind === "switch"));
    if (!props.length) continue;
    const pos = sf.getLineAndCharacterOfPosition(open.getStart(sf));
    const now = readJsxProps(sf.text, file, pos.line + 1, pos.character + 1);
    out.push({
      component: tag,
      src: `${file}:${pos.line + 1}:${pos.character + 1}`,
      spreads: now.spreads.length > 0,
      ...(at && "file" in at && listsItsOwn(r, at) ? { definition: `${at.file}#${at.name}` } : {}),
      props: props.map((p) => {
        const current = now.props.find((x) => x.name === p.name);
        return current ? { ...p, current } : p;
      }),
    });
  }
  return out;
}

/** {@link variantsAt} for a place the page names, which has to hold of the file as it is. */
export async function inspectVariants(root: string, src: string): Promise<{ src: string; groups: VariantGroup[] }> {
  const at = resolveSource(root, src);
  const code = await readResolved(at);
  const own = `${at.file}:${at.line}:${at.column ?? 1}`;
  const groups = variantsAt(root, at.file, at.line, at.column ?? 1).map((g) => {
    const [line, column] = g.src.split(":").slice(-2).map(Number);
    const token = at.proven && g.src !== own ? makeSelectionToken(g.src, code, line!, column!) : null;
    return token ? { ...g, token } : g;
  });
  return { src, groups };
}
