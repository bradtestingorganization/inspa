/**
 * Link to screen (#437): make an element navigate to another screen (another prototype at
 * `/__inspa/proto/<slug>`, or any route). No agent: a deterministic splice of the source.
 *
 * - An `<a>` (or any element that already has `href`) gets its `href` set.
 * - A router link (`<Link>` / `<NavLink>`, or anything with a `to` prop) gets its `to` set.
 * - Anything else is wrapped in `<a href="…">…</a>`, a real link the app's router (or the
 *   browser) follows; inside the hidden prototype route it goes to the other prototype page.
 *
 * At handoff, links to promoted prototypes are rewritten to their real routes ({@link promotePrototypeSource}).
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { buildFileDiff, type FileDiff } from "./diff.js";
import { findJsxElement } from "./text.js";
import { PropEditError, readJsxProps, rewriteJsxProp } from "./props.js";
import { assertInDesignerScope } from "../designer-scope.js";
import { commitSource, readResolved, resolveSource } from "../source-resolve.js";

export interface LinkEditResult {
  file: string;
  src: string;
  /** The element's tag, e.g. `h1` or `Button`. */
  tag: string;
  href: string;
  /** How it was linked: `href` / `to` set on the element, or the element `wrapped` in an `<a>`. */
  how: "href" | "to" | "wrapped";
  diff: FileDiff;
}

function scriptKind(file: string): ts.ScriptKind {
  if (/\.tsx$/i.test(file)) return ts.ScriptKind.TSX;
  if (/\.ts$/i.test(file)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JSX;
}

/** An href the link edit writes: a root-relative path (no protocol, no quotes or braces). */
export function validLinkHref(href: unknown): href is string {
  return typeof href === "string" && /^\/[A-Za-z0-9\-._~/:?=&#%]*$/.test(href) && !href.startsWith("//");
}

/** The new file contents with the element at `line:column` linking to `href`. Throws `PropEditError`. */
export function linkJsxElement(code: string, file: string, line: number, column: number, href: string): { code: string; tag: string; how: LinkEditResult["how"] } {
  if (!validLinkHref(href)) throw new PropEditError("invalid", `"${href}" isn't a page path like /billing.`);
  const info = readJsxProps(code, file, line, column);
  const has = (n: string) => info.props.some((p) => p.name === n);
  const tag = info.tag;
  if (tag === "a" || has("href")) {
    return { code: rewriteJsxProp(code, file, line, column, "href", { kind: "string", value: href }), tag, how: "href" };
  }
  if (/^(?:\w+\.)?(?:Link|NavLink)$/.test(tag) || has("to")) {
    return { code: rewriteJsxProp(code, file, line, column, "to", { kind: "string", value: href }), tag, how: "to" };
  }
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
  const el = findJsxElement(sf, line, column);
  if (!el) throw new PropEditError("not-found", `No JSX element starts at ${file}:${line}:${column}; reload the app and try again.`);
  const start = el.getStart(sf);
  const end = el.end;
  // A JSX element that is a whole expression (`return <x/>`, `cond && <x/>`) is still one element when wrapped.
  return { code: `${code.slice(0, start)}<a href=${JSON.stringify(href)}>${code.slice(start, end)}</a>${code.slice(end)}`, tag, how: "wrapped" };
}

/** Link element `src` (`file:line:col`) to `href` on disk. */
export async function linkElement(root: string, opts: { src: string; href: string }): Promise<LinkEditResult> {
  const loc = resolveSource(root, opts.src);
  const abs = loc.abs;
  const before = await readResolved(loc);
  const next = linkJsxElement(before, loc.file, loc.line, loc.column ?? 1, opts.href);
  assertInDesignerScope(root, [abs]);
  commitSource(loc, next.code);
  const dir = await mkdtemp(join(tmpdir(), "inspa-link-diff-"));
  let diff: FileDiff;
  try {
    diff = await buildFileDiff(dir, loc.file, Buffer.from(before), Buffer.from(next.code));
  } catch {
    diff = { file: loc.file, status: "modified", diff: "", added: 0, removed: 0 };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  return { file: loc.file, src: opts.src, tag: next.tag, href: opts.href, how: next.how, diff };
}
