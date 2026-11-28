// The product was called Inplace until #1641; it is called Inspa since #1674. This file is the one
// place that still names the old spelling on purpose (tools/rename-product.mjs leaves the Inplace names
// alone): the fallbacks for state that already exists in the wild, kept for one release.
//
// applyLegacyEnv is the one env helper. cloud/src/legacy-names.ts and
// packages/vite-plugin/src/legacy-env.ts hold byte-identical copies of it (those packages do not
// depend on @inspa/core); legacy-names.test.ts fails if a copy drifts.

import { existsSync } from "node:fs";
import { join } from "node:path";

/** The old product name, lower case. */
export const LEGACY_NAME = "inplace";

// ---- applyLegacyEnv: copied verbatim to cloud and packages/vite-plugin ----
const OLD_ENV_PREFIX = "INPLACE_";
const NEW_ENV_PREFIX = "INSPA_";
let warnedEnv = false;

/**
 * Read `INSPA_X` first and fall back to `INPLACE_X`: every `INPLACE_X` that is set while `INSPA_X`
 * is not is copied to `INSPA_X` in `vars` (the environment), so code that reads `INSPA_X` sees it, and child
 * processes inherit both. Warns once per process, naming the old variables. Returns the names copied.
 */
export function applyLegacyEnv(
  vars: Record<string, string | undefined> = process.env,
  warn: (message: string) => void = (m) => process.stderr.write(m),
): string[] {
  const copied: string[] = [];
  for (const key of Object.keys(vars)) {
    if (!key.startsWith(OLD_ENV_PREFIX)) continue;
    const next = NEW_ENV_PREFIX + key.slice(OLD_ENV_PREFIX.length);
    if (vars[next] !== undefined || vars[key] === undefined) continue;
    vars[next] = vars[key];
    copied.push(key);
  }
  if (copied.length && !warnedEnv) {
    warnedEnv = true;
    const list = copied.sort().map((k) => `${k} -> ${NEW_ENV_PREFIX}${k.slice(OLD_ENV_PREFIX.length)}`).join(", ");
    warn(`inspa: deprecated environment variable${copied.length === 1 ? "" : "s"} (the product is now called Inspa): ${list}. The old names still work for one release; rename them.\n`);
  }
  return copied;
}
// ---- end applyLegacyEnv ----

/** For tests: let applyLegacyEnv warn again. */
export function resetLegacyEnvWarning(): void {
  warnedEnv = false;
}

/** The team config file before the rename (`inplace.config.json`; now `inspa.config.json`). */
export const LEGACY_CONFIG_FILE = "inplace.config.json";
export const CONFIG_FILE_NAME = "inspa.config.json";
let warnedConfig = false;

/**
 * The team config file in `dir`: `inspa.config.json`, else the pre-rename `inplace.config.json`
 * (read as it is, with one notice per process), else null. When both exist the new one wins.
 * Writes go to the file this returns, so a team's settings stay in one file until they rename it.
 */
export function resolveConfigFile(
  dir: string,
  warn: (message: string) => void = (m) => process.stderr.write(m),
): string | null {
  const next = join(dir, CONFIG_FILE_NAME);
  if (existsSync(next)) return next;
  const old = join(dir, LEGACY_CONFIG_FILE);
  if (!existsSync(old)) return null;
  if (!warnedConfig) {
    warnedConfig = true;
    warn(`inspa: reading ${LEGACY_CONFIG_FILE} (the product is now called Inspa); rename it to ${CONFIG_FILE_NAME} (\`git mv ${LEGACY_CONFIG_FILE} ${CONFIG_FILE_NAME}\`). The old name still works for one release.\n`);
  }
  return old;
}

/** For tests: let resolveConfigFile notice again. */
export function resetLegacyConfigNotice(): void {
  warnedConfig = false;
}

/** The project dot-folder before the rename (`.inplace/`; now `.inspa/`). */
export const LEGACY_DOT_DIR = ".inplace";
/** Git refs before the rename (`refs/inplace/...`; now `refs/inspa/...`). */
export const LEGACY_REF_PREFIX = "refs/inplace/";
/** Handoff and variant branches before the rename (`inplace/<slug>`; now `inspa/<slug>`). */
export const LEGACY_BRANCH_PREFIX = "inplace/";
/** The per-user config folder name before the rename (`~/.config/inplace`). */
export const LEGACY_CONFIG_DIR_NAME = "inplace";
/** The packages an older `init` added to a user's config. */
export const LEGACY_PACKAGES = { vitePlugin: "@inplace/vite-plugin", next: "@inplace/next" } as const;
/**
 * The product's one-day name between Inplace and Inseam (#1641 to #1674). It was never published or (inspa-rename: keep)
 * deployed, so nothing of it is read as a fallback; only developer machines have its state: the project
 * dot-folder, its git refs and the per-user settings folder, which are moved to the Inspa names once,
 * silently, by the same code that moves the Inplace ones (`LEGACY_STATE`).
 */
export const INTERIM_STATE = { dotDir: ".respa", refPrefix: "refs/respa/", configDirName: "respa" } as const; // inseam-rename: keep
/**
 * The product's three-day name between Respa and Inspa (#1674 to #1797). Like Respa it was never released
 * (npm holds only the founder's name-holding 0.0.0-stage and 0.0.1) or deployed, so it is treated the same
 * way: its on-disk state is moved silently, and nothing else of that name is read.
 */
export const INSEAM_STATE = { dotDir: ".inseam", refPrefix: "refs/inseam/", configDirName: "inseam" } as const; // inspa-rename: keep

/** Each earlier name's on-disk state, newest first (the newest state wins when two exist); `silent`: move it without a message. */
export const LEGACY_STATE = [
  { ...INSEAM_STATE, silent: true }, // inspa-rename: keep
  { ...INTERIM_STATE, silent: true },
  { dotDir: LEGACY_DOT_DIR, refPrefix: LEGACY_REF_PREFIX, configDirName: LEGACY_CONFIG_DIR_NAME, silent: false },
] as const;

/** What an older `init --agent` wrote: the MCP server name, its command, the skill and Cursor rule. */
export const LEGACY_AGENT = {
  mcpServer: "inplace",
  skillDir: ".claude/skills/inplace-ui-edit",
  cursorRule: ".cursor/rules/inplace.mdc",
} as const;
