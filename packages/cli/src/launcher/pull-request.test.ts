/**
 * Opening a pull request's branch (#1668) with no network: GitHub's repositories are local bare repositories
 * (git's `url.<base>.insteadOf` sends https://github.com/ there), and GitHub's API is a fake `fetch`.
 */
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  cleanText,
  describePull,
  inspectPullFolder,
  isBranchName,
  isTrusted,
  normaliseRemote,
  parsePullLink,
  preparePull,
  PullError,
  readPull,
  setTrusted,
  warningFor,
  worktreePath,
  type PullInfo,
  type PullLink,
  type PullStep,
} from "./pull-request.js";

const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "inspa-pull-")));
const remotes = path.join(tmp, "github");
const saved = { ...process.env };
let n = 0;
const fresh = (name: string) => {
  const dir = path.join(tmp, `${name}-${++n}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env: process.env, stdio: ["ignore", "pipe", "pipe"] }).toString().trim();

/** A bare repository at `<remotes>/<owner>/<repo>.git` with a vite app on `main` and on `branch`. Answers the branch's tip. */
function makeRepo(owner: string, repo: string, branch: string): { bare: string; work: string; tip: string } {
  const bare = path.join(remotes, owner, `${repo}.git`);
  mkdirSync(bare, { recursive: true });
  git(bare, "init", "--bare", "--quiet", "-b", "main");
  const work = fresh(`work-${repo}`);
  git(work, "init", "--quiet", "-b", "main");
  writeFileSync(path.join(work, "package.json"), '{"name":"app","private":true}\n');
  writeFileSync(path.join(work, "vite.config.js"), "export default {};\n");
  git(work, "add", ".");
  git(work, "commit", "--quiet", "-m", "first");
  git(work, "remote", "add", "origin", bare);
  git(work, "push", "--quiet", "origin", "main");
  git(work, "checkout", "--quiet", "-b", branch);
  writeFileSync(path.join(work, "Button.tsx"), "export const Button = () => null;\n");
  git(work, "add", ".");
  git(work, "commit", "--quiet", "-m", "button");
  git(work, "push", "--quiet", "origin", branch);
  return { bare, work, tip: git(work, "rev-parse", "HEAD") };
}

function addCommit(work: string, branch: string, file: string): string {
  git(work, "checkout", "--quiet", branch);
  writeFileSync(path.join(work, file), `${file}\n`);
  git(work, "add", ".");
  git(work, "commit", "--quiet", "-m", file);
  git(work, "push", "--quiet", "origin", branch);
  return git(work, "rev-parse", "HEAD");
}

const info = (link: PullLink, over: Partial<PullInfo> = {}): PullInfo => ({
  owner: link.owner,
  repo: link.repo,
  fullName: link.fullName,
  pr: link.pr ?? null,
  url: link.pr ? `https://github.com/${link.fullName}/pull/${link.pr}` : null,
  title: "Bolder button",
  author: "dana",
  fork: false,
  headRepo: link.fullName,
  branch: link.branch ?? null,
  headSha: link.headSha ?? null,
  baseBranch: "main",
  state: "open",
  moved: false,
  canPush: true,
  checked: true,
  ...over,
});

async function prepare(link: PullLink, over: Partial<PullInfo> = {}, opts: { mode?: "worktree" | "checkout"; recents?: string[] } = {}) {
  const recentsFile = path.join(fresh("recents"), "recents.json");
  writeFileSync(recentsFile, JSON.stringify({ version: 1, projects: (opts.recents ?? []).map((p) => ({ path: p, name: path.basename(p), lastOpened: new Date().toISOString(), framework: "vite" })) }));
  const steps: PullStep[] = [];
  const last = await preparePull({ link, info: info(link, over), token: null, recentsFile, root: projects, mode: opts.mode, onStep: (s) => steps.push(s) });
  return { last, steps };
}

let projects: string;
beforeAll(() => {
  const gitconfig = path.join(tmp, "gitconfig");
  writeFileSync(gitconfig, `[user]\n\tname = Test\n\temail = test@inspa.invalid\n[url "file://${remotes}/"]\n\tinsteadOf = https://github.com/\n[protocol "file"]\n\tallow = always\n`);
  Object.assign(process.env, { GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: "1", INSPA_CONFIG_DIR: path.join(tmp, "config") });
  projects = path.join(tmp, "projects");
});
afterAll(() => {
  for (const k of ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "INSPA_CONFIG_DIR"]) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  rmSync(tmp, { recursive: true, force: true });
});

describe("parsePullLink", () => {
  const ok = { host: "github.com", owner: "acme", repo: "site", pr: "12", branch: "feature/bolder-button", headSha: "a".repeat(40) };

  it("takes a well-formed request", () => {
    expect(parsePullLink(ok)).toEqual({ host: "github.com", owner: "acme", repo: "site", fullName: "acme/site", pr: 12, branch: "feature/bolder-button", headSha: "a".repeat(40) });
  });

  it.each([
    ["another host", { ...ok, host: "gitlab.com" }],
    ["credentials in the host", { ...ok, host: "user@github.com" }],
    ["a look-alike host", { ...ok, host: "gіthub.com" }],
    ["a path in the owner", { ...ok, owner: "../etc" }],
    ["a slash in the repo", { ...ok, repo: "site/../../x" }],
    ["a dotted owner", { ...ok, owner: ".git" }],
    ["an option as a branch", { ...ok, branch: "--upload-pack=touch" }],
    ["a revision range as a branch", { ...ok, branch: "main..evil" }],
    ["a reflog expression", { ...ok, branch: "main@{1}" }],
    ["a hidden path part", { ...ok, branch: "a/.hidden" }],
    ["a huge branch", { ...ok, branch: "b".repeat(5000) }],
    ["unicode in the branch", { ...ok, branch: "fеature" }],
    ["a short sha", { ...ok, headSha: "abc123" }],
    ["a negative PR", { ...ok, pr: "-3" }],
    ["a huge PR", { ...ok, pr: "9".repeat(40) }],
    ["neither PR nor branch", { host: "github.com", owner: "acme", repo: "site" }],
    ["a fork that is a path", { ...ok, headRepo: "../../x" }],
  ])("refuses %s", (_what, body) => {
    expect(() => parsePullLink(body)).toThrow(PullError);
  });

  it("knows branch names", () => {
    expect(isBranchName("dana/bolder-button")).toBe(true);
    expect(isBranchName("release-1.2")).toBe(true);
    for (const bad of ["", "-x", "a..b", "a//b", "a/", "x.lock", "HEAD", "a b", "a~1", "a^", "a:b", "a\\b"]) expect(isBranchName(bad)).toBe(false);
  });
});

describe("the commit the confirmation showed (confirmedSha)", () => {
  const base = { owner: "acme", repo: "site", pr: 12 };
  it("is taken when it is a full commit id, in lower case", () => {
    expect(parsePullLink({ ...base, confirmedSha: "AB".repeat(20) }).confirmedSha).toBe("ab".repeat(20));
    expect(parsePullLink(base).confirmedSha).toBeUndefined();
  });
  it.each([["short", "abc1234"], ["an option", "--upload-pack=x"], ["a ref", "refs/heads/main"], ["a number", 7], ["an object", { sha: "a".repeat(40) }], ["41 characters", "a".repeat(41)]])("refuses %s", (_name, value) => {
    expect(() => parsePullLink({ ...base, confirmedSha: value })).toThrow(PullError);
  });
});

describe("cleanText", () => {
  const cp = (...codes: number[]) => String.fromCodePoint(...codes);
  it("removes control, bidirectional and invisible characters, and keeps ordinary text in any script", () => {
    // U+202E (right-to-left override), U+2066 (isolate), U+200B (zero width space), U+0007 (bell), a line break.
    const hostile = `Fix${cp(0x202e)} button${cp(0x2066)}${cp(0x200b)}${cp(0x07)}\nAuthor @dana`;
    const cleaned = cleanText(hostile);
    expect(cleaned).toBe("Fix button Author @dana");
    expect(/[\p{Cc}\p{Cf}]/u.test(cleaned)).toBe(false);
    expect(cleanText("Bouton plus gras: é, 日本語, עברית")).toBe("Bouton plus gras: é, 日本語, עברית");
    expect(cleanText(cp(0x202e, 0x200f))).toBe("");
  });
});

describe("normaliseRemote", () => {
  it("reads every way of writing a GitHub remote, without credentials", () => {
    const user = ["x-access", "token"].join("-");
    for (const url of [
      "https://github.com/Acme/Site.git",
      "https://github.com/acme/site",
      "https://github.com/acme/site/",
      `https://${user}:${"t".repeat(8)}@github.com/acme/site.git`,
      "git@github.com:acme/site.git",
      "ssh://git@github.com/acme/site.git",
      "git://github.com/acme/site",
    ]) {
      expect(normaliseRemote(url), url).toBe("github.com/acme/site");
    }
    expect(normaliseRemote("https://gitlab.com/acme/site")).toBe("gitlab.com/acme/site");
    expect(normaliseRemote("/local/path")).toBeNull();
    expect(normaliseRemote("https://github.com/acme/site/extra")).toBeNull();
  });
});

describe("readPull", () => {
  const link = parsePullLink({ owner: "acme", repo: "site", pr: 7, headSha: "a".repeat(40) });
  const answer = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;

  it("takes GitHub's word over the link: author, fork, branch, newest commit", async () => {
    const pr = await readPull(link, {
      api: "https://api.example",
      token: null,
      fetch: answer({ title: "Bolder", user: { login: "eve" }, state: "open", maintainer_can_modify: false, head: { ref: "patch-1", sha: "b".repeat(40), repo: { full_name: "eve/site" } }, base: { ref: "main", repo: { full_name: "acme/site" } } }),
    });
    expect(pr).toMatchObject({ author: "eve", fork: true, headRepo: "eve/site", branch: "patch-1", headSha: "b".repeat(40), moved: true, canPush: false, checked: true, baseBranch: "main" });
  });

  it("can push to a fork whose owner lets maintainers edit", async () => {
    const pr = await readPull(link, { api: "https://api.example", token: null, fetch: answer({ user: { login: "eve" }, maintainer_can_modify: true, head: { ref: "patch-1", sha: "a".repeat(40), repo: { full_name: "eve/site" } }, base: { ref: "main", repo: { full_name: "acme/site" } } }) });
    expect(pr).toMatchObject({ fork: true, canPush: true, moved: false });
  });

  it("refuses a branch name from GitHub that it would not take from a link", async () => {
    const pr = await readPull(link, { api: "https://api.example", token: null, fetch: answer({ user: { login: "eve" }, head: { ref: "--evil", sha: "a".repeat(40), repo: { full_name: "acme/site" } }, base: { ref: "main", repo: { full_name: "acme/site" } } }) });
    expect(pr.branch).toBeNull();
    expect(pr.canPush).toBe(false);
  });

  it("shows GitHub's title and author without characters that reorder or hide text, and no head repository that is not a name", async () => {
    const rlo = String.fromCodePoint(0x202e);
    const pr = await readPull(link, {
      api: "https://api.example",
      token: null,
      fetch: answer({ title: `x${rlo} Author @dana Comes from acme/site itself (not a fork)\u0007`, user: { login: `eve${rlo}` }, head: { ref: "patch-1", sha: "a".repeat(40), repo: { full_name: "eve/site itself (not a fork)" } }, base: { ref: "main", repo: { full_name: "acme/site" } } }),
    });
    expect(pr.title).toBe("x Author @dana Comes from acme/site itself (not a fork)");
    expect(pr.author).toBe("eve");
    // A head repository GitHub names in a way that is not `owner/name` is not shown and counts as a fork.
    expect(pr.headRepo).toBeNull();
    expect(pr.fork).toBe(true);
    expect(pr.canPush).toBe(false);
  });

  it("says when GitHub cannot be asked, and falls back on the link", async () => {
    const pr = await readPull(link, { api: "https://api.example", token: null, fetch: answer({ message: "Not Found" }, 404) });
    expect(pr.checked).toBe(false);
    expect(pr.author).toBeNull();
    expect(pr.notice).toMatch(/private/);
    const offline = await readPull(link, { api: "https://api.example", token: null, fetch: (async () => { throw new Error("down"); }) as unknown as typeof fetch });
    expect(offline.notice).toMatch(/could not reach GitHub/);
  });
});

describe("trust", () => {
  it("is per repository and only what was chosen", () => {
    const file = path.join(fresh("trust"), "trusted-repos.json");
    const link = { owner: "Acme", repo: "Site" };
    expect(isTrusted(file, link)).toBe(false);
    setTrusted(file, link, true);
    expect(isTrusted(file, { owner: "acme", repo: "site" })).toBe(true);
    expect(isTrusted(file, { owner: "acme", repo: "other" })).toBe(false);
    setTrusted(file, link, false);
    expect(isTrusted(file, link)).toBe(false);
  });
});

describe("which warning the confirmation shows", () => {
  it("is short only for a trusted repository whose pull request GitHub confirmed is not from a fork", () => {
    expect(warningFor({ trusted: true, checked: true, fork: false })).toBe("short");
    expect(warningFor({ trusted: true, checked: true, fork: true })).toBe("full");
    // GitHub could not be asked: the author and the origin are unknown, so trust in the repository does not apply.
    expect(warningFor({ trusted: true, checked: false, fork: false })).toBe("full");
    expect(warningFor({ trusted: false, checked: true, fork: false })).toBe("full");
  });

  it.each([403, 404, 401, 500])("describePull answers `full` for a trusted repository when GitHub answers %i", async (status) => {
    const trustFile = path.join(fresh("trust-unchecked"), "trusted-repos.json");
    setTrusted(trustFile, { owner: "acme", repo: "site" }, true);
    const recentsFile = path.join(fresh("recents"), "recents.json");
    const link = parsePullLink({ owner: "acme", repo: "site", pr: 25 });
    const refused = (async () => new Response(JSON.stringify({ message: "no" }), { status, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
    const d = await describePull(link, { api: "https://api.example", token: null, fetch: refused, recentsFile, root: projects, trustFile });
    expect(d).toMatchObject({ trusted: true, checked: false, author: null, warning: "full" });
    const garbled = (async () => new Response("not json", { status: 200 })) as unknown as typeof fetch;
    expect((await describePull(link, { api: "https://api.example", token: null, fetch: garbled, recentsFile, root: projects, trustFile })).warning).toBe("full");
    const down = (async () => { throw new Error("down"); }) as unknown as typeof fetch;
    expect((await describePull(link, { api: "https://api.example", token: null, fetch: down, recentsFile, root: projects, trustFile })).warning).toBe("full");
    const fine = (async () => new Response(JSON.stringify({ user: { login: "dana" }, head: { ref: "f", sha: "a".repeat(40), repo: { full_name: "acme/site" } }, base: { ref: "main", repo: { full_name: "acme/site" } } }), { status: 200 })) as unknown as typeof fetch;
    expect((await describePull(link, { api: "https://api.example", token: null, fetch: fine, recentsFile, root: projects, trustFile })).warning).toBe("short");
  });
});

describe("the pull request's folder is never deleted", () => {
  /** Open PR `pr` of a fresh repository once; answers the pieces a test moves around. */
  async function opened(repo: string, pr: number) {
    const { work, tip } = makeRepo("acme", repo, "feature/x");
    const link = parsePullLink({ owner: "acme", repo, pr, branch: "feature/x", headSha: tip });
    const first = await prepare(link);
    expect(first.last.phase, first.last.message).toBe("done");
    return { work, tip, link, folder: first.last.path!, clone: path.join(projects, "acme", repo) };
  }
  /** Work that is not handed off: an untracked file, an edit to a tracked file, and a file git ignores. */
  function leaveWork(folder: string, clone: string) {
    writeFileSync(path.join(clone, ".git", "info", "exclude"), "ignored.log\n");
    writeFileSync(path.join(folder, "unsent.txt"), "work\n");
    writeFileSync(path.join(folder, "Button.tsx"), "edited by the designer\n");
    writeFileSync(path.join(folder, "ignored.log"), "kept too\n");
  }
  function expectWork(folder: string) {
    expect(readFileSync(path.join(folder, "unsent.txt"), "utf8")).toBe("work\n");
    expect(readFileSync(path.join(folder, "Button.tsx"), "utf8")).toBe("edited by the designer\n");
    expect(readFileSync(path.join(folder, "ignored.log"), "utf8")).toBe("kept too\n");
  }

  it("keeps uncommitted work when the clone was moved away and is not found: refuses, and names the folder", async () => {
    const { link, folder, clone } = await opened("moved", 12);
    leaveWork(folder, clone);
    renameSync(clone, `${clone}-moved`);
    const again = await prepare(link);
    expect(again.last.phase).toBe("failed");
    expect(again.last.message).toContain(folder);
    expect(again.last.message).toMatch(/did not touch it/);
    // Refused before the project is downloaded a second time.
    expect(again.steps.some((s) => s.phase === "clone")).toBe(false);
    expect(existsSync(clone)).toBe(false);
    expectWork(folder);
    // Opening it a third time is no different: nothing wears the folder down.
    expect((await prepare(link)).last.phase).toBe("failed");
    expectWork(folder);
  });

  it("keeps uncommitted work when the clone was deleted", async () => {
    const { link, folder, clone } = await opened("deleted", 13);
    leaveWork(folder, clone);
    rmSync(clone, { recursive: true, force: true });
    const again = await prepare(link);
    expect(again.last.phase).toBe("failed");
    expect(again.last.message).toContain(folder);
    expect(readFileSync(path.join(folder, "unsent.txt"), "utf8")).toBe("work\n");
    expect(readFileSync(path.join(folder, "Button.tsx"), "utf8")).toBe("edited by the designer\n");
  });

  it("reconnects the folder to a clone that moved and is found again (git worktree repair), keeping the work", async () => {
    const { link, folder, clone } = await opened("repaired", 14);
    leaveWork(folder, clone);
    const moved = `${clone}-elsewhere`;
    renameSync(clone, moved);
    const again = await prepare(link, {}, { recents: [moved] });
    expect(again.last.phase, again.last.message).toBe("done");
    expect(again.last.path).toBe(folder);
    expect(again.steps.some((s) => s.phase === "clone")).toBe(false);
    expectWork(folder);
    expect(git(folder, "rev-parse", "--abbrev-ref", "HEAD")).toBe("inspa/pr-14");
  });

  it("leaves a plain folder with files alone, also one with only untracked or ignored-looking files", async () => {
    const { tip } = makeRepo("acme", "plain", "feature/x");
    const link = parsePullLink({ owner: "acme", repo: "plain", pr: 15, branch: "feature/x", headSha: tip });
    const folder = worktreePath(link, { branch: "feature/x" });
    mkdirSync(path.join(folder, "node_modules", "left"), { recursive: true });
    writeFileSync(path.join(folder, "node_modules", "left", "index.js"), "kept\n");
    writeFileSync(path.join(folder, "notes.txt"), "mine\n");
    const { last, steps } = await prepare(link);
    expect(last.phase).toBe("failed");
    expect(last.message).toContain(folder);
    // Refused before anything was downloaded for the pull request.
    expect(steps.some((s) => s.phase === "fetch")).toBe(false);
    expect(readFileSync(path.join(folder, "notes.txt"), "utf8")).toBe("mine\n");
    expect(readFileSync(path.join(folder, "node_modules", "left", "index.js"), "utf8")).toBe("kept\n");
  });

  it("does not follow or remove a link at the folder's place", async () => {
    const { tip } = makeRepo("acme", "linked", "feature/x");
    const link = parsePullLink({ owner: "acme", repo: "linked", pr: 16, branch: "feature/x", headSha: tip });
    const folder = worktreePath(link, { branch: "feature/x" });
    const target = fresh("link-target");
    writeFileSync(path.join(target, "precious.txt"), "elsewhere\n");
    mkdirSync(path.dirname(folder), { recursive: true });
    symlinkSync(target, folder, "dir");
    const { last } = await prepare(link);
    expect(last.phase).toBe("failed");
    expect(last.message).toMatch(/is a link/);
    expect(lstatSync(folder).isSymbolicLink()).toBe(true);
    expect(readFileSync(path.join(target, "precious.txt"), "utf8")).toBe("elsewhere\n");
    expect(existsSync(path.join(target, ".git"))).toBe(false);
  });

  it("does not replace a file at the folder's place", async () => {
    const { tip } = makeRepo("acme", "filed", "feature/x");
    const link = parsePullLink({ owner: "acme", repo: "filed", pr: 17, branch: "feature/x", headSha: tip });
    const folder = worktreePath(link, { branch: "feature/x" });
    mkdirSync(path.dirname(folder), { recursive: true });
    writeFileSync(folder, "a file\n");
    const { last } = await prepare(link);
    expect(last.phase).toBe("failed");
    expect(readFileSync(folder, "utf8")).toBe("a file\n");
  });

  it("uses an empty folder, and makes the folder again after the designer removed it (a stale worktree registration)", async () => {
    const { link, folder, clone, tip } = await opened("stale", 18);
    rmSync(folder, { recursive: true, force: true }); // the designer's own doing; git still lists the worktree
    expect(git(clone, "worktree", "list")).toContain(folder);
    const again = await prepare(link);
    expect(again.last.phase, again.last.message).toBe("done");
    expect(again.last.sha).toBe(tip);
    expect(existsSync(path.join(folder, "Button.tsx"))).toBe(true);
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder);
    const third = await prepare(link);
    expect(third.last.phase, third.last.message).toBe("done");
    expect(existsSync(path.join(folder, "Button.tsx"))).toBe(true);
  });

  it("refuses a worktree of another copy of the project at that place, and a clone made there by hand", async () => {
    const { link, folder, clone } = await opened("other", 19);
    // A second copy of the project is the one found now; the folder still belongs to the first, which is fine.
    const second = fresh("second-copy");
    git(second, "clone", "--quiet", "https://github.com/acme/other.git", ".");
    writeFileSync(path.join(folder, "unsent.txt"), "work\n");
    expect(await inspectPullFolder(folder, clone)).toEqual({ state: "worktree" });
    const seen = await inspectPullFolder(folder, second);
    expect(seen.state).toBe("refused");
    expect(readFileSync(path.join(folder, "unsent.txt"), "utf8")).toBe("work\n");
    // git still knows the folder as the first copy's worktree: the refused look repaired nothing into the second.
    expect(git(second, "worktree", "list")).not.toContain(folder);
    expect(git(clone, "worktree", "list")).toContain(folder);
    // Through the whole of prepare, with the second copy the one that is found first: refused, work kept.
    const again = await prepare(link, {}, { recents: [second] });
    expect(again.last.phase).toBe("failed");
    expect(again.last.message).toContain(folder);
    expect(again.steps.some((s) => s.phase === "fetch")).toBe(false);
    expect(readFileSync(path.join(folder, "unsent.txt"), "utf8")).toBe("work\n");

    // A repository someone made at that place by hand (its own .git folder) is not Inspa's worktree either.
    const { tip } = makeRepo("acme", "byhand", "feature/x");
    const handLink = parsePullLink({ owner: "acme", repo: "byhand", pr: 20, branch: "feature/x", headSha: tip });
    const made = worktreePath(handLink, { branch: "feature/x" });
    mkdirSync(made, { recursive: true });
    git(made, "init", "--quiet", "-b", "main");
    writeFileSync(path.join(made, "mine.txt"), "mine\n");
    const refused = await prepare(handLink);
    expect(refused.last.phase).toBe("failed");
    expect(readFileSync(path.join(made, "mine.txt"), "utf8")).toBe("mine\n");
    expect(git(made, "rev-parse", "--is-inside-work-tree")).toBe("true");
  });
});

describe("what was confirmed is what gets opened", () => {
  it("says so, before anything is installed, when the pull request changed after the confirmation", async () => {
    const { work, tip } = makeRepo("acme", "pinned", "feature/x");
    const newer = addCommit(work, "feature/x", "Later.tsx");
    // The link named no commit; the page sends the commit its confirmation showed.
    const link = parsePullLink({ owner: "acme", repo: "pinned", pr: 21, branch: "feature/x", confirmedSha: tip });
    const { last } = await prepare(link);
    expect(last.phase, last.message).toBe("done");
    expect(last.sha).toBe(newer);
    expect(last.notes?.[0]).toMatch(/changed after you confirmed it/);
    expect(last.notes?.[0]).toContain(tip.slice(0, 7));
    expect(last.notes?.[0]).toContain(newer.slice(0, 7));
    expect(last.notes?.[0]).toMatch(/Nothing has been installed or run yet/);
    expect(last.notes?.filter((n) => /since the link was made/.test(n))).toEqual([]);
  });

  it("says nothing when the commit that came is the one confirmed, also when the link named an older one", async () => {
    const { work, tip } = makeRepo("acme", "same", "feature/x");
    const same = await prepare(parsePullLink({ owner: "acme", repo: "same", pr: 22, branch: "feature/x", confirmedSha: tip }));
    expect(same.last.phase, same.last.message).toBe("done");
    expect(same.last.notes).toBeUndefined();
    const newer = addCommit(work, "feature/x", "Later.tsx");
    // The confirmation already said "new commits since the link was made" and showed the newest: that is what was confirmed.
    const moved = await prepare(parsePullLink({ owner: "acme", repo: "same", pr: 22, branch: "feature/x", headSha: tip, confirmedSha: newer }));
    expect(moved.last.moved).toBe(true);
    expect(moved.last.notes?.some((n) => /changed after you confirmed/.test(n))).toBe(false);
  });

  it("names the commit that came when none could be shown beforehand (GitHub did not answer)", async () => {
    const { bare, work } = makeRepo("acme", "unseen", "unused");
    git(work, "checkout", "--quiet", "-b", "patch-1", "main");
    writeFileSync(path.join(work, "Fork.tsx"), "fork\n");
    git(work, "add", ".");
    git(work, "commit", "--quiet", "-m", "fork");
    const forkTip = git(work, "rev-parse", "HEAD");
    git(work, "push", "--quiet", bare, "HEAD:refs/pull/25/head");
    // What a link without a branch gives when GitHub answers 403: nothing checked, no commit known.
    const link = parsePullLink({ owner: "acme", repo: "unseen", pr: 25 });
    const { last } = await prepare(link, { checked: false, author: null, title: null, branch: null, headSha: null, baseBranch: null, canPush: false });
    expect(last.phase, last.message).toBe("done");
    expect(last.sha).toBe(forkTip);
    expect(last.notes?.[0]).toMatch(/could not show which commit this is, because Inspa could not check with GitHub/);
    expect(last.notes?.[0]).toContain(forkTip.slice(0, 7));
  });
});

describe("preparePull", () => {
  it("clones a repository that is not here, then puts the PR in a worktree of its own at the PR's commit", async () => {
    const { tip } = makeRepo("acme", "fresh", "feature/one");
    const link = parsePullLink({ owner: "acme", repo: "fresh", pr: 3, branch: "feature/one", headSha: tip });
    const { last, steps } = await prepare(link);
    expect(last.phase, last.message).toBe("done");
    expect(steps.map((s) => s.phase)).toEqual(expect.arrayContaining(["clone", "fetch", "worktree", "done"]));
    const clone = path.join(projects, "acme", "fresh");
    expect(existsSync(path.join(clone, ".git"))).toBe(true);
    expect(last.path).toBe(worktreePath(link, { branch: "feature/one" }));
    expect(last.sha).toBe(tip);
    expect(last.moved).toBe(false);
    expect(existsSync(path.join(last.path!, "Button.tsx"))).toBe(true);
    // The clone itself stays on its default branch.
    expect(git(clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    // What a hand-off reads.
    expect(git(clone, "config", "branch.inspa/pr-3.inspaPushBranch")).toBe("feature/one");
    expect(git(clone, "config", "branch.inspa/pr-3.inspaPushTo")).toBe("origin");
    expect(git(clone, "config", "branch.inspa/pr-3.inspaPullRequest")).toBe("https://github.com/acme/fresh/pull/3");
  });

  it("uses the designer's clone from recent projects, never touches its dirty working tree, and says when the PR moved", async () => {
    const { work, tip } = makeRepo("acme", "mine", "feature/two");
    const clone = fresh("designer");
    git(clone, "clone", "--quiet", "https://github.com/acme/mine.git", ".");
    writeFileSync(path.join(clone, "vite.config.js"), "export default { changed: true };\n");
    const newer = addCommit(work, "feature/two", "Later.tsx");
    const link = parsePullLink({ owner: "acme", repo: "mine", pr: 4, branch: "feature/two", headSha: tip });
    const { last, steps } = await prepare(link, {}, { recents: [clone] });
    expect(last.phase, last.message).toBe("done");
    expect(steps.some((s) => s.phase === "clone")).toBe(false);
    expect(last.sha).toBe(newer);
    expect(last.moved).toBe(true);
    expect(last.notes?.[0]).toMatch(/new commits since the link was made/);
    expect(readFileSync(path.join(clone, "vite.config.js"), "utf8")).toContain("changed: true");
    expect(git(clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(git(clone, "worktree", "list")).toContain(last.path!);
  });

  it("refuses to check out in a dirty clone, and does it in a clean one when asked", async () => {
    const { tip } = makeRepo("acme", "co", "feature/three");
    const clone = fresh("designer-co");
    git(clone, "clone", "--quiet", "https://github.com/acme/co.git", ".");
    writeFileSync(path.join(clone, "vite.config.js"), "export default { dirty: true };\n");
    const link = parsePullLink({ owner: "acme", repo: "co", pr: 5, branch: "feature/three", headSha: tip });
    const refused = await prepare(link, {}, { mode: "checkout", recents: [clone] });
    expect(refused.last.phase).toBe("failed");
    expect(refused.last.message).toMatch(/not committed/);
    expect(readFileSync(path.join(clone, "vite.config.js"), "utf8")).toContain("dirty: true");
    git(clone, "checkout", "--quiet", "--", "vite.config.js");
    const { last } = await prepare(link, {}, { mode: "checkout", recents: [clone] });
    expect(last.phase, last.message).toBe("done");
    expect(last.path).toBe(clone);
    expect(git(clone, "rev-parse", "HEAD")).toBe(tip);
  });

  it("gets a fork's branch from the base repository's pull/<n>/head without adding the fork as a remote", async () => {
    const { bare, work, tip } = makeRepo("acme", "forked", "unused");
    // GitHub keeps a fork PR's commits in the base repository under refs/pull/<n>/head.
    git(work, "checkout", "--quiet", "-b", "patch-1", "main");
    writeFileSync(path.join(work, "Fork.tsx"), "fork\n");
    git(work, "add", ".");
    git(work, "commit", "--quiet", "-m", "fork");
    const forkTip = git(work, "rev-parse", "HEAD");
    git(work, "push", "--quiet", bare, "HEAD:refs/pull/9/head");
    expect(forkTip).not.toBe(tip);
    const link = parsePullLink({ owner: "acme", repo: "forked", pr: 9, headSha: forkTip });
    const { last } = await prepare(link, { fork: true, headRepo: "eve/forked", branch: "patch-1", canPush: false });
    expect(last.phase, last.message).toBe("done");
    expect(last.sha).toBe(forkTip);
    const clone = path.join(projects, "acme", "forked");
    expect(git(clone, "remote")).toBe("origin");
    expect(git(clone, "config", "branch.inspa/pr-9.inspaPushTo")).toBe("none");
    expect(last.notes?.join(" ")).toMatch(/fork Inspa can't push to/);
  });

  it("reuses the PR's worktree and fast-forwards it, keeping work that is not handed off", async () => {
    const { work, tip } = makeRepo("acme", "again", "feature/four");
    const link = parsePullLink({ owner: "acme", repo: "again", pr: 6, branch: "feature/four", headSha: tip });
    const first = await prepare(link);
    expect(first.last.phase).toBe("done");
    const newer = addCommit(work, "feature/four", "Second.tsx");
    const second = await prepare(parsePullLink({ ...link, headSha: newer }));
    expect(second.last.path).toBe(first.last.path);
    expect(second.last.sha).toBe(newer);
    expect(second.last.moved).toBe(false);
    // Local work in the worktree is never reset away.
    writeFileSync(path.join(first.last.path!, "Button.tsx"), "mine\n");
    git(first.last.path!, "commit", "--quiet", "-am", "designer");
    addCommit(work, "feature/four", "Third.tsx");
    const third = await prepare(link);
    expect(third.last.phase).toBe("done");
    expect(readFileSync(path.join(first.last.path!, "Button.tsx"), "utf8")).toBe("mine\n");
    expect(third.last.notes?.join(" ")).toMatch(/kept it as it was/);
  });

  it("says plainly when the branch is gone", async () => {
    makeRepo("acme", "gone", "feature/five");
    const link = parsePullLink({ owner: "acme", repo: "gone", pr: 8, branch: "feature/deleted" });
    const { last } = await prepare(link);
    expect(last.phase).toBe("failed");
    expect(last.message).toMatch(/no longer has this branch/);
  });
});

describe("describePull", () => {
  it("finds the clone and starts nothing", async () => {
    makeRepo("acme", "described", "feature/six");
    const clone = fresh("designer-described");
    git(clone, "clone", "--quiet", "https://github.com/acme/described.git", ".");
    const recentsFile = path.join(fresh("recents"), "recents.json");
    writeFileSync(recentsFile, JSON.stringify({ version: 1, projects: [{ path: clone, name: "d", lastOpened: new Date().toISOString(), framework: "vite" }] }));
    const before = git(clone, "for-each-ref");
    const link = parsePullLink({ owner: "acme", repo: "described", branch: "feature/six" });
    const d = await describePull(link, { api: null, token: null, recentsFile, root: projects, trustFile: path.join(tmp, "none.json") });
    expect(d.local).toEqual({ path: clone, dirty: false, from: "recents" });
    expect(d.trusted).toBe(false);
    expect(d.worktree).toContain(path.join("pull-requests", "acme", "described"));
    expect(git(clone, "for-each-ref")).toBe(before);
    expect(existsSync(d.worktree)).toBe(false);
  });
});
