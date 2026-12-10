/**
 * Home's Drafts (#1182; master doc › C02 Home "Drafts · no repo", Terms › Draft): every draft on this computer.
 *
 * A draft is its own folder under the projects folder (`~/Inspa/<name>`, `projectsRoot()`) with no repo: a folder
 * with no git, or local git with no remote (the rule #1150 / PR #1176 set for `/api/draft-scene`). A folder whose git
 * has a remote is a repo project and is never listed here.
 *
 * For each draft Home shows its frame count (the top-level frames in `inspa/canvas.json`, #1150's canvas document;
 * a missing or unreadable document counts 0), when it was last opened, and its context count
 * (`<draft>/inspa/context/`, {@link draftContextDir}).
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { draftContextDir, listContextIn } from "./context-store.js";
import { projectsRoot } from "./launcher/clone.js";

/** The canvas document, relative to a draft's folder (core `draft-scene.ts` `CANVAS_DOC_PATH`). */
const CANVAS_DOC = path.join("inspa", "canvas.json");

export interface DraftListing {
  /** The draft's folder name under the projects folder; the key `?draft=` and Home's `draft:` items use. */
  id: string;
  name: string;
  /** The draft's folder. */
  path: string;
  /** ISO time the draft was last opened or saved. */
  lastOpened: string;
  /** Top-level frames in its canvas document. */
  frames: number;
  /** What is in its `inspa/context/`. */
  context: number;
}

/** True when `dir` has git with at least one remote, so it is a repo project, not a draft. */
function hasRemote(dir: string): boolean {
  if (!existsSync(path.join(dir, ".git"))) return false;
  try {
    return execFileSync("git", ["remote"], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() !== "";
  } catch {
    // Git that can't answer is no repo we can push to: still a draft.
    return false;
  }
}

/** Top-level frames in the canvas document; a missing or corrupt one counts 0, never a crash. */
export function frameCount(dir: string): number {
  try {
    const doc: unknown = JSON.parse(readFileSync(path.join(dir, CANVAS_DOC), "utf8"));
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) return 0;
    const frames = (doc as { frames?: unknown }).frames;
    return frames && typeof frames === "object" && !Array.isArray(frames) ? Object.keys(frames).length : 0;
  } catch {
    return 0;
  }
}

function lastOpened(dir: string): string {
  const times = [dir, path.join(dir, "inspa"), path.join(dir, CANVAS_DOC), path.join(dir, ".inspa")].map((p) => {
    try {
      return statSync(p).mtimeMs;
    } catch {
      return 0;
    }
  });
  return new Date(Math.max(...times)).toISOString();
}

/** Every draft under `root` (default the projects folder), most recently opened first. */
export function listDrafts(root: string = projectsRoot()): DraftListing[] {
  let names: string[];
  try {
    names = readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith("."))
      .map((d) => d.name);
  } catch {
    return [];
  }
  return names
    .map((id) => path.join(root, id))
    .filter((dir) => !hasRemote(dir))
    .map((dir) => {
      const id = path.basename(dir);
      return {
        id,
        name: id,
        path: dir,
        lastOpened: lastOpened(dir),
        frames: frameCount(dir),
        context: listContextIn(draftContextDir(root, id)).length,
      };
    })
    .sort((a, b) => b.lastOpened.localeCompare(a.lastOpened) || a.id.localeCompare(b.id));
}

/** The listed draft with this id, or undefined: `?draft=` only ever names a folder from the listing. */
export function findDraft(id: string, root: string = projectsRoot()): DraftListing | undefined {
  return listDrafts(root).find((d) => d.id === id);
}
