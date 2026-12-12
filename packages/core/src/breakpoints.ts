// moved to @inspa/agents (#200, part 2): the breakpoint helpers (src/breakpoints.ts) the fake agent calls. Core's index,
// fake.ts and app-viewports.ts keep importing "./breakpoints.js"; part 3 drops the re-exports once they import @inspa/agents
// themselves. findElementRule stays here: it takes core's ResolvedSource (#1593), which @inspa/agents cannot name.
import { readFileSync } from "node:fs";
import path from "node:path";
import { classNamesOf, type CssElementRule, hasCssRule, importedCss, openingTagAt, projectCssFiles } from "@inspa/agents";
import type { ResolvedSource } from "./source-resolve.js";

export {
  applyMediaRule,
  breakpointFileParses,
  classNamesOf,
  clearBreakpointCache,
  type CssBreakpoint,
  type CssElementRule,
  discoverBreakpoints,
  hasCssRule,
  importedCss,
  maxWidthQuery,
  type MediaStyleEdit,
  openingTagAt,
  parseCssBreakpoints,
  parseMediaStyles,
  projectCssFiles,
} from "@inspa/agents";

/**
 * The rule that styles the element at `at`: the first of its classes with a `.class` rule,
 * looked for in the stylesheets its file imports, then in every stylesheet of the project.
 * Null when there is none, or when the file cannot be read.
 *
 * `at` is a location `resolveSource` resolved (#1593): this never parses a location a client
 * sent, nor reads the element's file itself. The text it looks in is `at.code`, the one text
 * the location was checked against (in a plugin-free session: against the selection token).
 */
export function findElementRule(root: string, at: ResolvedSource): CssElementRule | null {
  const file = at.file;
  let source: string;
  try {
    source = at.code;
  } catch {
    return null;
  }
  const tag = openingTagAt(source, at.line, at.column ?? 1);
  const classes = tag ? classNamesOf(tag) : [];
  if (!classes.length) return null;
  const first = importedCss(source, file);
  const files = [...first, ...projectCssFiles(root).filter((f) => !first.includes(f))];
  const sheets = new Map<string, string>();
  const read = (f: string) => {
    if (!sheets.has(f)) {
      try {
        sheets.set(f, readFileSync(path.join(root, f), "utf8"));
      } catch {
        sheets.set(f, "");
      }
    }
    return sheets.get(f)!;
  };
  for (const f of files) {
    for (const c of classes) if (hasCssRule(read(f), `.${c}`)) return { selector: `.${c}`, file: f };
  }
  return null;
}
