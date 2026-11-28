// Open a pull request (#1668), against the real launcher (`inspa desktop`): the page is opened with a pull request in its
// address (what the desktop app's inspa:// link and `inspa open <pr url>` do), shows the confirmation, and only Open
// fetches the branch into a folder of its own, installs, starts the app and reaches the editor on that branch.
//   - the confirmation names repo, branch, author and "not a fork", says it runs this project's code, and focuses Cancel;
//     nothing is cloned or fetched before Open
//   - Open: the designer's own (dirty) copy is not changed; the PR's worktree is on the PR's newest commit; the
//     confirmation said the PR moved on since the link was made; the editor is reached
//   - a fork's pull request says FORK, and Cancel leaves nothing behind
//   - a trusted repository whose pull request GitHub will not show (403) gets the full warning and no trust box, and
//     after Open the commit that came is named before anything is installed
//   - a pull request that changes while the confirmation is on screen stops before the install and says so
//   - opening a pull request again after the designer's clone moved away keeps the work in the PR's folder: the
//     folder is named and nothing in it is touched
// Nothing reaches the network: "GitHub" is local bare repositories (git's `insteadOf` in the launcher's git config) and
// a fake API server; the package manager is a fake `npm` first on the launcher's PATH (launcher-open-pipeline.spec.ts).
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { expect, test } from "@playwright/test";
import { isWindows, removeDir } from "./helpers.js";
import { startLauncher, type E2eLauncher } from "./launcher-helpers.js";

test.skip(isWindows, "the fake package manager is a script with a shebang line");

const FAKE_NPM = `#!${process.execPath}
const argv = process.argv.slice(2);
if (argv.includes("--version")) { console.log("10.9.9"); process.exit(0); }
if (argv[0] === "run") {
  const kid = require("node:child_process").spawn(process.execPath, ["dev.mjs", ...argv.slice(argv.indexOf("--") + 1)], { stdio: "inherit" });
  kid.on("exit", (code) => process.exit(code ?? 1));
  return;
}
console.log("added 1 package in 1s");
require("node:fs").mkdirSync("node_modules", { recursive: true });
`;
const DEV = `import { createServer } from "node:http";
import { readFileSync } from "node:fs";
const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
const title = readFileSync("title.txt", "utf8").trim();
createServer((req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end("<!doctype html><title>" + title + "</title><h1>" + title + "</h1>"); }).listen(port, "localhost");
`;

let launcher: E2eLauncher;
let api: Server;
let tmp = "";
const shas: Record<string, string> = {};

const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...launcher.gitEnv } });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${r.stderr}`);
  return r.stdout.trim();
};

/** acme/site on "GitHub": main, a PR branch feature/bolder with two commits, and a fork PR under refs/pull/9/head. */
function makeGithub(): void {
  const work = join(tmp, "upstream");
  mkdirSync(work);
  writeFileSync(join(work, "vite.config.js"), "export default {};\n");
  writeFileSync(join(work, ".gitignore"), "node_modules\n.inspa\n");
  writeFileSync(join(work, "package.json"), JSON.stringify({ name: "site", private: true, type: "module", scripts: { dev: "node dev.mjs" }, dependencies: { "is-odd": "^1.0.0" } }));
  writeFileSync(join(work, "dev.mjs"), DEV);
  writeFileSync(join(work, "title.txt"), "Main page\n");
  git(work, "init", "-q", "-b", "main");
  git(work, "add", "-A");
  git(work, "commit", "-q", "-m", "first", "--no-gpg-sign");
  git(work, "checkout", "-q", "-b", "feature/bolder");
  writeFileSync(join(work, "title.txt"), "Bolder page\n");
  git(work, "commit", "-q", "-am", "bolder", "--no-gpg-sign");
  shas.linked = git(work, "rev-parse", "HEAD");
  writeFileSync(join(work, "title.txt"), "Bolder page, again\n");
  git(work, "commit", "-q", "-am", "bolder again", "--no-gpg-sign");
  shas.newest = git(work, "rev-parse", "HEAD");
  git(work, "checkout", "-q", "-b", "patch-1", "main");
  writeFileSync(join(work, "title.txt"), "Fork page\n");
  git(work, "commit", "-q", "-am", "fork", "--no-gpg-sign");
  shas.fork = git(work, "rev-parse", "HEAD");
  const bare = join(tmp, "github", "acme", "site.git");
  mkdirSync(join(tmp, "github", "acme"), { recursive: true });
  git(tmp, "clone", "-q", "--bare", work, bare);
  git(bare, "update-ref", "refs/pull/9/head", shas.fork);
  git(bare, "symbolic-ref", "HEAD", "refs/heads/main");
}

function pull(n: number, head: { ref: string; sha: string; repo: string }, user: string, base = "acme/site") {
  return { number: n, title: n === 12 ? "Bolder page" : "Fork page", state: "open", user: { login: user }, maintainer_can_modify: false, head: { ref: head.ref, sha: head.sha, repo: { full_name: head.repo } }, base: { ref: "main", repo: { full_name: base } } };
}

/** A repository of its own on "GitHub" (a copy of acme/site), so a test that moves things shares nothing with the others. */
function copyGithub(repo: string): string {
  const bare = join(tmp, "github", "acme", `${repo}.git`);
  git(tmp, "clone", "-q", "--bare", join(tmp, "github", "acme", "site.git"), bare);
  git(bare, "update-ref", "refs/pull/25/head", shas.fork!);
  return bare;
}

/** POST to the launcher from its own page (same origin), answering the reply's text. */
const post = (page: import("@playwright/test").Page, route: string, body: unknown) =>
  page.evaluate(async ([r, b]) => (await fetch(r as string, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) })).text(), [route, body] as const);

test.beforeAll(async () => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "inspa-open-pull-")));
  mkdirSync(join(tmp, "bin"));
  writeFileSync(join(tmp, "bin", "npm"), FAKE_NPM);
  chmodSync(join(tmp, "bin", "npm"), 0o755);
  api = createServer((req, res) => {
    req.resume();
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.url === "/api/repos/acme/site/pulls/12") return send(200, pull(12, { ref: "feature/bolder", sha: shas.newest!, repo: "acme/site" }, "dana"));
    if (req.url === "/api/repos/acme/site/pulls/9") return send(200, pull(9, { ref: "patch-1", sha: shas.fork!, repo: "eve/site" }, "eve"));
    // GitHub will not show this one (a private repository without a sign-in, or a spent rate limit, look the same).
    if (req.url === "/api/repos/acme/guarded/pulls/25") return send(403, { message: "Forbidden" });
    for (const repo of ["moving", "kept"]) {
      if (req.url === `/api/repos/acme/${repo}/pulls/12`) return send(200, pull(12, { ref: "feature/bolder", sha: shas.newest!, repo: `acme/${repo}` }, "dana", `acme/${repo}`));
    }
    return send(404, { message: "Not Found" });
  });
  await new Promise<void>((ok) => api.listen(0, "127.0.0.1", ok));
  launcher = await startLauncher({
    env: {
      PATH: `${join(tmp, "bin")}${delimiter}${process.env.PATH ?? ""}`,
      INSPA_GITHUB_API: `http://127.0.0.1:${(api.address() as AddressInfo).port}/api`,
      INSPA_PROJECTS_DIR: join(tmp, "Inspa"),
    },
  });
  // Every https://github.com/ address the launcher's git sees is the local bare repositories.
  appendFileSync(launcher.gitEnv.GIT_CONFIG_GLOBAL, `[url "file://${join(tmp, "github")}/"]\n\tinsteadOf = https://github.com/\n[protocol "file"]\n\tallow = always\n`);
  makeGithub();
});

test.afterAll(async () => {
  await launcher?.close();
  api?.closeAllConnections();
  await new Promise<void>((ok) => (api ? api.close(() => ok()) : ok()));
  if (tmp) await removeDir(tmp);
});

test("a pull request link: the confirmation, then Open reaches the editor on the PR's newest commit in a folder of its own", async ({ page }) => {
  test.setTimeout(240_000);
  // The designer already has the repository, with a change of their own that is not committed.
  const mine = join(tmp, "Inspa", "acme", "site");
  mkdirSync(join(tmp, "Inspa", "acme"), { recursive: true });
  git(tmp, "clone", "-q", "--single-branch", "--branch", "main", "https://github.com/acme/site.git", mine);
  writeFileSync(join(mine, "title.txt"), "My own unsaved idea\n");

  await page.goto(`${launcher.url}?pull=1&owner=acme&repo=site&pr=12&branch=feature%2Fbolder&sha=${shas.linked}&from=${encodeURIComponent("https://cloud.inspa.example")}`);
  const confirm = page.getByTestId("open-pull-confirm");
  await expect(confirm).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("open-pull-repo")).toHaveText("acme/site · pull request #12");
  await expect(page.getByTestId("open-pull-title")).toHaveText("“Bolder page”");
  await expect(page.getByTestId("open-pull-commit")).toHaveText(shas.newest!.slice(0, 7));
  await expect(page.getByTestId("open-pull-branch")).toHaveText("feature/bolder");
  await expect(page.getByTestId("open-pull-author")).toHaveText("@dana");
  await expect(page.getByTestId("open-pull-fork")).toHaveText("acme/site itself (not a fork)");
  await expect(page.getByTestId("open-pull-warning")).toContainText("runs this project's code on your computer");
  await expect(page.getByTestId("open-pull-moved")).toContainText(shas.newest!.slice(0, 7));
  await expect(page.getByTestId("open-pull-where")).toContainText(`your copy at ${mine}, which has changes that are not committed, is not changed`);
  await expect(page.getByTestId("open-pull-cancel")).toBeFocused();
  await page.screenshot({ path: test.info().outputPath("open-pull-confirm.png") });
  // Nothing was fetched before Open: the clone has no ref for the PR's branch yet.
  expect(git(mine, "for-each-ref", "refs/remotes/origin/feature/bolder")).toBe("");

  await page.getByTestId("open-pull-open").click();
  const origin = new URL(launcher.url).origin;
  await page.waitForURL((to) => to.origin !== origin, { timeout: 180_000, waitUntil: "commit" });

  const worktree = join(launcher.configDir, "pull-requests", "acme", "site", "pr-12");
  expect(git(worktree, "rev-parse", "HEAD")).toBe(shas.newest);
  expect(git(worktree, "rev-parse", "--abbrev-ref", "HEAD")).toBe("inspa/pr-12");
  expect(readFileSync(join(worktree, "title.txt"), "utf8")).toBe("Bolder page, again\n");
  // The designer's own copy: same branch, same unsaved change.
  expect(git(mine, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
  expect(readFileSync(join(mine, "title.txt"), "utf8")).toBe("My own unsaved idea\n");
  expect(git(mine, "config", "branch.inspa/pr-12.inspaPushBranch")).toBe("feature/bolder");
});

test("a fork's pull request says FORK, and Cancel leaves nothing behind", async ({ page }) => {
  await page.goto(`${launcher.url}?pull=1&owner=acme&repo=site&pr=9&sha=${shas.fork}`);
  await expect(page.getByTestId("open-pull-fork")).toHaveText("A FORK: eve/site, not acme/site", { timeout: 30_000 });
  await expect(page.getByTestId("open-pull-author")).toHaveText("@eve");
  await expect(page.getByTestId("open-pull-warning")).toContainText("Only open it if you trust");
  await expect(page.getByTestId("open-pull-cancel")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("open-pull")).toHaveCount(0);
  expect(new URL(page.url()).search).toBe("");
  expect(existsSync(join(launcher.configDir, "pull-requests", "acme", "site", "pr-9"))).toBe(false);
});

test("a trusted repository's pull request that GitHub will not show: the full warning, no trust box, and the commit named before anything is installed", async ({ page }) => {
  test.setTimeout(120_000);
  copyGithub("guarded");
  // The person trusted acme/guarded earlier. refs/pull/25/head holds a fork's commit; the link names no branch and no fork.
  writeFileSync(join(launcher.configDir, "trusted-repos.json"), JSON.stringify({ version: 1, repos: ["github.com/acme/guarded"] }));
  await page.goto(`${launcher.url}?pull=1&owner=acme&repo=guarded&pr=25`);
  await expect(page.getByTestId("open-pull-confirm")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("open-pull-author")).toHaveText("Unknown: Inspa could not check with GitHub");
  await expect(page.getByTestId("open-pull-fork")).toHaveText("Not checked: Inspa could not ask GitHub whether this is a fork");
  await expect(page.getByTestId("open-pull-commit")).toContainText("Not known yet");
  const warning = page.getByTestId("open-pull-warning");
  await expect(warning).toHaveText("Opening it runs this project's code on your computer: its install scripts and its dev server. Only open it if you trust the people who wrote it.");
  await expect(warning).not.toContainText("You trust");
  await expect(page.getByTestId("open-pull-trust")).toHaveCount(0);
  await expect(page.getByTestId("open-pull-cancel")).toBeFocused();
  await page.screenshot({ path: test.info().outputPath("open-pull-unchecked.png") });

  await page.getByTestId("open-pull-open").click();
  // The fork's commit was downloaded; the page names it and waits. Nothing was installed or started.
  const note = page.getByTestId("open-pull-note").first();
  await expect(note).toContainText(`Inspa downloaded commit ${shas.fork!.slice(0, 7)}`, { timeout: 60_000 });
  await expect(note).toContainText("Nothing has been installed or run yet");
  const worktree = join(launcher.configDir, "pull-requests", "acme", "guarded", "pr-25");
  expect(git(worktree, "rev-parse", "HEAD")).toBe(shas.fork);
  expect(existsSync(join(worktree, "node_modules"))).toBe(false);
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByTestId("open-pull")).toHaveCount(0);
  expect(existsSync(join(worktree, "node_modules"))).toBe(false);
});

test("a pull request that changes while the confirmation is on screen stops before the install and says so", async ({ page }) => {
  test.setTimeout(120_000);
  const bare = copyGithub("moving");
  // A link with no commit in it: the confirmation shows the commit GitHub gave.
  await page.goto(`${launcher.url}?pull=1&owner=acme&repo=moving&pr=12`);
  await expect(page.getByTestId("open-pull-commit")).toHaveText(shas.newest!.slice(0, 7), { timeout: 30_000 });
  // Someone pushes to the pull request's branch now.
  const pusher = join(tmp, "pusher");
  git(tmp, "clone", "-q", "--branch", "feature/bolder", bare, pusher);
  writeFileSync(join(pusher, "title.txt"), "Pushed while you were reading\n");
  git(pusher, "commit", "-q", "-am", "pushed meanwhile", "--no-gpg-sign");
  git(pusher, "push", "-q", "origin", "feature/bolder");
  const pushed = git(pusher, "rev-parse", "HEAD");

  await page.getByTestId("open-pull-open").click();
  const note = page.getByTestId("open-pull-note").first();
  await expect(note).toContainText("changed after you confirmed it", { timeout: 60_000 });
  await expect(note).toContainText(shas.newest!.slice(0, 7));
  await expect(note).toContainText(pushed.slice(0, 7));
  const worktree = join(launcher.configDir, "pull-requests", "acme", "moving", "pr-12");
  expect(git(worktree, "rev-parse", "HEAD")).toBe(pushed);
  expect(existsSync(join(worktree, "node_modules"))).toBe(false);
  await expect(page.getByRole("button", { name: "Continue" })).toBeVisible();
});

test("opening a pull request again after the clone moved away keeps the work in its folder and says where it is", async ({ page }) => {
  test.setTimeout(120_000);
  copyGithub("kept");
  const mine = join(tmp, "Inspa", "acme", "kept");
  mkdirSync(join(tmp, "Inspa", "acme"), { recursive: true });
  git(tmp, "clone", "-q", "--single-branch", "--branch", "main", "https://github.com/acme/kept.git", mine);
  await page.goto(launcher.url);
  const link = { host: "github.com", owner: "acme", repo: "kept", pr: 12 };
  expect(await post(page, "/api/launcher/pull/prepare", link)).toContain('"phase":"done"');
  const worktree = join(launcher.configDir, "pull-requests", "acme", "kept", "pr-12");
  // Work that is not handed off: a new file and an edit.
  writeFileSync(join(worktree, "unsent.txt"), "work\n");
  writeFileSync(join(worktree, "title.txt"), "My edit\n");
  renameSync(mine, `${mine}-moved`);

  await page.goto(`${launcher.url}?pull=1&owner=acme&repo=kept&pr=12`);
  await expect(page.getByTestId("open-pull-confirm")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("open-pull-open").click();
  const error = page.getByTestId("open-pull-error");
  await expect(error).toContainText(worktree, { timeout: 60_000 });
  await expect(error).toContainText("Inspa did not touch it");
  expect(readFileSync(join(worktree, "unsent.txt"), "utf8")).toBe("work\n");
  expect(readFileSync(join(worktree, "title.txt"), "utf8")).toBe("My edit\n");
  // Refused before the project was downloaded again.
  expect(existsSync(mine)).toBe(false);
});
