/**
 * Host leaves (#198, master doc › AG-Runtime "When things go wrong" › Host leaves, "Agent crashes"): a guest run the
 * host's leaving stopped keeps the work it had done on its ref, and the host's files go back to how they were.
 *
 * `keepStoppedWork` commits the files the stopped run changed, as they are on disk now, on top of the commit the run
 * started from (`base`) and points the run's ref at it. Nothing else is touched: HEAD, the index and the session stay
 * as they were (a temporary index builds the commit). The commit is Inspa's, never the host's git identity; its
 * message names the guest and the agent.
 *
 * With `restore`, each of those files is then put back as it was in `base`, but only while it still holds what was
 * committed: a file someone changed again since is left alone (and listed in `kept`).
 */
import { execFile } from "node:child_process";
import { mkdtemp, rm, unlink, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Inspa's own identity for the commit: a guest's work is never committed as the host. */
const IDENTITY = {
  GIT_AUTHOR_NAME: "Inspa",
  GIT_AUTHOR_EMAIL: "inspa@localhost",
  GIT_COMMITTER_NAME: "Inspa",
  GIT_COMMITTER_EMAIL: "inspa@localhost",
};

const git = async (cwd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> =>
  (await run("git", args, { cwd, maxBuffer: 64 * 1024 * 1024, ...(env ? { env } : {}) })).stdout.trim();

/** The blob `rev` holds at root-relative `file`, or null when it has none. */
async function blobOf(root: string, rev: string, file: string): Promise<string | null> {
  try {
    return await git(root, ["rev-parse", "--verify", "--quiet", `${rev}:./${file}`]);
  } catch {
    return null;
  }
}

/** The blob the file on disk would be, or null when there is no file. */
async function diskBlob(root: string, file: string): Promise<string | null> {
  try {
    return await git(root, ["hash-object", "--", file]);
  } catch {
    return null;
  }
}

export interface StoppedWork {
  /** The ref to point at the commit (`refs/inspa/runs/guest-<id>`). */
  ref: string;
  /** The commit the run started from. */
  base: string;
  /** Root-relative files the run changed (added, changed or deleted). */
  files: string[];
  /** For the commit message. */
  person: string;
  agent?: string;
  /** Put the files back as they were in `base` once committed. */
  restore: boolean;
}

/** Commit a stopped run's files on its ref (see the header). Returns the commit, and which files went back. */
export async function keepStoppedWork(root: string, w: StoppedWork): Promise<{ sha: string; restored: string[]; kept: string[] }> {
  if (!w.files.length) {
    // Stopped before it wrote anything: the ref is the commit it started from.
    await git(root, ["update-ref", w.ref, w.base]);
    return { sha: w.base, restored: [], kept: [] };
  }
  const dir = await mkdtemp(join(tmpdir(), "inspa-guest-stop-"));
  const env = { ...process.env, ...IDENTITY, GIT_INDEX_FILE: join(dir, "index") };
  let sha: string;
  try {
    await git(root, ["read-tree", w.base], env);
    if (w.files.length) await git(root, ["update-index", "--add", "--remove", "--", ...w.files], env);
    const tree = await git(root, ["write-tree"], env);
    const by = w.agent ? `${w.person} with ${w.agent}` : w.person;
    sha = await git(root, ["commit-tree", tree, "-p", w.base, "-m", `inspa guest run stopped: the host left\n\nGuest: ${by}`], env);
    await git(root, ["update-ref", w.ref, sha], env);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  const restored: string[] = [];
  const kept: string[] = [];
  if (!w.restore) return { sha, restored, kept: [...w.files] };
  for (const f of w.files) {
    try {
      // Someone changed it again since the commit: theirs stays.
      if ((await diskBlob(root, f)) !== (await blobOf(root, sha, f))) {
        kept.push(f);
        continue;
      }
      const abs = resolve(root, f);
      const was = await blobOf(root, w.base, f);
      if (was === null) {
        await unlink(abs).catch(() => undefined);
      } else {
        const bytes = (await run("git", ["cat-file", "blob", was], { cwd: root, encoding: "buffer", maxBuffer: 64 * 1024 * 1024 })).stdout;
        await mkdir(dirname(abs), { recursive: true });
        await writeFile(abs, bytes);
      }
      restored.push(f);
    } catch {
      kept.push(f);
    }
  }
  return { sha, restored, kept };
}
