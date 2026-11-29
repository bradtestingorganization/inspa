/**
 * The wireframe kit in drafts (#653; master doc › Decisions › Wireframe kit, Terms › Wireframe kit: "a component
 * library bundled with inspa"). A draft with no design system imports `@inspa/kit/wireframe` and
 * `@inspa/kit/wireframe.css` (packages/cli's `WIREFRAME_IMPORT`), but the user's app does not depend on @inspa/kit, so
 * the plugin resolves those two specifiers, for modules in `inspa/drafts/` only, to inspa's own copy of the kit.
 *
 * The kit's `wireframe.js` is plain ESM that imports `react`. Resolved next to the kit it could find a second React (or
 * none, in a bundle that ships no React), so its React imports are resolved as if the app's root imported them: one
 * React instance, the app's.
 *
 * Where the kit is: `options.kitDir`, else env `INSPA_KIT_DIR` (what a packaged inspa sets for the dev server it
 * starts), else `@inspa/kit` as this package resolves it (the workspace). The plugin cannot depend on @inspa/kit: the
 * kit is private and the plugin is published (test/published-deps.test.ts).
 */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { normalizePath } from "vite";
import { DRAFTS_DIR } from "./prototype.js";

/** The kit's entry file for each specifier a draft may import. */
export const KIT_FILES: Readonly<Record<string, string>> = {
  "@inspa/kit/wireframe": "wireframe.js",
  "@inspa/kit/wireframe.css": "wireframe.css",
};

/** Env var naming the folder of inspa's bundled @inspa/kit (the one with `wireframe.js`). */
export const KIT_DIR_ENV = "INSPA_KIT_DIR";

/** True when `dir` holds the wireframe kit's files. */
function isKitDir(dir: string | undefined): dir is string {
  return !!dir && Object.values(KIT_FILES).every((f) => existsSync(path.join(dir, f)));
}

/**
 * The folder of the bundled @inspa/kit, or undefined when there is none: `explicit` (the plugin's `kitDir` option),
 * else `env.INSPA_KIT_DIR`, else `@inspa/kit` as resolved from this package.
 */
export function findKitDir(explicit?: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  for (const dir of [explicit, env[KIT_DIR_ENV]]) if (dir) return isKitDir(path.resolve(dir)) ? path.resolve(dir) : undefined;
  try {
    const dir = path.dirname(createRequire(import.meta.url).resolve("@inspa/kit/package.json"));
    return isKitDir(dir) ? dir : undefined;
  } catch {
    return undefined;
  }
}

/** The importer's file (no `?query`), POSIX-style. */
const fileOf = (importer: string) => normalizePath(importer.split("?")[0]!);

/** True when `importer` is a module in the project's drafts folder (`<root>/inspa/drafts/...`). */
export function isDraftModule(importer: string | undefined, root: string): boolean {
  if (!importer || importer.startsWith("\0")) return false;
  const file = fileOf(importer);
  const drafts = `${normalizePath(root).replace(/\/$/, "")}/${DRAFTS_DIR}/`;
  // Vite gives an importer as an absolute file, or root-relative (`/inspa/drafts/...`) before it is resolved.
  return file.startsWith(drafts) || file.startsWith(`/${DRAFTS_DIR}/`);
}

/** True when `importer` is one of the kit's own files (in `kitDir`). */
export function isKitModule(importer: string | undefined, kitDir: string): boolean {
  if (!importer || importer.startsWith("\0")) return false;
  return fileOf(importer).startsWith(`${normalizePath(kitDir).replace(/\/$/, "")}/`);
}

/** `react`, `react/jsx-runtime`, `react-dom`, `react-dom/client` ...: the imports that must be the app's own copy. */
export const REACT_IMPORT = /^react(?:-dom)?(?:\/|$)/;

/** The plain sentence a draft shows when it imports the kit and inspa has none to give it. */
export function kitMissingMessage(specifier: string): string {
  return (
    `[inspa] ${specifier} is inspa's wireframe kit, but this inspa has no copy of it to serve drafts with. ` +
    `Set ${KIT_DIR_ENV} to the folder of @inspa/kit (the one with wireframe.js), or pass kitDir to the inspa() plugin.`
  );
}
