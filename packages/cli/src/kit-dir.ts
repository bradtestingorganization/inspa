/**
 * Where inspa's bundled wireframe kit is, for the dev servers inspa starts (#713; master doc › Decisions › Wireframe
 * kit, Terms › Wireframe kit: "a component library bundled with inspa").
 *
 * A draft with no design system imports `@inspa/kit/wireframe` and `@inspa/kit/wireframe.css`. @inspa/vite-plugin
 * resolves those for drafts from `kitDir`, env `INSPA_KIT_DIR`, or `@inspa/kit` as the plugin resolves it (#653). In a
 * user's app the published plugin sits in the app's node_modules and cannot find inspa's private kit by itself, so
 * every dev server inspa spawns gets `INSPA_KIT_DIR` naming the kit's folder.
 *
 * The kit's folder is `@inspa/kit` as the CLI resolves it (the workspace), else the copy the CLI's build puts in
 * `dist/kit/` (scripts/copy-kit.mjs), which ships in the `inspa` package and in the desktop app's bundle. An
 * `INSPA_KIT_DIR` the user set themselves is kept.
 */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The env var @inspa/vite-plugin reads (its `KIT_DIR_ENV`). */
export const KIT_DIR_ENV = "INSPA_KIT_DIR";

/** The files a kit folder must hold: what drafts import (the plugin's `KIT_FILES`). */
export const KIT_FILES = ["wireframe.js", "wireframe.css"] as const;

/** The CLI's own copy of the kit: `<packages/cli>/dist/kit`, from both `src/` (tests) and `dist/` (built). */
export const SHIPPED_KIT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "dist", "kit");

/** True when `dir` holds the wireframe kit's files. */
export function isKitDir(dir: string | undefined): dir is string {
  return !!dir && KIT_FILES.every((f) => existsSync(path.join(dir, f)));
}

/** `@inspa/kit`'s folder as this package resolves it, or undefined (a packaged inspa has no @inspa/kit installed). */
function workspaceKitDir(): string | undefined {
  try {
    return path.dirname(createRequire(import.meta.url).resolve("@inspa/kit/package.json"));
  } catch {
    return undefined;
  }
}

export interface KitDirOptions {
  /** `@inspa/kit` as resolved from the CLI. Default: Node's resolution from this module. */
  workspaceKit?: () => string | undefined;
  /** The CLI's shipped copy. Default {@link SHIPPED_KIT_DIR}. */
  shippedDir?: string;
}

/** The folder of inspa's bundled wireframe kit (the one with wireframe.js and wireframe.css), or undefined. */
export function bundledKitDir(opts: KitDirOptions = {}): string | undefined {
  for (const dir of [(opts.workspaceKit ?? workspaceKitDir)(), opts.shippedDir ?? SHIPPED_KIT_DIR]) {
    if (isKitDir(dir)) return path.resolve(dir);
  }
  return undefined;
}

/**
 * The env a dev server inspa spawns gets for the kit: `{ INSPA_KIT_DIR }` when inspa has a kit and `env` does not
 * already name one (the user's own setting wins), else nothing.
 */
export function kitEnv(env: NodeJS.ProcessEnv = process.env, opts: KitDirOptions = {}): Record<string, string> {
  if (env[KIT_DIR_ENV]) return {};
  const dir = bundledKitDir(opts);
  return dir ? { [KIT_DIR_ENV]: dir } : {};
}
