// Helpers for tests of the module code the plugin generates (#1734): they read what the code does, never its
// exact text, which is minified in the published plugin.
import { parse } from "@babel/parser";

/** The import declarations of a generated module, in order. Throws when the code is not a valid module. */
export function importsOf(code: string): { from: string; names: string[] }[] {
  const ast = parse(code, { sourceType: "module" });
  return ast.program.body
    .filter((n) => n.type === "ImportDeclaration")
    .map((n) => ({
      from: n.source.value,
      names: n.specifiers.map((s) =>
        s.type === "ImportNamespaceSpecifier"
          ? `* as ${s.local.name}`
          : s.type === "ImportDefaultSpecifier"
            ? `default as ${s.local.name}`
            : s.imported.type === "Identifier" && s.imported.name === s.local.name
              ? s.local.name
              : `${s.imported.type === "Identifier" ? s.imported.name : s.imported.value} as ${s.local.name}`,
      ),
    }));
}
