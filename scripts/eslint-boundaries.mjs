// ESLint rule `inspa/package-boundaries` (#5): packages talk only through each other's public entry points
// (docs/architecture.md, rules for the port: "Cross a boundary only through `@inspa/protocol` and public exports").
//
// It reports two kinds of import:
//   - a bare import into another package's source: `@inspa/<pkg>/src/...`, or `<workspace name>/src/...`
//     (`inspa/src/...`). Import the package name or one of its `exports` subpaths instead.
//   - a relative import that leaves the file's package folder for another one (`../../vite-plugin/src/x.js`
//     from `packages/cli`, `../packages/cli/src/...` from `e2e/`). A package folder is a workspace folder
//     (`packages/*`, `apps/*`, `examples/*` from the root package.json); everything else is the root.
//
// Every way a module path is written down counts: import/export ... from, `import()`, `require()`, TypeScript
// `import("...")` types and `import x = require()`, and vitest's `vi.mock()`-family calls.
//
// Existing violations are allow-listed one by one in eslint.config.js as `{ file, import }` (file relative to the
// repo root, the import exactly as written), each with a comment saying why it is still there. A new import, even
// in an allow-listed file, fails. scripts/eslint-boundaries.test.mjs fails on an allow-list entry whose import is
// gone, so the list only shrinks.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const toPosix = (p) => p.split(sep).join("/");

/** The root package.json's workspace globs as parent folders: `packages/*` -> `packages`. Only `dir/*` globs. */
export function workspaceParents(root = ROOT) {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const globs = Array.isArray(pkg.workspaces) ? pkg.workspaces : (pkg.workspaces?.packages ?? []);
  return globs.filter((g) => /^[^*]+\/\*$/.test(g)).map((g) => g.slice(0, -2));
}

/** Workspace folder -> its package name (null when the folder has no package.json, e.g. apps/desktop today). */
export function workspaces(root = ROOT) {
  const out = new Map();
  for (const parent of workspaceParents(root)) {
    const dir = join(root, parent);
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const pj = join(dir, entry.name, "package.json");
      const name = existsSync(pj) ? (JSON.parse(readFileSync(pj, "utf8")).name ?? null) : null;
      out.set(`${parent}/${entry.name}`, name);
    }
  }
  return out;
}

/** The package folder a repo-relative posix path is in (`packages/core`), or "" for the root. */
export function packageFolder(relPath, parents) {
  const parts = relPath.split("/");
  if (parts[0] === ".." || parts.length < 2) return "";
  return parents.includes(parts[0]) ? `${parts[0]}/${parts[1]}` : "";
}

/** The package name a bare specifier reaches into the source of, or null. `@inspa/core/src/x` -> `@inspa/core`. */
export function deepSourceImport(spec, names) {
  const m = /^(@[^/]+\/[^/]+|[^@./][^/]*)\/src(?:\/|$)/.exec(spec);
  if (!m) return null;
  return m[1].startsWith("@inspa/") || names.has(m[1]) ? m[1] : null;
}

/**
 * Why importing `spec` from `filename` (absolute) crosses a package boundary, or null when it doesn't.
 * Returns `{ kind: "deep", pkg }` or `{ kind: "relative", from, to, pkg }`.
 */
export function boundaryViolation(filename, spec, { root = ROOT, parents, folders } = {}) {
  parents ??= workspaceParents(root);
  folders ??= workspaces(root);
  if (spec.startsWith(".")) {
    const fromRel = toPosix(relative(root, filename));
    const toRel = toPosix(relative(root, resolve(dirname(filename), spec)));
    const from = packageFolder(fromRel, parents);
    const to = packageFolder(toRel, parents);
    if (to && to !== from) return { kind: "relative", from: from || "the repo root", to, pkg: folders.get(to) ?? null };
    return null;
  }
  const pkg = deepSourceImport(spec, new Set([...folders.values()].filter(Boolean)));
  return pkg ? { kind: "deep", pkg } : null;
}

let layout = null;
/** The repo's workspace layout, read once per lint run. */
function repoLayout() {
  layout ??= { parents: workspaceParents(), folders: workspaces() };
  return layout;
}

const VI_MODULE_CALLS = new Set(["mock", "doMock", "unmock", "doUnmock", "importActual", "importMock"]);

function stringValue(node) {
  if (!node) return null;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral" && node.expressions.length === 0) return node.quasis[0].value.cooked;
  return null;
}

const rule = {
  meta: {
    type: "problem",
    docs: { description: "Packages import only each other's public entry points" },
    schema: [
      {
        type: "object",
        properties: {
          allow: {
            type: "array",
            items: {
              type: "object",
              properties: { file: { type: "string" }, import: { type: "string" } },
              required: ["file", "import"],
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      deep: "`{{spec}}` reaches into the source of {{pkg}}. Import `{{pkg}}` or one of its `exports` subpaths instead (#5).",
      relative:
        "`{{spec}}` crosses from {{from}} into {{to}}. Import {{target}} through its public entry point instead (#5).",
    },
  },
  create(context) {
    const filename = context.filename ?? context.getFilename();
    const fileRel = toPosix(relative(ROOT, filename));
    const allowed = new Set(
      (context.options[0]?.allow ?? []).filter((a) => a.file === fileRel).map((a) => a.import),
    );
    const { parents, folders } = repoLayout();

    function check(node) {
      const spec = stringValue(node);
      if (spec === null || allowed.has(spec)) return;
      const v = boundaryViolation(filename, spec, { parents, folders });
      if (!v) return;
      if (v.kind === "deep") context.report({ node, messageId: "deep", data: { spec, pkg: v.pkg } });
      else
        context.report({
          node,
          messageId: "relative",
          data: { spec, from: v.from, to: v.to, target: v.pkg ? `\`${v.pkg}\`` : v.to },
        });
    }

    return {
      ImportDeclaration: (n) => check(n.source),
      ExportAllDeclaration: (n) => check(n.source),
      ExportNamedDeclaration: (n) => n.source && check(n.source),
      ImportExpression: (n) => check(n.source),
      TSImportType(n) {
        // typescript-eslint 8 has `source` (a string literal); older versions wrap it in `argument`.
        const arg = n.source ?? n.argument;
        check(arg?.type === "TSLiteralType" ? arg.literal : arg);
      },
      TSExternalModuleReference: (n) => check(n.expression),
      CallExpression(n) {
        const c = n.callee;
        if (c.type === "Identifier" && c.name === "require") return check(n.arguments[0]);
        if (
          c.type === "MemberExpression" &&
          !c.computed &&
          c.object.type === "Identifier" &&
          c.object.name === "vi" &&
          VI_MODULE_CALLS.has(c.property.name)
        )
          return check(n.arguments[0]);
      },
    };
  },
};

export default { meta: { name: "inspa" }, rules: { "package-boundaries": rule } };
