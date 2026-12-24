/**
 * Route → page resolution (SR-1, #1136): which component file draws a route.
 *
 * `extractRouterRoutes` records what each react-router route renders (the element's
 * tag, a `Component`/`component` identifier, or a `lazy` import); this module turns
 * that into a project file and line, following the router file's imports (relative
 * and tsconfig `paths` aliases), same-file components, and at most one hop of
 * re-export (`export { X } from "./x"`, `export * from`, a barrel `index.ts`).
 * Anything beyond that is left unresolved. Nothing here throws.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");

/** What a route renders, as written in the router file. */
export type RouteTarget = { kind: "name"; name: string } | { kind: "import"; spec: string; name?: string };

export interface RoutePage {
  /** Project-relative POSIX path of the file that draws the route. */
  file: string;
  line: number;
  component?: string;
}

const EXTS = [".tsx", ".ts", ".jsx", ".js", ".mts", ".mjs"];

interface ImportRef {
  spec: string;
  /** `default`, `*`, or the exported name. */
  imported: string;
}

interface Parsed {
  sf: ts.SourceFile;
  imports: Map<string, ImportRef>;
}

/** Resolves route targets for one discovery; caches parsed files and the tsconfig aliases. */
export class PageResolver {
  private readonly parsed = new Map<string, Parsed | null>();
  private aliases: Array<{ prefix: string; suffix: string; exact: boolean; targets: string[] }> | undefined;

  constructor(private readonly root: string) {}

  /** The page a route target in `file` resolves to, or undefined. */
  resolve(file: string, target: RouteTarget): RoutePage | undefined {
    try {
      if (target.kind === "import") {
        const to = this.resolveSpec(file, target.spec);
        if (!to) return undefined;
        return this.exportOf(to, target.name ?? "default", 1) ?? { file: to, line: 1 };
      }
      const name = target.name.split(".")[0]!;
      const p = this.parse(file);
      if (!p) return undefined;
      const imp = p.imports.get(name);
      if (imp) {
        const to = this.resolveSpec(file, imp.spec);
        if (!to) return undefined;
        if (imp.imported === "*") {
          const member = target.name.split(".")[1];
          return member ? this.exportOf(to, member, 1) : undefined;
        }
        return this.exportOf(to, imp.imported, 1);
      }
      const lazy = this.lazyOf(p.sf, name);
      if (lazy) return this.resolve(file, lazy);
      const decl = this.declOf(p.sf, name);
      return decl ? { file, line: decl, component: name } : undefined;
    } catch {
      return undefined;
    }
  }

  /** The text of a path constant (`paths.home.path`) as `file` sees it, and the file it is written in. */
  constant(file: string, names: readonly string[]): { value: string; file: string } | undefined {
    const [head, ...rest] = names;
    const imp = this.parse(file)?.imports.get(head!);
    const at = imp ? this.resolveSpec(file, imp.spec) : file;
    const name = imp ? (imp.imported === "*" ? rest.shift() : imp.imported) : head;
    const sf = at ? this.parse(at)?.sf : undefined;
    let value = sf?.statements
      .flatMap((st) => (ts.isVariableStatement(st) ? [...st.declarationList.declarations] : []))
      .find((d) => ts.isIdentifier(d.name) && d.name.text === name)?.initializer;
    const plain = (e: ts.Expression | undefined) => {
      while (e && (ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isParenthesizedExpression(e))) e = e.expression;
      return e;
    };
    for (const key of rest) {
      const object = plain(value);
      const prop = object && ts.isObjectLiteralExpression(object) ? object.properties.find((p) => p.name?.getText().replace(/["']/g, "") === key) : undefined;
      value = prop && ts.isPropertyAssignment(prop) ? prop.initializer : undefined;
    }
    const text = plain(value);
    return at && text && ts.isStringLiteralLike(text) ? { value: text.text, file: at } : undefined;
  }

  /** `const Page = lazy(() => import("./Page"))`: the file it loads. */
  private lazyOf(sf: ts.SourceFile, name: string): RouteTarget | undefined {
    const init = sf.statements
      .flatMap((st) => (ts.isVariableStatement(st) ? [...st.declarationList.declarations] : []))
      .find((d) => ts.isIdentifier(d.name) && d.name.text === name)?.initializer;
    if (!init || !ts.isCallExpression(init)) return undefined;
    const spec = /\bimport\(\s*(?:\/\*[^]*?\*\/\s*)?["']([^"']+)["']/.exec(init.getText(sf))?.[1];
    const named = /\bdefault\s*:\s*\w+\.(\w+)/.exec(init.getText(sf))?.[1];
    return spec ? { kind: "import", spec, ...(named ? { name: named } : {}) } : undefined;
  }

  private parse(rel: string): Parsed | null {
    if (this.parsed.has(rel)) return this.parsed.get(rel)!;
    let out: Parsed | null;
    try {
      const text = readFileSync(path.join(this.root, rel), "utf8");
      const kind = /\.[jt]sx$/.test(rel) ? ts.ScriptKind.TSX : rel.endsWith(".js") || rel.endsWith(".mjs") ? ts.ScriptKind.JSX : ts.ScriptKind.TS;
      const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, kind);
      const imports = new Map<string, ImportRef>();
      for (const st of sf.statements) {
        if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || !st.importClause) continue;
        const spec = st.moduleSpecifier.text;
        const c = st.importClause;
        if (c.name) imports.set(c.name.text, { spec, imported: "default" });
        const nb = c.namedBindings;
        if (nb && ts.isNamespaceImport(nb)) imports.set(nb.name.text, { spec, imported: "*" });
        if (nb && ts.isNamedImports(nb)) for (const el of nb.elements) imports.set(el.name.text, { spec, imported: (el.propertyName ?? el.name).text });
      }
      out = { sf, imports };
    } catch {
      out = null;
    }
    this.parsed.set(rel, out);
    return out;
  }

  private lineOf(sf: ts.SourceFile, n: ts.Node): number {
    return sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  }

  /** The line of a top-level function, class or const named `name` in `sf`. */
  private declOf(sf: ts.SourceFile, name: string): number | undefined {
    for (const st of sf.statements) {
      if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name?.text === name) return this.lineOf(sf, st);
      if (ts.isVariableStatement(st))
        for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name) && d.name.text === name) return this.lineOf(sf, st);
    }
    return undefined;
  }

  /**
   * Where `file` exports `name` (`default` included). `hops` is how many re-exports
   * may still be followed (one, per the spec).
   */
  private exportOf(file: string, name: string, hops: number): RoutePage | undefined {
    const p = this.parse(file);
    if (!p) return undefined;
    const { sf } = p;
    const mods = (n: ts.Node) => (ts.canHaveModifiers(n) ? (ts.getModifiers(n) ?? []) : []);
    const isExported = (n: ts.Node) => mods(n).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    const isDefault = (n: ts.Node) => mods(n).some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
    const via = (spec: string, inner: string): RoutePage | undefined => {
      if (hops <= 0) return undefined;
      const to = this.resolveSpec(file, spec);
      return to ? this.exportOf(to, inner, hops - 1) : undefined;
    };
    const local = (local: string): RoutePage | undefined => {
      const imp = p.imports.get(local);
      if (imp && imp.imported !== "*") return via(imp.spec, imp.imported);
      const line = this.declOf(sf, local);
      return line ? { file, line, component: local } : undefined;
    };
    const stars: string[] = [];
    for (const st of sf.statements) {
      if (name === "default") {
        if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && isDefault(st))
          return { file, line: this.lineOf(sf, st), ...(st.name ? { component: st.name.text } : {}) };
        if (ts.isExportAssignment(st) && !st.isExportEquals) {
          let e: ts.Expression = st.expression;
          while (ts.isCallExpression(e) && e.arguments[0]) e = e.arguments[0]; // memo(X), withRouter(X)
          if (ts.isIdentifier(e)) return local(e.text) ?? { file, line: this.lineOf(sf, st) };
          return { file, line: this.lineOf(sf, st) };
        }
      } else if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && isExported(st) && st.name?.text === name) {
        return { file, line: this.lineOf(sf, st), component: name };
      } else if (ts.isVariableStatement(st) && isExported(st)) {
        for (const d of st.declarationList.declarations)
          if (ts.isIdentifier(d.name) && d.name.text === name) return { file, line: this.lineOf(sf, st), component: name };
      }
      if (ts.isExportDeclaration(st) && !st.isTypeOnly) {
        const spec = st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier) ? st.moduleSpecifier.text : undefined;
        if (!st.exportClause) {
          if (spec && name !== "default") stars.push(spec);
          continue;
        }
        if (ts.isNamedExports(st.exportClause))
          for (const el of st.exportClause.elements) {
            if (el.name.text !== name) continue;
            const inner = (el.propertyName ?? el.name).text;
            return spec ? via(spec, inner) : local(inner);
          }
      }
    }
    for (const spec of stars) {
      const hit = via(spec, name);
      if (hit) return hit;
    }
    return undefined;
  }

  /** A module specifier from `from` to a project file (relative or a tsconfig `paths` alias). */
  resolveSpec(from: string, spec: string): string | undefined {
    const bases: string[] = [];
    if (spec.startsWith(".")) bases.push(path.posix.normalize(path.posix.join(path.posix.dirname(from), spec)));
    else
      for (const a of this.loadAliases()) {
        if (a.exact ? spec !== a.prefix : !spec.startsWith(a.prefix) || !spec.endsWith(a.suffix) || spec.length < a.prefix.length + a.suffix.length) continue;
        const star = spec.slice(a.prefix.length, spec.length - a.suffix.length);
        for (const t of a.targets) bases.push(path.posix.normalize(t.replace("*", star)));
      }
    for (const base of bases) {
      if (base.startsWith("..") || path.posix.isAbsolute(base)) continue;
      const stem = base.replace(/\.(m|c)?jsx?$/i, "");
      const tries = [base, ...EXTS.map((e) => stem + e), ...EXTS.map((e) => `${base}/index${e}`)];
      for (const t of tries) if (/\.[cm]?[jt]sx?$/.test(t) && existsSync(path.join(this.root, t))) return t;
    }
    return undefined;
  }

  private loadAliases() {
    if (this.aliases) return this.aliases;
    this.aliases = [];
    for (const name of ["tsconfig.json", "tsconfig.app.json", "jsconfig.json"]) {
      const abs = path.join(this.root, name);
      if (!existsSync(abs)) continue;
      const cfg = ts.readConfigFile(abs, ts.sys.readFile).config as { compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> } } | undefined;
      const opts = cfg?.compilerOptions;
      const baseUrl = opts?.baseUrl ?? ".";
      for (const [key, targets] of Object.entries(opts?.paths ?? {})) {
        const [prefix, suffix = ""] = key.split("*");
        this.aliases.push({
          prefix: prefix!,
          suffix: key.includes("*") ? suffix : "",
          exact: !key.includes("*"),
          targets: targets.map((t) => path.posix.join(baseUrl, t)),
        });
      }
      // `import Home from "views/home"`, looked for in `baseUrl` past the aliases: Create React App's way.
      if (opts?.baseUrl) this.aliases.push({ prefix: "", suffix: "", exact: false, targets: [path.posix.join(baseUrl, "*")] });
      if (opts?.paths) break;
    }
    return this.aliases;
  }
}
