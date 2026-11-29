import { isAbsolute, relative, resolve, sep } from "node:path";

/** True if `abs` is `root` itself or inside it. Both must be absolute. */
export function isInside(root: string, abs: string): boolean {
  const rel = relative(resolve(root), resolve(abs));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Resolve `file` (relative to `cwd`, or absolute) and make sure it stays inside
 * `cwd`. Returns the absolute path and the cwd-relative path with forward slashes.
 */
export function resolveInside(cwd: string, file: string): { abs: string; rel: string } {
  const abs = resolve(cwd, file);
  if (!isInside(cwd, abs)) {
    throw new Error(`Refusing to touch ${JSON.stringify(file)}: it is outside the project ${cwd}`);
  }
  return { abs, rel: relative(resolve(cwd), abs).split(sep).join("/") };
}
