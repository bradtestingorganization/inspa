/**
 * The JSX source-stamping transform, independent of Vite so it can be unit
 * tested directly.
 *
 * Host elements (`<div>`, `<td>`, …) get:
 *   data-inspa-src="src/billing/InvoiceTable.tsx:42:5"   (line and column, both 1-based)
 *   data-inspa-component="InvoiceTable"                 (nearest enclosing component)
 *
 * Composite elements (`<Button>`) get the call site of the usage:
 *   data-inspa-usage="src/billing/InvoiceTable.tsx:57:9"
 * Components that pass their remaining props through to a DOM element
 * (`<button {...rest}>`) therefore expose both where the element is defined
 * (data-inspa-src, inside Button.tsx) and where it is used (data-inspa-usage).
 */
import { parse } from "@babel/parser";
import MagicString from "magic-string";

/** The statement a dev module ends with: the text it was compiled from and its stamps' marks (#1586, #1754). The Next loader appends it too. */
export { pluginRevStatement } from "@inspa/overlay/runtime-source/plugin-revs";

export const SRC_ATTR = "data-inspa-src";
export const COMPONENT_ATTR = "data-inspa-component";
export const USAGE_ATTR = "data-inspa-usage";

export interface StampOptions {
  /** Stamp composite elements with `data-inspa-usage`. Default true. */
  stampComposites?: boolean;
  /** File name recorded in the sourcemap's `sources`. Defaults to `relPath`. */
  sourceFile?: string;
}

export interface StampResult {
  code: string;
  map: ReturnType<MagicString["generateMap"]>;
  /** Number of elements stamped. */
  count: number;
  /** Where each stamped element is written, as `[line, column]` (1-based): its `<` (#1754). */
  stamped: [number, number][];
}

// Minimal structural view of Babel AST nodes; we only read a few fields.
interface Node {
  type: string;
  start?: number | null;
  end?: number | null;
  loc?: { start: { line: number; column: number } } | null;
  [key: string]: unknown;
}

const isNode = (v: unknown): v is Node =>
  typeof v === "object" && v !== null && typeof (v as Node).type === "string";

const isComponentName = (name: string | undefined): name is string => !!name && /^[A-Z]/.test(name);

const FUNCTION_TYPES = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const CLASS_TYPES = new Set(["ClassDeclaration", "ClassExpression"]);
const SKIP_KEYS = new Set(["loc", "start", "end", "leadingComments", "trailingComments", "innerComments", "extra", "range"]);

function identName(node: unknown): string | undefined {
  if (!isNode(node)) return undefined;
  if (node.type === "Identifier") return node.name as string;
  if (node.type === "StringLiteral") return node.value as string;
  return undefined;
}

/** Name of a JSX tag: `div`, `Button`, `UI.Button`, `svg:rect`. */
function jsxTagName(name: Node): string {
  switch (name.type) {
    case "JSXIdentifier":
      return name.name as string;
    case "JSXMemberExpression":
      return `${jsxTagName(name.object as Node)}.${jsxTagName(name.property as Node)}`;
    case "JSXNamespacedName":
      return `${jsxTagName(name.namespace as Node)}:${jsxTagName(name.name as Node)}`;
    default:
      return "";
  }
}

/** Host elements are lower-case identifiers (`div`, `my-element`) or namespaced (`svg:rect`). */
function isHostTag(name: Node): boolean {
  if (name.type === "JSXNamespacedName") return true;
  return name.type === "JSXIdentifier" && /^[a-z]/.test(name.name as string);
}

function isFragmentTag(tag: string): boolean {
  return tag === "Fragment" || tag.endsWith(".Fragment");
}

function hasAttr(opening: Node, attr: string): boolean {
  const attrs = (opening.attributes as Node[]) ?? [];
  return attrs.some(
    (a) => a.type === "JSXAttribute" && isNode(a.name) && a.name.type === "JSXIdentifier" && a.name.name === attr,
  );
}

const escapeAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

function parserPlugins(filename: string): ("jsx" | "typescript")[] {
  const clean = filename.split("?")[0] ?? filename;
  if (/\.tsx$/.test(clean)) return ["jsx", "typescript"];
  if (/\.ts$/.test(clean)) return ["typescript"];
  return ["jsx"];
}

/**
 * Stamp JSX elements in `code`.
 * @param code     the module source
 * @param relPath  the file path to record, already relative to the project root with POSIX slashes
 * @param fallbackComponent  used when an element is not inside any named function (usually the file's basename)
 * @returns null when the file contains no stampable JSX
 */
export function stampJsx(
  code: string,
  relPath: string,
  fallbackComponent: string,
  options: StampOptions = {},
): StampResult | null {
  if (!code.includes("<")) return null;
  const stampComposites = options.stampComposites ?? true;

  let ast: Node;
  try {
    ast = parse(code, {
      sourceType: "module",
      plugins: parserPlugins(relPath),
      errorRecovery: true,
    }) as unknown as Node;
  } catch {
    // Let the real compiler report syntax errors.
    return null;
  }

  const s = new MagicString(code);
  let count = 0;
  const stamped: [number, number][] = [];
  // Stack of enclosing named functions/classes: component names and others.
  const scope: { name: string; component: boolean }[] = [];

  const currentComponent = (): string => {
    for (let i = scope.length - 1; i >= 0; i--) if (scope[i]!.component) return scope[i]!.name;
    for (let i = scope.length - 1; i >= 0; i--) if (scope[i]!.name) return scope[i]!.name;
    return fallbackComponent;
  };

  const stampOpening = (opening: Node) => {
    const nameNode = opening.name as Node;
    if (!isNode(nameNode) || nameNode.end == null || !opening.loc) return;
    const { line, column } = opening.loc.start;
    const where = `${relPath}:${line}:${column + 1}`;
    const tag = jsxTagName(nameNode);
    let insert: string;
    if (isHostTag(nameNode)) {
      if (hasAttr(opening, SRC_ATTR)) return;
      insert = ` ${SRC_ATTR}="${escapeAttr(where)}" ${COMPONENT_ATTR}="${escapeAttr(currentComponent())}"`;
    } else if (stampComposites && !isFragmentTag(tag)) {
      if (hasAttr(opening, USAGE_ATTR)) return;
      insert = ` ${USAGE_ATTR}="${escapeAttr(where)}"`;
    } else {
      return;
    }
    // Insert after the tag name (and any TS type arguments: `<Select<Item> …>`).
    const typeArgs = (opening.typeArguments ?? opening.typeParameters) as Node | undefined;
    const at = isNode(typeArgs) && typeArgs.end != null ? typeArgs.end : nameNode.end;
    s.appendLeft(at, insert);
    count++;
    stamped.push([line, column + 1]);
  };

  const walk = (node: Node, nameHint?: string) => {
    let pushed = false;
    if (FUNCTION_TYPES.has(node.type) || CLASS_TYPES.has(node.type)) {
      const name = identName(node.id) ?? nameHint ?? "";
      scope.push({ name, component: isComponentName(name) });
      pushed = true;
    }
    if (node.type === "JSXOpeningElement") stampOpening(node);

    for (const key of Object.keys(node)) {
      if (SKIP_KEYS.has(key)) continue;
      const value = node[key];
      // Work out the name a function child would get from this context.
      let hint: string | undefined;
      if (node.type === "VariableDeclarator" && key === "init") hint = identName(node.id);
      else if ((node.type === "ObjectProperty" || node.type === "ClassProperty") && key === "value")
        hint = identName(node.key);
      else if (node.type === "AssignmentExpression" && key === "right") hint = identName(node.left);
      else if (node.type === "CallExpression" && key === "arguments") hint = nameHint; // memo(() => …), forwardRef(…)
      else if (node.type === "ExportDefaultDeclaration" && key === "declaration") hint = fallbackComponent;
      else if (node.type === "TSAsExpression" || node.type === "TSSatisfiesExpression" || node.type === "ParenthesizedExpression")
        hint = nameHint;

      if (Array.isArray(value)) {
        for (const child of value) if (isNode(child)) walk(child, hint);
      } else if (isNode(value)) {
        walk(value, hint);
      }
    }
    if (pushed) scope.pop();
  };

  walk(ast);
  if (count === 0) return null;
  return {
    code: s.toString(),
    map: s.generateMap({ hires: true, source: options.sourceFile ?? relPath, includeContent: true }),
    count,
    stamped,
  };
}
