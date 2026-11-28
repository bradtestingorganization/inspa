/**
 * `inspa init` in a Next.js app: wrap the default export of `next.config.{js,mjs,cjs,ts,mts}` in
 * `withInspa(...)` and add the import (or require).
 *
 * Same approach as `addInspaPlugin` (core's vite.config codemod): the export and the span of its
 * expression are found in the syntax tree, it edits only the shapes it recognises
 * (`export default <expr>` and `module.exports = <expr>`), and otherwise refuses, leaving the file
 * alone and returning the lines to paste. Pure function.
 *
 * `inspa init` itself (the diff, the question, the write) is in init-plan.ts and init.ts; the
 * install command for this package is `nextInstallCommand` there.
 */

import { configSourceParses, findConfigExports } from "@inspa/core";

export const NEXT_PACKAGE = "@inspa/next";
const NAME = "withInspa";

/** The next.config file names `inspa init` looks for, in order. */
export const NEXT_CONFIG_FILES = [
  "next.config.ts",
  "next.config.mts",
  "next.config.mjs",
  "next.config.js",
  "next.config.cjs",
] as const;

export interface AddWithInspaResult {
  /** True when `source` differs from the input. */
  changed: boolean;
  /** The (possibly) edited source, with the input's line endings preserved. */
  source: string;
  /** Human-readable list of what was done (empty when nothing changed). */
  edits: string[];
  /** Set when the config was already wrapped. */
  alreadyConfigured?: boolean;
  /** Set when the file could not be edited safely. */
  reason?: string;
  /** Lines the user should paste by hand when `reason` is set (the snippet from packages/next/README.md). */
  manual?: string;
}

/** The 3-line setup from packages/next/README.md, in the module style of `filename`. */
export function nextManualSnippet(filename: string, cjs = /\.cjs$/.test(filename)): string {
  return cjs
    ? `// ${filename}\nconst { withInspa } = require("${NEXT_PACKAGE}");\nmodule.exports = withInspa({ /* your existing Next config */ });`
    : `// ${filename}\nimport withInspa from "${NEXT_PACKAGE}";\nexport default withInspa({ /* your existing Next config */ });`;
}

/** The local name `@inspa/next` is imported/required as, if any. */
function findImportName(src: string): string | undefined {
  const pkg = NEXT_PACKAGE.replace("/", "\\/");
  const patterns = [
    new RegExp(`^\\s*import\\s+([A-Za-z_$][\\w$]*)\\s*(?:,\\s*\\{[^}]*\\})?\\s*from\\s*["']${pkg}["']`, "m"),
    new RegExp(`^\\s*import\\s*\\{[^}]*\\bwithInspa(?:\\s+as\\s+([A-Za-z_$][\\w$]*))?[^}]*\\}\\s*from\\s*["']${pkg}["']`, "m"),
    new RegExp(`\\b(?:const|let|var)\\s+\\{[^}]*\\bwithInspa(?:\\s*:\\s*([A-Za-z_$][\\w$]*))?[^}]*\\}\\s*=\\s*require\\(\\s*["']${pkg}["']\\s*\\)`),
    new RegExp(`\\b(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*require\\(\\s*["']${pkg}["']\\s*\\)(?:\\.(?:default|withInspa))?`),
  ];
  for (const re of patterns) {
    const m = re.exec(src);
    if (m) return m[1] ?? NAME;
  }
  return undefined;
}

/** Index after leading `"use strict"`, `// @ts-check`-style pragmas and a shebang (where new imports go when there are none). */
function preambleEnd(src: string): number {
  const m = /^(?:#![^\n]*\n)?(?:[ \t]*(?:\/\/\s*@ts-\w+|["']use strict["'];?)[ \t]*\n)*/.exec(src);
  return m ? m[0].length : 0;
}

/**
 * Wrap the default export of a next.config source in `withInspa(...)` and import it. Idempotent:
 * running it on its own output returns `changed: false`. Composes with other wrappers:
 * `export default withMDX(config)` becomes `export default withInspa(withMDX(config))`.
 */
export function addWithInspa(input: string, filename = "next.config.mjs"): AddWithInspaResult {
  const crlf = input.includes("\r\n");
  let src = crlf ? input.replace(/\r\n/g, "\n") : input;
  const finish = (r: Omit<AddWithInspaResult, "source">): AddWithInspaResult => ({
    ...r,
    source: r.changed ? (crlf ? src.replace(/\n/g, "\r\n") : src) : input,
  });

  // Where the default export is, and the exact span of its expression, come from the syntax tree
  // (core's configSyntax.ts): a comment after the expression is never taken for part of it (#1556).
  const exports = findConfigExports(src);
  const cjs =
    /\.cjs$/.test(filename) ||
    (!/\.(?:mjs|mts|ts)$/.test(filename) &&
      (exports.parses ? exports.cjs.length > 0 && exports.esm.length === 0 : /\bmodule\.exports\b/.test(src) && !/\bexport\s+default\b/.test(src)));
  const fail = (reason: string) =>
    finish({ changed: false, edits: [], reason, manual: nextManualSnippet(filename, cjs) });
  if (!exports.parses) return fail("The config has a syntax error, so it can't be edited safely; is the file valid?");

  const found = cjs ? exports.cjs : exports.esm;
  if (found.length !== 1) {
    return fail(
      found.length === 0
        ? `Could not find ${cjs ? "`module.exports = ...`" : "`export default ...`"} to wrap.`
        : `Found more than one ${cjs ? "`module.exports =`" : "`export default`"}, so it can't be edited safely.`,
    );
  }
  const target = found[0]!;
  if (target.kind === "declaration") {
    return fail("The default export is a function or class declaration, so it can't be wrapped safely.");
  }
  if (target.kind === "type") return fail("The default export is not a config value.");
  const exprStart = target.start;
  const exprEnd = target.end;
  const expr = src.slice(exprStart, exprEnd);

  const existingName = findImportName(src);
  const name = existingName ?? NAME;
  const callRe = new RegExp(`(^|[^\\w$.])${name.replace(/\$/g, "\\$")}\\s*\\(`);
  if (callRe.test(expr)) {
    if (existingName) return finish({ changed: false, edits: [], alreadyConfigured: true });
  }

  const edits: string[] = [];
  // 1. Wrap the export (before the import so indices stay valid).
  if (!callRe.test(expr)) {
    src = `${src.slice(0, exprStart)}${name}(${expr})${src.slice(exprEnd)}`;
    edits.push(`wrapped the ${cjs ? "`module.exports`" : "default export"} in \`${name}(...)\``);
  }

  // 2. Add the import/require after the last top-level one, matching quote/semicolon style.
  if (!existingName) {
    const re = cjs
      ? /^(?:const|let|var)\s[^;\n]*?=\s*require\(\s*(["'])[^"'\n]+\1\s*\)[\w$.]*(;?)[ \t]*$()()/gm
      : /^import\s[^;]*?from\s*(["'])[^"'\n]+\1(;?)[ \t]*$|^import\s*(["'])[^"'\n]+\3(;?)[ \t]*$/gm;
    let lastEnd = -1;
    let quote = '"';
    let semi = ";";
    for (let im = re.exec(src); im; im = re.exec(src)) {
      if (im.index >= exprStart) break;
      lastEnd = im.index + im[0].length;
      quote = im[1] ?? im[3] ?? '"';
      semi = im[2] ?? im[4] ?? "";
    }
    if (lastEnd === -1) {
      // No imports to copy from: follow the export statement's own semicolon style.
      semi = src[exprStart + name.length + 2 + expr.length] === ";" ? ";" : "";
    }
    const line = cjs
      ? `const { ${NAME} } = require(${quote}${NEXT_PACKAGE}${quote})${semi}`
      : `import ${NAME} from ${quote}${NEXT_PACKAGE}${quote}${semi}`;
    if (lastEnd === -1) {
      const at = preambleEnd(src);
      src = `${src.slice(0, at)}${line}\n${src[at] === "\n" ? "" : "\n"}${src.slice(at)}`;
    } else {
      src = `${src.slice(0, lastEnd)}\n${line}${src.slice(lastEnd)}`;
    }
    edits.unshift(`added \`${line}\``);
  }

  // Never hand back a file that doesn't parse.
  if (!configSourceParses(src)) return fail("The config has a shape this command can't edit safely.");
  return finish({ changed: true, edits });
}
