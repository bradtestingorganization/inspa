/**
 * Push a snapshot to the repo's `inspa-pages` branch (#445, FR-17 "GitHub"), the branch GitHub Pages serves.
 *
 * Done with git plumbing in the project's own object store and a temporary index, so the designer's working tree,
 * index, HEAD and branches are never touched:
 *   ls-remote → fetch the branch into a private ref → read-tree into a temp index → drop `s/<id>/`, add the new
 *   files → prune → write-tree → commit-tree (parent: the remote tip) → push `<commit>:refs/heads/inspa-pages`.
 * The push is never forced: when someone else moved the branch in between, it starts over from the new tip, once.
 *
 * Every snapshot lives at `s/<id>/` with a `snapshot.json` (`createdAt`); there is no list of snapshots on the
 * branch, since everything on it is public and ids are what keep a link unguessable. A site holds 1 GB, so when
 * the tree passes {@link PRUNE_AT} of that, the oldest snapshots are removed from the tip (they stay in git history)
 * until it fits; the one being published is never pruned, and one that alone doesn't fit is refused.
 * `.nojekyll` sits at the root so Pages serves every file as is (Jekyll would hide `_next/` and `_`-files).
 */
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PAGES_BRANCH, SNAPSHOTS_DIR } from "./support.js";

/** GitHub Pages' published-site limit. */
export const PAGES_SITE_LIMIT_BYTES = 1024 ** 3;
/** Prune when the site passes this share of the limit, so a push never lands over it. */
export const PRUNE_AT = 0.9;
/** The snapshot's own record, beside its files. */
export const SNAPSHOT_RECORD = "snapshot.json";

export interface PagesFile {
  /** POSIX path inside the snapshot (`index.html`, `app/assets/index-abc.js`). */
  path: string;
  data: Buffer | string;
}

export interface PushSnapshotOptions {
  /** Any directory inside the project's git repo: its object store holds the blobs. */
  repoDir: string;
  /** The remote's name (`origin`) or URL. */
  remote: string;
  id: string;
  /** The snapshot's files, `snapshot.json` (with `createdAt`) among them. */
  files: readonly PagesFile[];
  branch?: string;
  /** Default {@link PAGES_SITE_LIMIT_BYTES}; tests pass kilobytes. */
  siteLimitBytes?: number;
  /** Extra environment for git (e.g. a credential helper); never logged. */
  gitEnv?: Record<string, string>;
}

export interface PushSnapshotResult {
  commit: string;
  branch: string;
  /** Snapshot ids removed from the tip to make room, oldest first. */
  pruned: string[];
  /** The site's size after the push. */
  siteBytes: number;
}

export class PagesPushError extends Error {}

interface GitOut {
  code: number;
  stdout: string;
  stderr: string;
}

function git(cwd: string, args: string[], env: Record<string, string>, input?: string | Buffer): Promise<GitOut> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, {
      cwd,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...env },
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout?.on("data", (d: Buffer) => out.push(d));
    child.stderr?.on("data", (d: Buffer) => err.push(d));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") }));
    if (child.stdin) {
      // git may exit before reading all of it (an error); the exit code says what happened.
      child.stdin.on("error", () => undefined);
      child.stdin.end(input);
    }
  });
}

async function gitOk(cwd: string, args: string[], env: Record<string, string>, input?: string | Buffer): Promise<string> {
  const r = await git(cwd, args, env, input);
  if (r.code !== 0) throw new PagesPushError(`git ${args[0]} failed: ${r.stderr.trim() || r.stdout.trim()}`);
  return r.stdout;
}

const SAFE_ID = /^[a-z0-9][a-z0-9-]{3,63}$/;

/** Who the snapshot commit is by: the repo's configured identity, else `inspa`. */
async function identityEnv(cwd: string, env: Record<string, string>): Promise<Record<string, string>> {
  const name = (await git(cwd, ["config", "user.name"], env)).stdout.trim();
  const email = (await git(cwd, ["config", "user.email"], env)).stdout.trim();
  const n = name || "inspa";
  const e = email || "inspa@localhost";
  return { GIT_AUTHOR_NAME: n, GIT_AUTHOR_EMAIL: e, GIT_COMMITTER_NAME: n, GIT_COMMITTER_EMAIL: e };
}

interface TreeEntry {
  path: string;
  size: number;
}

async function listTree(cwd: string, tree: string, env: Record<string, string>): Promise<TreeEntry[]> {
  const out = await gitOk(cwd, ["ls-tree", "-r", "-l", "-z", tree], env);
  return out
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const tab = line.indexOf("\t");
      const size = Number(line.slice(0, tab).trim().split(/\s+/)[3]);
      return { path: line.slice(tab + 1), size: Number.isFinite(size) ? size : 0 };
    });
}

/** Drop every entry under `dir` from the (temporary) index; the working tree is never looked at. */
async function removeFromIndex(cwd: string, dir: string, env: Record<string, string>): Promise<void> {
  const listed = await gitOk(cwd, ["ls-files", "-z", "--cached", "--", `${dir}/`], env);
  if (listed) await gitOk(cwd, ["update-index", "-z", "--force-remove", "--stdin"], env, listed);
}

const bytesOf = (d: Buffer | string) => (typeof d === "string" ? Buffer.byteLength(d) : d.length);

async function attempt(opts: PushSnapshotOptions, branch: string, limit: number): Promise<PushSnapshotResult | "retry"> {
  const { repoDir: cwd, remote, id } = opts;
  const base = opts.gitEnv ?? {};
  const tmp = await mkdtemp(path.join(tmpdir(), "inspa-pages-"));
  const env = { ...base, GIT_INDEX_FILE: path.join(tmp, "index") };
  const privateRef = `refs/inspa/pages/${id}`;
  try {
    const remoteRef = `refs/heads/${branch}`;
    const listed = (await gitOk(cwd, ["ls-remote", remote, remoteRef], base)).trim();
    const parent = listed ? listed.split(/\s+/)[0]! : null;
    if (parent) {
      await gitOk(cwd, ["fetch", "--no-tags", "--quiet", remote, `+${remoteRef}:${privateRef}`], base);
      await gitOk(cwd, ["read-tree", privateRef], env);
    } else {
      await gitOk(cwd, ["read-tree", "--empty"], env);
    }
    const dir = `${SNAPSHOTS_DIR}/${id}`;
    await removeFromIndex(cwd, dir, env);

    const lines: string[] = [];
    const all: PagesFile[] = [...opts.files.map((f) => ({ path: `${dir}/${f.path}`, data: f.data })), { path: ".nojekyll", data: "" }];
    for (const f of all) {
      const sha = (await gitOk(cwd, ["hash-object", "-w", "--stdin"], base, f.data)).trim();
      lines.push(`100644 ${sha}\t${f.path}`);
    }
    await gitOk(cwd, ["update-index", "--add", "--index-info"], env, `${lines.join("\n")}\n`);

    // Prune the oldest snapshots while the site is past PRUNE_AT of the limit.
    const ownBytes = opts.files.reduce((n, f) => n + bytesOf(f.data), 0);
    const cap = Math.floor(limit * PRUNE_AT);
    if (ownBytes > cap) {
      throw new PagesPushError(`This snapshot is ${ownBytes} bytes, more than a Pages site can hold (${cap} bytes). Pick fewer frames or states.`);
    }
    let tree = (await gitOk(cwd, ["write-tree"], env)).trim();
    let entries = await listTree(cwd, tree, env);
    let total = entries.reduce((n, e) => n + e.size, 0);
    const pruned: string[] = [];
    if (total > cap) {
      const others = await snapshotAges(cwd, tree, entries, id, env);
      for (const other of others) {
        if (total <= cap) break;
        await removeFromIndex(cwd, `${SNAPSHOTS_DIR}/${other.id}`, env);
        total -= other.bytes;
        pruned.push(other.id);
      }
      tree = (await gitOk(cwd, ["write-tree"], env)).trim();
      entries = await listTree(cwd, tree, env);
      total = entries.reduce((n, e) => n + e.size, 0);
    }

    const message = `inspa snapshot ${id}${pruned.length ? `\n\nPruned (kept in history): ${pruned.join(", ")}` : ""}\n`;
    const who = await identityEnv(cwd, base);
    const commit = (await gitOk(cwd, ["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-F", "-"], { ...base, ...who }, message)).trim();
    const push = await git(cwd, ["push", "--quiet", remote, `${commit}:${remoteRef}`], base);
    if (push.code !== 0) {
      // Only "someone else moved the branch" is retried; `[remote rejected]` (a hook, a protected branch) is said as is.
      if (/non-fast-forward|fetch first|stale info/i.test(push.stderr)) return "retry";
      throw new PagesPushError(`Couldn't push to ${branch}: ${push.stderr.trim()}`);
    }
    return { commit, branch, pruned, siteBytes: total };
  } finally {
    await git(cwd, ["update-ref", "-d", privateRef], base).catch(() => undefined);
    await rm(tmp, { recursive: true, force: true });
  }
}

/** Every other snapshot on the tree, oldest first (by its record's `createdAt`; one without a record counts as oldest). */
async function snapshotAges(
  cwd: string,
  tree: string,
  entries: readonly TreeEntry[],
  keep: string,
  env: Record<string, string>,
): Promise<{ id: string; createdAt: string; bytes: number }[]> {
  const sizes = new Map<string, number>();
  const prefix = `${SNAPSHOTS_DIR}/`;
  for (const e of entries) {
    if (!e.path.startsWith(prefix)) continue;
    const id = e.path.slice(prefix.length).split("/")[0]!;
    if (id && id !== keep) sizes.set(id, (sizes.get(id) ?? 0) + e.size);
  }
  const out: { id: string; createdAt: string; bytes: number }[] = [];
  for (const [id, bytes] of sizes) {
    let createdAt = "";
    const rec = await git(cwd, ["cat-file", "blob", `${tree}:${SNAPSHOTS_DIR}/${id}/${SNAPSHOT_RECORD}`], env);
    if (rec.code === 0) {
      try {
        const v = (JSON.parse(rec.stdout) as { createdAt?: unknown }).createdAt;
        if (typeof v === "string") createdAt = v;
      } catch {
        // An unreadable record sorts as oldest.
      }
    }
    out.push({ id, createdAt, bytes });
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

/** Push snapshot `id` to `branch` (default `inspa-pages`) on `remote`. */
export async function pushSnapshot(opts: PushSnapshotOptions): Promise<PushSnapshotResult> {
  if (!SAFE_ID.test(opts.id)) throw new PagesPushError(`Not a snapshot id: ${JSON.stringify(opts.id)}`);
  for (const f of opts.files) {
    if (!f.path || f.path.startsWith("/") || f.path.split("/").some((p) => p === "" || p === "." || p === "..")) {
      throw new PagesPushError(`Not a snapshot file path: ${JSON.stringify(f.path)}`);
    }
  }
  const branch = opts.branch ?? PAGES_BRANCH;
  const limit = opts.siteLimitBytes ?? PAGES_SITE_LIMIT_BYTES;
  // Paths in the index are from the top of the work tree; run every git command there.
  const top = (await gitOk(opts.repoDir, ["rev-parse", "--show-toplevel"], opts.gitEnv ?? {})).trim();
  for (let i = 0; i < 2; i++) {
    const r = await attempt({ ...opts, repoDir: top }, branch, limit);
    if (r !== "retry") return r;
  }
  throw new PagesPushError(`${branch} kept moving while publishing; try again.`);
}
