/**
 * Putting a project that is only on this computer on GitHub: a new repository, and the project's base branch in it.
 *
 *   const { url } = await publishProject(root, { name: "notes", private: true });
 *
 * All or nothing on this computer: until GitHub has the code, no branch, no remote and no file of the project changes.
 * In a project Inspa started ({@link startedHere}) nobody commits, so everything made so far goes along in one commit;
 * in any other project what is not committed is the person's own business and stays here.
 */
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { holdsSignIn, isSecretFile } from "../export/project.js";
import { defaultRunner, gitFailed, githubRepoUrl, handoffProblem, type CommandRunner, type HandoffProblem } from "../handoff.js";
import { scanSnapshot } from "../pages/scan.js";
import { branchBase, DesignError, designsUnavailable, originalApp, startedHere } from "./designs.js";

export type PublishProblem = HandoffProblem | "name-taken";

export interface PublishOptions {
  /** `name` on the person's own account, or `organization/name`. */
  name: string;
  private: boolean;
  /** Send it although {@link findSecrets} found something. */
  anyway?: boolean;
  /** Branches to send besides the base branch: the one the open design started from. */
  branches?: string[];
  run?: CommandRunner;
}

/** One of: the repository's page, with the project in it, or why nothing was sent. */
export interface PublishResult {
  url?: string;
  needsGithub?: "install" | "sign-in";
  secrets?: string[];
  problem?: PublishProblem;
}

/** Where git keeps the repository that was made for this project and never got its code: the next try uses it. */
const MADE = "inspa.githubRepo";
/** With a longer history only the newest version is read for secrets. */
const MAX_READ_COMMITS = 500;
/** Git's name for a tree with nothing in it (SHA-1 repositories). */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const LOCKFILES = ["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock"];

/** Files of `commit`, or of a version before it, that look like they hold a password or a key. */
export async function findSecrets(root: string, commit: string): Promise<string[]> {
  const count = await defaultRunner("git", ["rev-list", "--count", commit], { cwd: root });
  const long = Number(count.stdout) > MAX_READ_COMMITS && commit.length === EMPTY_TREE.length;
  const what = long ? ["diff", EMPTY_TREE, commit] : ["log", "-p", "--format=", commit];
  const shown = ["-U0", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/"];
  const skip = LOCKFILES.map((f) => `:(top,exclude,glob)**/${f}`);
  const child = spawn("git", ["-c", "core.quotepath=off", what[0]!, ...shown, ...what.slice(1), "--", ":/", ...skip], {
    cwd: root,
    windowsHide: true,
    stdio: ["ignore", "pipe", "ignore"],
  });
  const ended = new Promise<number | null>((done, fail) => child.on("error", fail).on("close", done));
  const found = new Set<string>();
  let file = "";
  let added: string[] = [];
  const read = () => {
    const data = added.join("\n");
    if (file && !found.has(file) && (isSecretFile(file) || holdsSignIn(file, data) || scanSnapshot([{ path: file, data }]).length)) found.add(file);
    added = [];
  };
  for await (const line of createInterface({ input: child.stdout })) {
    const header = /^diff --git a\/.* b\/(.*)$/.exec(line);
    if (header) {
      read();
      file = header[1]!;
    } else if (line.startsWith("+")) added.push(line.slice(1));
  }
  read();
  const code = await ended;
  if (code !== 0) throw gitFailed([what[0]!], { code: code ?? 1, stdout: "", stderr: "the project could not be read" });
  return [...found].sort();
}

/** Makes the repository and puts the project in it. Throws {@link DesignError} for a project with nothing to send. */
export async function publishProject(root: string, o: PublishOptions): Promise<PublishResult> {
  const run = o.run ?? defaultRunner;
  const out = async (args: string[], env?: Record<string, string>) => {
    const r = await run("git", args, { cwd: root, ...(env ? { env } : {}) });
    if (r.code !== 0) throw gitFailed(args, r);
    return r.stdout.trim();
  };
  const maybe = async (...args: string[]) => {
    const r = await run("git", args, { cwd: root });
    return r.code === 0 ? r.stdout.trim() : "";
  };
  const unavailable = await designsUnavailable(root);
  if (unavailable) throw unavailable;
  // Asked twice, or put there by hand meanwhile.
  const there = await maybe("remote", "get-url", "origin");
  if (there) return { url: githubRepoUrl(there) ?? there };

  const { commit: head, baseRef: checkedOut } = await originalApp(root);
  const commit = (await startedHere(root)) ? await commitOfAll(head) : head;
  // The first one there becomes the repository's main branch.
  const send = new Map<string, string>();
  for (const branch of [await branchBase(root), ...(o.branches ?? []), checkedOut]) {
    const tip = await maybe("rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`);
    if (tip) send.set(branch, branch === checkedOut ? commit : tip);
  }
  if (!send.size) throw new DesignError("failed", "This project isn't on a branch, so there is nothing to put on GitHub. Switch to its main branch first.");

  if (!o.anyway) {
    const secrets = new Set<string>();
    for (const sha of new Set(send.values())) for (const f of await findSecrets(root, sha)) secrets.add(f);
    if (secrets.size) return { secrets: [...secrets] };
  }

  if ((await run("gh", ["--version"], { cwd: root })).code !== 0) return { needsGithub: "install" };
  if ((await run("gh", ["auth", "status"], { cwd: root })).code !== 0) return { needsGithub: "sign-in" };
  const made = await repository();
  if (typeof made !== "string") return made;

  const ssh = (await run("gh", ["config", "get", "git_protocol", "--host", "github.com"], { cwd: root })).stdout.trim() === "ssh";
  const remote = ssh ? `git@github.com:${made}.git` : `https://github.com/${made}.git`;
  for (const [branch, sha] of send) {
    const push = await run("git", ["push", remote, `${sha}:refs/heads/${branch}`], { cwd: root });
    if (push.code !== 0) return { problem: handoffProblem(push.stderr || push.stdout) };
  }

  // GitHub has it: now the project here says so too.
  if (commit !== head) {
    await out(["update-ref", "-m", "Inspa: put on GitHub", `refs/heads/${checkedOut}`, commit, head]);
    await out(["reset", "--quiet"]);
  }
  await out(["remote", "add", "origin", remote]);
  for (const [branch, sha] of send) {
    await out(["update-ref", `refs/remotes/origin/${branch}`, sha]);
    await out(["config", `branch.${branch}.remote`, "origin"]);
    await out(["config", `branch.${branch}.merge`, `refs/heads/${branch}`]);
  }
  await maybe("config", "--unset-all", MADE);
  return { url: `https://github.com/${made}` };

  /** `parent` with the folder as it is now, on no branch yet; `parent` itself when nothing changed. The index is a copy. */
  async function commitOfAll(parent: string): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), "inspa-publish-"));
    try {
      const env = { GIT_INDEX_FILE: path.join(dir, "index") };
      await out(["read-tree", parent], env);
      await out(["add", "-A", "--", ":/"], env);
      const tree = await out(["write-tree"], env);
      if (tree === (await out(["rev-parse", `${parent}^{tree}`]))) return parent;
      const who = (await maybe("config", "user.email")) ? [] : ["-c", "user.name=inspa", "-c", "user.email=inspa@localhost"];
      return await out([...who, "commit-tree", tree, "-p", parent, "-m", "Everything made so far with Inspa"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** The new repository as `owner/name`, or the one an earlier try made and could not fill. */
  async function repository(): Promise<string | PublishResult> {
    const visibility = o.private ? "private" : "public";
    const [before, was] = (await maybe("config", "--get", MADE)).split(" ");
    if (before && was === visibility && (o.name.includes("/") ? before : before.split("/")[1]) === o.name) return before;
    const r = await run("gh", ["repo", "create", o.name, `--${visibility}`], { cwd: root });
    const said = `${r.stderr}\n${r.stdout}`;
    if (r.code !== 0) return { problem: /already exists/i.test(said) ? "name-taken" : handoffProblem(said) };
    const url = r.stdout.match(/https:\/\/\S+/g)?.pop();
    const nwo = url && githubRepoUrl(url)?.replace("https://github.com/", "");
    if (!nwo) return { problem: "failed" };
    await out(["config", MADE, `${nwo} ${visibility}`]);
    return nwo;
  }
}
