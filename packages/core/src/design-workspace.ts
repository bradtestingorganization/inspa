/**
 * The design workspace (#27): `<project>/inspa/`, committed with the project and never built into
 * the app. It is the committed half of inspa's per-project state; `.inspa/` (`scratch.ts`) stays the
 * git-ignored half for caches, worktrees, screenshots and the lock.
 *
 * ```
 * inspa/
 *   README.md        what the folder is, written once on first use (never overwritten)
 *   canvas.json      the canvas layout, readable JSON
 *   rules.md         house rules (`rules.ts`; `.inspa/rules.md` is still read as a fallback)
 *   drafts/<name>/   real code that imports the app's tokens and components
 *     intent.md      what was asked, the takes, what was picked and why, references, proposed tokens
 *     shots/         a screenshot per take
 * ```
 *
 * The format is written down in `docs/drafts.md`. This module only finds and creates the folder and
 * names its parts; readers and writers of each file live with their feature.
 */
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

/** The design workspace folder, relative to the project root. */
export const DESIGN_DIR = "inspa";
/** Files and folders inside {@link DESIGN_DIR}. */
export const DESIGN_README_FILE = "README.md";
export const DESIGN_CANVAS_FILE = "canvas.json";
export const DESIGN_RULES_FILE = "rules.md";
export const DESIGN_DRAFTS_DIR = "drafts";
/** Files and folders inside one draft, `inspa/drafts/<name>/`. */
export const DRAFT_INTENT_FILE = "intent.md";
export const DRAFT_SHOTS_DIR = "shots";

/** Written to `inspa/README.md` the first time inspa uses the folder, so whoever finds it in the repo knows what it is. */
export const DESIGN_README = `# inspa

This folder is the project's design workspace, kept by inspa.
Commit it: it is how teammates, reviewers and agents see the same canvas and drafts.
Nothing in it is built into the app, and the app never imports from it.

- \`canvas.json\`: the canvas layout (screens, sections, notes), readable JSON.
- \`rules.md\`: house rules, plain Markdown. Every agent edit reads them, and a line like
  "- Allow \`2px\` for optical nudges" tells the design check not to flag that value.
- \`drafts/<name>/\`: drafts. Real code that imports the app's own tokens and components, shown by
  inspa on the canvas without a route. Each has an \`intent.md\` (what was asked, the takes, what was
  picked and why) and \`shots/\` (a screenshot per take).

Caches, worktrees and locks live in \`.inspa/\`, which inspa keeps out of git.
`;

/** Draft folder names: lower-case letters, digits and hyphens (not first or last), at most 64 characters. Same as prototype slugs. */
const DRAFT_NAME = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

/** True when `name` can name a draft folder (`inspa/drafts/<name>/`). */
export function isDraftName(name: unknown): name is string {
  return typeof name === "string" && DRAFT_NAME.test(name);
}

/** `<root>/inspa`, whether or not it exists. */
export function designWorkspaceDir(root: string): string {
  return path.join(path.resolve(root), DESIGN_DIR);
}

/** `<root>/inspa/drafts/<name>`. Throws on a name that {@link isDraftName} refuses, so a name can never leave the folder. */
export function draftDir(root: string, name: string): string {
  if (!isDraftName(name)) throw new Error(`Not a draft name: ${JSON.stringify(name)} (use lower-case letters, digits and hyphens)`);
  return path.join(designWorkspaceDir(root), DESIGN_DRAFTS_DIR, name);
}

/** `inspa/drafts`, relative to the project root and with `/` separators, as git and the dev routes name it. */
export const DRAFTS_PATH = `${DESIGN_DIR}/${DESIGN_DRAFTS_DIR}`;
/** The first take of a draft. A prototype screen (+ New screen) is a one-take draft, so its code is this file. */
export const DRAFT_FIRST_TAKE = "A.tsx";

/**
 * A prototype screen's file (#28): `inspa/drafts/<slug>/A.tsx`, root-relative. The slug is the
 * draft name and the hidden route's last segment (`/__inspa/proto/<slug>`). Throws on a bad slug.
 */
export function screenDraftFile(slug: string): string {
  if (!isDraftName(slug)) throw new Error(`Not a draft name: ${JSON.stringify(slug)} (use lower-case letters, digits and hyphens)`);
  return `${DRAFTS_PATH}/${slug}/${DRAFT_FIRST_TAKE}`;
}

/**
 * The draft folder name of component proposal `name` (PascalCase): kebab case, so `StatCardDense`
 * is `stat-card-dense` (the master doc's example) and `HTMLBox` is `html-box`. Undefined when
 * `name` is not a PascalCase identifier or the result is not a draft name (over 64 characters).
 * Two names can share a folder (`HtmlBox`, `HTMLBox`); the sidecar says whose it is.
 */
export function proposalDraftName(name: string): string | undefined {
  if (typeof name !== "string" || !/^[A-Z][A-Za-z0-9]*$/.test(name)) return undefined;
  const kebab = name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1-$2")
    .toLowerCase();
  return isDraftName(kebab) ? kebab : undefined;
}

/**
 * A component proposal's files (#28), root-relative: `inspa/drafts/<kebab>/<Name>.tsx` (the
 * component) and `<Name>.json` beside it (where it came from). Throws when `name` has no draft
 * folder ({@link proposalDraftName}).
 */
export function proposalDraftFiles(name: string): { dir: string; file: string; meta: string } {
  const folder = proposalDraftName(name);
  if (!folder) throw new Error(`Not a proposal name with a draft folder: ${JSON.stringify(name)}`);
  const dir = `${DRAFTS_PATH}/${folder}`;
  return { dir, file: `${dir}/${name}.tsx`, meta: `${dir}/${name}.json` };
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** The project's design workspace folder when it exists, else undefined. Never creates anything. */
export function findDesignWorkspace(root: string): string | undefined {
  const dir = designWorkspaceDir(root);
  return isDir(dir) ? dir : undefined;
}

/**
 * Create `<root>/inspa/` and `inspa/drafts/` if needed, and write `inspa/README.md` when there is
 * none. An existing README (the team's own, or one they edited) is never overwritten. Returns the
 * folder. Throws when `inspa` exists and is not a folder.
 */
export function ensureDesignWorkspace(root: string): string {
  const dir = designWorkspaceDir(root);
  try {
    mkdirSync(path.join(dir, DESIGN_DRAFTS_DIR), { recursive: true });
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "EEXIST" || code === "ENOTDIR") {
      throw new Error(`${path.join(root, DESIGN_DIR)} exists and is not a folder; inspa keeps its design workspace there`, { cause: e });
    }
    throw e;
  }
  try {
    writeFileSync(path.join(dir, DESIGN_README_FILE), DESIGN_README, { encoding: "utf8", flag: "wx" });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  return dir;
}
