/** Source locations stamped onto JSX elements by the Vite plugin. */

/** A source location stamped onto a JSX element by the Vite plugin. */
export interface SourceLocation {
  /** File path relative to the project root, using forward slashes. */
  file: string;
  /** 1-based line number. */
  line: number;
  /** 1-based column number (optional). */
  column?: number;
  /** Name of the component that renders the element, if known. */
  component?: string;
  /**
   * Set where the location was read at run time and proven (#1422, source-resolve.ts): the identity
   * of the file's text it was proven against. A run that works on a copy of the project (an option's
   * worktree, a preview branch) is only started if the copy has this text.
   */
  rev?: string;
}

/** Format a source location as a label like `<InvoiceTable> src/billing/InvoiceTable.tsx:42`. */
export function formatSourceLabel(loc: SourceLocation): string {
  if (!loc.file) throw new Error("SourceLocation.file is required");
  if (!Number.isInteger(loc.line) || loc.line < 1) {
    throw new Error(`SourceLocation.line must be a positive integer, got ${loc.line}`);
  }
  const file = loc.file.replace(/\\/g, "/");
  const pos = loc.column ? `${file}:${loc.line}:${loc.column}` : `${file}:${loc.line}`;
  return loc.component ? `<${loc.component}> ${pos}` : pos;
}

/** Parse a `file:line[:column]` string back into a SourceLocation. */
export function parseSourceLocation(value: string): SourceLocation {
  const match = /^(.+?):(\d+)(?::(\d+))?$/.exec(value.trim());
  if (!match || !match[1] || !match[2]) {
    throw new Error(`Not a source location: ${JSON.stringify(value)}`);
  }
  const loc: SourceLocation = { file: match[1].replace(/\\/g, "/"), line: Number(match[2]) };
  if (match[3]) loc.column = Number(match[3]);
  return loc;
}
