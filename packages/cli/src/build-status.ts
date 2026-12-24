/**
 * Build broken (FR-8, #442; master doc › E04 Frames › FR-8: "Every frame dims to 40% and one banner explains (SF-6)"):
 * the project's build status read from what the dev server tells the page on its hot-reload socket. One status for
 * the project, never one per frame; ./frame-status.ts publishes it as `project.build.changed` when it changes.
 *
 * {@link buildStatusOf} reads one message (JSON, as the proxy's tap hands it over, ./proxy/app-signals.ts) and says
 * what it means for the build: broken (with the error and, when the dev server said, its file and line), fixed, or
 * null for a message that is not about the build.
 *
 * - **Vite** (`vite-hmr`, the shapes of vite/dist/client/client.mjs and the server's `prepareError`):
 *   `{ type: "error", err: { message, stack, id?, frame?, plugin?, loc?: { file?, line, column } } }` is broken;
 *   `{ type: "update" }` and `{ type: "full-reload" }` (not the `ifFallback` one) are what clears Vite's own error
 *   overlay, so they mean fixed. `loc.column` is 0-based (Rollup, esbuild); the source's column is 1-based.
 * - **Next** (webpack, `/_next/webpack-hmr`): `{ action: "built" | "sync", errors: [...] }` (`type` in Next 16) is broken when `errors`
 *   has any (a string, or webpack's stats error `{ message, moduleName?, loc? }`) and fixed when it is empty.
 *   `building` and the rest are not about the result. webpack-hot-middleware's `/__webpack_hmr` events are read the
 *   same way (the proxy hands them over as `via: "next"`, #950). Turbopack sends the same `built` and `sync`, its
 *   errors `{ message, details? }` with the message `./app/page.tsx:3:1\n<title>…` (Next's `formatIssue`), read the
 *   same way; its `turbopack-message`s are code updates, not build results.
 * - **webpack-dev-server** (`/ws`): `{ type: "errors", data: [...] }` is broken, `{ type: "ok" | "warnings" }` fixed.
 *
 * File and line: the error's own location when it has one, else the first `path:line[:column]` in its text that is
 * inside the project. A path outside the project (a dependency) gives no source; the message still goes.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { FRAME_ERROR_MESSAGE_MAX, type FrameSource, type ProjectBuildStatus } from "@inspa/protocol";
import type { HmrKind } from "./proxy/app-signals.js";

/** `src/App.tsx:12:5`, `/abs/app/page.tsx:3`, `./app/page.tsx:3:1` in an error's text. */
const PATH_LINE = /((?:[A-Za-z]:)?[\w@.~/\\-]*[\w-]\.(?:[cm]?[jt]sx?|css|scss|sass|less|vue|svelte|astro|mdx?|json|html)):(\d+)(?::(\d+))?/;
/** A module path on its own line: `./app/page.tsx` (Next prints the module first). */
const MODULE_LINE = /^\.{1,2}\/[^\s:]+\.(?:[cm]?[jt]sx?|css|scss|sass|less|mdx?)\b/m;
/** `(3:1)` or `3:1-5` after a module path. */
const LINE_COL = /\(?(\d+):(\d+)(?:-\d+)?\)?/;

const clean = (s: string) => stripVTControlCharacters(s);
const cut = (s: string) => (s.length > FRAME_ERROR_MESSAGE_MAX ? `${s.slice(0, FRAME_ERROR_MESSAGE_MAX - 1)}…` : s);

/**
 * `file` as a root-relative POSIX path (`src/App.tsx`), or null when it is outside `root` or a dependency. Accepts an
 * absolute path, a `./`-relative one, a Vite URL path of the project (`/src/App.tsx`) and a query (`?v=1`).
 */
export function projectFile(file: string, root: string): string | null {
  let f = file.split("?")[0]!.replace(/\\/g, "/").trim();
  if (!f) return null;
  const base = path.resolve(root).replace(/\\/g, "/").replace(/\/$/, "");
  if (f.startsWith(`${base}/`)) f = f.slice(base.length + 1);
  else if (f.startsWith("./")) f = f.slice(2);
  else if (/^[A-Za-z]:\//.test(f) || f.startsWith("//") || f.startsWith("/@")) return null;
  else if (f.startsWith("/")) {
    // An absolute path outside the project, or a URL path of a dev server that serves the project at `/`
    // (`/src/App.tsx`): only the second is a file of the project.
    const rel = f.slice(1);
    if (!existsSync(path.join(root, rel))) return null;
    f = rel;
  }
  f = path.posix.normalize(f);
  if (!f || f.startsWith("../") || f === ".." || f.startsWith("/") || /(^|\/)node_modules\//.test(f)) return null;
  return f;
}

const line = (n: unknown): number | undefined =>
  typeof n === "number" && Number.isInteger(n) && n >= 1 ? n : typeof n === "string" && /^\d+$/.test(n) && Number(n) >= 1 ? Number(n) : undefined;

function source(file: string | null, ln: number | undefined, column: number | undefined): FrameSource | undefined {
  if (!file || ln === undefined) return undefined;
  return column !== undefined && column >= 1 ? { file, line: ln, column } : { file, line: ln };
}

/** The first `path:line[:col]` of the project in `text`. */
function sourceInText(text: string, root: string): FrameSource | undefined {
  const re = new RegExp(PATH_LINE.source, "g");
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const s = source(projectFile(m[1]!, root), line(Number(m[2])), m[3] ? Number(m[3]) : undefined);
    if (s) return s;
  }
  const mod = MODULE_LINE.exec(text);
  if (mod) {
    const rest = text.slice(mod.index + mod[0].length, mod.index + mod[0].length + 200);
    const at = LINE_COL.exec(rest);
    const s = source(projectFile(mod[0], root), at ? line(Number(at[1])) : undefined, at ? Number(at[2]) : undefined);
    if (s) return s;
  }
  return undefined;
}

function broken(message: string, src: FrameSource | undefined): ProjectBuildStatus {
  const text = cut(clean(message).trim() || "The build failed");
  return src ? { ok: false, message: text, source: src } : { ok: false, message: text };
}

const record = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

function viteStatus(msg: Record<string, unknown>, root: string): ProjectBuildStatus | null {
  if (msg.type === "update") return { ok: true };
  if (msg.type === "full-reload") return msg.ifFallback ? null : { ok: true };
  if (msg.type !== "error") return null;
  const err = record(msg.err) ?? {};
  const message = typeof err.message === "string" ? err.message : "The build failed";
  const loc = record(err.loc);
  const file = typeof loc?.file === "string" ? loc.file : typeof err.id === "string" ? err.id : null;
  const col = typeof loc?.column === "number" && loc.column >= 0 ? loc.column + 1 : undefined;
  const at = source(file ? projectFile(file, root) : null, line(loc?.line), col);
  const frame = typeof err.frame === "string" ? err.frame : "";
  return broken(message, at ?? sourceInText(`${message}\n${frame}`, root));
}

/** One webpack/Next error (a formatted string, or a stats error object) → its text and where. */
function webpackError(e: unknown, root: string): { text: string; at: FrameSource | undefined } {
  if (typeof e === "string") return { text: e, at: sourceInText(clean(e), root) };
  const o = record(e) ?? {};
  const text = typeof o.message === "string" ? o.message : (JSON.stringify(e) ?? "The build failed");
  const name = typeof o.moduleName === "string" ? o.moduleName : typeof o.file === "string" ? o.file : null;
  const loc = typeof o.loc === "string" ? LINE_COL.exec(o.loc) : null;
  const at = source(name ? projectFile(name, root) : null, loc ? line(Number(loc[1])) : undefined, loc ? Number(loc[2]) : undefined);
  const where = name && !at ? `${name}\n` : "";
  return { text: `${where}${text}`, at: at ?? sourceInText(clean(`${where}${text}`), root) };
}

function webpackErrors(errors: unknown[], root: string): ProjectBuildStatus {
  const first = webpackError(errors[0], root);
  return broken(first.text, first.at);
}

function nextStatus(msg: Record<string, unknown>, root: string): ProjectBuildStatus | null {
  // Next 16 names it `type`, as the others do.
  const what = msg.action ?? msg.type;
  if (what !== "built" && what !== "sync") return null;
  const errors = Array.isArray(msg.errors) ? msg.errors : [];
  return errors.length ? webpackErrors(errors, root) : { ok: true };
}

function webpackDevServerStatus(msg: Record<string, unknown>, root: string): ProjectBuildStatus | null {
  if (msg.type === "ok" || msg.type === "still-ok" || msg.type === "warnings") return { ok: true };
  if (msg.type !== "errors") return null;
  const errors = Array.isArray(msg.data) ? msg.data : [];
  return errors.length ? webpackErrors(errors, root) : null;
}

/** What one hot-reload message says about the build, or null when it says nothing about it. */
export function buildStatusOf(via: HmrKind, message: unknown, root: string): ProjectBuildStatus | null {
  const msg = record(message);
  if (!msg) return null;
  if (via === "vite") return viteStatus(msg, root);
  if (via === "next") return nextStatus(msg, root);
  return webpackDevServerStatus(msg, root);
}
