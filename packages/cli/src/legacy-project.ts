/**
 * Bring state written under an earlier name across (#1641: Inplace; #1674: the one-day interim name;
 * #1797: Inseam, the three-day name before Inspa). (inspa-rename: keep)
 * It names the old spellings on purpose (the names live in core's legacy-names.ts, `LEGACY_STATE`).
 *
 * Decisions (docs/rename.md):
 *  - Env vars: `INSPA_X` first, else `INPLACE_X`, with one deprecation warning (`applyLegacyEnv`).
 *  - The per-user config folder (`~/.config/inplace`, `$XDG_CONFIG_HOME/inplace`, `%APPDATA%\inplace`)
 *    and the project's `.inplace/` folder are moved to the new name, once, with a message: everything
 *    in them (sign-in, recents, sessions, prototypes, house rules) keeps working. When both exist
 *    the new one wins and the old one is left alone, with a message.
 *  - The project's private git refs `refs/inplace/*` (session checkpoints, handoff screenshots) are
 *    copied to `refs/inspa/*` and the old refs deleted, so History and resume find old sessions.
 *  - The interim name's and Inseam's dot-folders, refs and settings folders (developer machines only, (inspa-rename: keep)
 *    `INTERIM_STATE`, `INSEAM_STATE`) go through the same moves, first and silently; nothing else of those (inspa-rename: keep)
 *    names is read.
 *  - A config an older `init` wrote (`@inplace/vite-plugin`, `@inplace/next`, `withInplace`,
 *    `<InplaceScript />`) or an older `init --agent` setup (`npx inplace mcp`, its hooks) is not
 *    rewritten: `inspa doctor` and `inspa init` name each file and the lines to change.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { homedir } from "node:os";
import { applyLegacyEnv, CONFIG_FILE_NAME, LEGACY_AGENT, LEGACY_CONFIG_FILE, LEGACY_NAME, LEGACY_PACKAGES, LEGACY_STATE } from "@inspa/core";
import { configDir } from "./cloud-auth.js";

export const DOT_DIR = ".inspa";
const REF_PREFIX = "refs/inspa/";

type Env = Record<string, string | undefined>;

/** What a migration did, one sentence each, for the terminal. Empty when there was nothing to do. */
export type MigrationNotes = string[];

/** Env fallback + the per-user config folder. Called once by the `inspa` bin, before anything else. */
export function applyLegacyUserState(
  env: Env = process.env,
  log: (message: string) => void = (m) => process.stderr.write(m),
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): MigrationNotes {
  applyLegacyEnv(env, log);
  const notes = migrateLegacyConfigDir(env, platform, home);
  for (const n of notes) log(`inspa: ${n}\n`);
  return notes;
}

/**
 * Move an earlier name's per-user config folder to the new name when only the old one exists.
 * Newest name first, so the most recent settings win when a machine has more than one.
 */
export function migrateLegacyConfigDir(env: Env, platform: NodeJS.Platform, home: string): MigrationNotes {
  if (env.INSPA_CONFIG_DIR) return []; // an explicit folder (or INPLACE_CONFIG_DIR, via applyLegacyEnv) is used as it is
  const next = configDir(env, platform, home);
  const notes: MigrationNotes = [];
  for (const g of LEGACY_STATE) {
    const old = join(dirname(next), g.configDirName);
    if (!existsSync(old) || old === next) continue;
    if (existsSync(next)) {
      if (!g.silent) notes.push(`${old} is from before the rename and was left alone; ${next} is used.`);
      continue;
    }
    try {
      renameSync(old, next);
      if (!g.silent) notes.push(`moved your settings from ${old} to ${next} (Inplace is now called Inspa).`);
    } catch (e) {
      notes.push(`could not move ${old} to ${next} (${(e as Error).message}); sign in again with \`inspa login\` if needed.`);
    }
  }
  return notes;
}

/**
 * Move a project's state from an earlier name: `.inplace/` (or the interim name's folder) -> `.inspa/`,
 * and its git refs. Newest name first. Safe to call on every start: once moved there is nothing left to do.
 */
export function migrateLegacyProject(root: string): MigrationNotes {
  const notes: MigrationNotes = [];
  const next = join(root, DOT_DIR);
  for (const g of LEGACY_STATE) {
    const old = join(root, g.dotDir);
    if (existsSync(old)) {
      if (existsSync(next)) {
        if (!g.silent) notes.push(`${g.dotDir}/ is from before the rename and was left alone; ${DOT_DIR}/ is used. Delete ${g.dotDir}/ once you no longer need it.`);
      } else {
        try {
          renameSync(old, next);
          repairWorktrees(root, join(next, "worktrees"));
          if (!g.silent) notes.push(`moved ${g.dotDir}/ to ${DOT_DIR}/ (Inplace is now called Inspa): sessions, prototypes and house rules carry over.`);
        } catch (e) {
          notes.push(`could not move ${g.dotDir}/ to ${DOT_DIR}/: ${(e as Error).message}.`);
        }
      }
    }
    const refs = moveLegacyRefs(root, g.refPrefix);
    if (refs && !g.silent) notes.push(`moved ${refs} git ref${refs === 1 ? "" : "s"} from ${g.refPrefix} to ${REF_PREFIX}.`);
  }
  rewriteLegacyPointers(join(root, DOT_DIR, "sessions"));
  return notes;
}

/**
 * Point saved sessions at the moved refs: `"ref": "refs/inplace/sessions/<id>"` (or the interim prefix)
 * -> `refs/inspa/...`. Last, so an interrupted migration is finished by the next run; `loadSession`
 * (core) also accepts either name in the meantime. Returns how many files changed.
 */
export function rewriteLegacyPointers(dir: string): number {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return 0;
  }
  let changed = 0;
  for (const n of names) {
    if (!n.endsWith(".json")) continue;
    const file = join(dir, n);
    try {
      const text = readFileSync(file, "utf8");
      let next = text;
      for (const g of LEGACY_STATE) next = next.split(`"${g.refPrefix}`).join(`"${REF_PREFIX}`);
      if (next === text) continue;
      writeFileSync(`${file}.tmp`, next);
      renameSync(`${file}.tmp`, file); // atomic: a crash leaves the old file or the new one
      changed++;
    } catch {
      /* unreadable: loadSession still resolves the old name */
    }
  }
  return changed;
}

/**
 * Variant, preview and compare worktrees live in the dot-folder; git keeps their old path. Tell git
 * where they are now (`git worktree repair`), then forget any that are gone (`git worktree prune`).
 */
function repairWorktrees(root: string, dir: string): void {
  let names: string[];
  try {
    names = readdirSync(dir).map((n) => join(dir, n));
  } catch {
    return;
  }
  const run = (args: string[]) => {
    try {
      execFileSync("git", args, { cwd: root, stdio: "ignore" });
    } catch {
      /* not a git repo, or nothing to repair */
    }
  };
  if (names.length) run(["worktree", "repair", ...names]);
  run(["worktree", "prune"]);
}

/** Copy `<from>*` (e.g. `refs/inplace/*`) to `refs/inspa/*` (unless already there) and delete the old ones. Returns how many moved. */
function moveLegacyRefs(root: string, from: string): number {
  const git = (args: string[], input?: string) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["pipe", "pipe", "ignore"], ...(input === undefined ? {} : { input }) });
  let listed: string;
  try {
    listed = git(["for-each-ref", "--format=%(objectname) %(refname)", from]);
  } catch {
    return 0; // not a git repo, or no git
  }
  const lines = listed.split("\n").filter(Boolean);
  if (!lines.length) return 0;
  const cmds: string[] = [];
  for (const line of lines) {
    const [sha, ref] = line.split(" ") as [string, string];
    const to = REF_PREFIX + ref.slice(from.length);
    cmds.push(`create ${to} ${sha}`, `delete ${ref} ${sha}`);
  }
  try {
    git(["update-ref", "--stdin"], `${cmds.join("\n")}\n`);
  } catch {
    // A new ref of the same name exists already: move the others one at a time.
    let moved = 0;
    for (const line of lines) {
      const [sha, ref] = line.split(" ") as [string, string];
      const to = REF_PREFIX + ref.slice(from.length);
      try {
        git(["update-ref", to, sha, ""]);
        git(["update-ref", "-d", ref, sha]);
        moved++;
      } catch {
        /* keep the old one */
      }
    }
    return moved;
  }
  return lines.length;
}

/** One thing an older `init` left in a project that this version does not read by itself. */
export interface LegacySetupFinding {
  file: string;
  found: string;
  fix: string;
}

const CONFIG_FILES = [
  "vite.config.ts", "vite.config.mts", "vite.config.js", "vite.config.mjs", "vite.config.cjs",
  "next.config.ts", "next.config.mts", "next.config.js", "next.config.mjs", "next.config.cjs",
  "app/layout.tsx", "app/layout.jsx", "app/layout.js", "src/app/layout.tsx", "src/app/layout.jsx", "src/app/layout.js",
  "pages/_app.tsx", "pages/_app.jsx", "pages/_app.js", "src/pages/_app.tsx", "src/pages/_app.jsx", "src/pages/_app.js",
  "package.json",
];
const AGENT_FILES = [".mcp.json", ".cursor/mcp.json", ".claude/settings.json", ".cursor/hooks.json", ".codex/hooks.json", "AGENTS.md", "CLAUDE.md"];

/**
 * What an older `init` / `init --agent` wrote into the project under the old name. Read only.
 * `inspa doctor` reports each one; `inspa init` stops before adding a second copy of the plugin.
 */
export function findLegacySetup(root: string): LegacySetupFinding[] {
  const out: LegacySetupFinding[] = [];
  const read = (rel: string) => {
    try {
      return readFileSync(join(root, rel), "utf8");
    } catch {
      return null;
    }
  };
  for (const rel of CONFIG_FILES) {
    const text = read(rel);
    if (!text) continue;
    for (const [pkg, next] of [[LEGACY_PACKAGES.vitePlugin, "@inspa/vite-plugin"], [LEGACY_PACKAGES.next, "@inspa/next"]] as const) {
      if (!text.includes(pkg)) continue;
      out.push({
        file: rel,
        found: pkg,
        fix:
          rel === "package.json"
            ? `replace the dependency ${pkg} with ${next} and reinstall`
            : `import from ${next} instead of ${pkg}` +
              (pkg === LEGACY_PACKAGES.next ? " (and `withInplace` → `withInspa`, `InplaceScript` → `InspaScript`)" : ""),
      });
    }
  }
  // The team config under its old name (#1641): read as a fallback by core's resolveConfigFile.
  if (existsSync(join(root, LEGACY_CONFIG_FILE))) {
    const both = existsSync(join(root, CONFIG_FILE_NAME));
    out.push({
      file: LEGACY_CONFIG_FILE,
      found: both ? `both ${LEGACY_CONFIG_FILE} and ${CONFIG_FILE_NAME}` : "the team config under its old name",
      fix: both
        ? `${CONFIG_FILE_NAME} is used and ${LEGACY_CONFIG_FILE} is ignored: move anything you still need into ${CONFIG_FILE_NAME}, then delete ${LEGACY_CONFIG_FILE}`
        : `it is still read for one release; rename it: \`git mv ${LEGACY_CONFIG_FILE} ${CONFIG_FILE_NAME}\``,
    });
  }
  for (const rel of AGENT_FILES) {
    const text = read(rel);
    if (!text) continue;
    // `"inplace": {...}` / `["inplace", "mcp"]` (MCP), `npx inplace hook ...` (hooks), `<!-- inplace:agent-guidance -->`.
    if (text.includes(`"${LEGACY_AGENT.mcpServer}"`) || text.includes(`${LEGACY_NAME} hook`) || text.includes(`<!-- ${LEGACY_NAME}:`)) {
      out.push({ file: rel, found: `the ${basename(rel)} entries for \`${LEGACY_NAME}\``, fix: "delete them, then run `inspa init --agent <claude|cursor|codex>` to write the new ones" });
    }
  }
  for (const rel of [LEGACY_AGENT.skillDir, LEGACY_AGENT.cursorRule]) {
    if (existsSync(join(root, rel))) out.push({ file: rel, found: rel, fix: "delete it; `inspa init --agent` writes the new one" });
  }
  return out;
}

/** The findings as terminal text: one line each. */
export function describeLegacySetup(findings: readonly LegacySetupFinding[]): string {
  if (!findings.length) return "";
  return (
    `This project was set up before Inplace was renamed Inspa. Update:\n` +
    findings.map((f) => `  - ${f.file}: ${f.found}: ${f.fix}`).join("\n") +
    "\n"
  );
}
