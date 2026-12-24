// Git and gh with Inspa's own GitHub sign-in: what is on the computer goes first, and the token is in nothing a command shows.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { CommandRunner } from "@inspa/core";
import { ghReviewReader, handoffProblem, parsePrView } from "@inspa/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGithubRunner } from "./github-runner.js";
import { githubAuthPath, writeGithubAuth } from "./launcher/github-auth.js";
import { fakeSecret } from "../test-secrets.js";

const TOKEN = fakeSecret("github-oauth", "runner0123456789runner0123456789abcd");
const NO_GH = { code: 127, stdout: "", stderr: "spawn gh ENOENT" };
const PRIVATE = { code: 128, stdout: "", stderr: "fatal: could not read Username for 'https://github.com': terminal prompts disabled" };

let dir: string;
let env: Record<string, string>;
let ran: Array<{ cmd: string; args: string[]; env?: Readonly<Record<string, string>> }>;
let asked: Array<{ method: string; path: string; body?: Record<string, unknown>; auth: string | null }>;
/** What the computer's own git and gh answer. */
let local: (cmd: string, args: string[], env?: Readonly<Record<string, string>>) => { code: number; stdout: string; stderr: string };
/** What GitHub answers. */
let github: (method: string, path: string) => [number, unknown];

const base: CommandRunner = async (cmd, args, opts) => {
  ran.push({ cmd, args, ...(opts.env ? { env: opts.env } : {}) });
  if (args[0] === "remote") return { code: 0, stdout: "git@github.com:acme/app.git\n", stderr: "" };
  return local(cmd, args, opts.env);
};
const fetchFake = (async (url: string, init: RequestInit) => {
  const at = new URL(url);
  const call = { method: init.method!, path: at.pathname + at.search };
  asked.push({ ...call, auth: new Headers(init.headers).get("authorization"), ...(init.body ? { body: JSON.parse(String(init.body)) } : {}) });
  const [status, body] = github(call.method, call.path);
  return new Response(JSON.stringify(body), { status });
}) as unknown as typeof fetch;

const run = (cmd: string, ...args: string[]) => createGithubRunner({ base, env, fetch: fetchFake })(cmd, args, { cwd: dir });
const signIn = () =>
  writeGithubAuth(githubAuthPath(env), { token: TOKEN, login: "ana", avatarUrl: null, scopes: ["repo"], api: "https://api.github.com", createdAt: "" });
const bodyFile = () => {
  const file = path.join(dir, "body.md");
  writeFileSync(file, "What changed");
  return file;
};

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "inspa-github-runner-"));
  env = { INSPA_CONFIG_DIR: dir };
  ran = [];
  asked = [];
  local = () => NO_GH;
  github = () => [404, { message: "Not Found" }];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("what is on the computer goes first", () => {
  it("a gh or a git that works is all that runs", async () => {
    signIn();
    local = () => ({ code: 0, stdout: "fine\n", stderr: "" });
    expect((await run("gh", "auth", "status")).stdout).toBe("fine\n");
    expect((await run("git", "push", "origin", "x")).stdout).toBe("fine\n");
    expect(ran).toHaveLength(2);
    expect(asked).toEqual([]);
  });

  it("signed out, a failure is the failure it was", async () => {
    expect(await run("gh", "--version")).toEqual(NO_GH);
    local = () => PRIVATE;
    expect(await run("git", "push", "origin", "x")).toEqual(PRIVATE);
    expect(asked).toEqual([]);
  });

  it("a failure that signing in can't mend is not tried again", async () => {
    signIn();
    local = () => ({ code: 1, stdout: "", stderr: "! [rejected] x -> x (non-fast-forward)" });
    expect((await run("git", "push", "origin", "x")).code).toBe(1);
    expect((await run("git", "commit", "-m", "x")).code).toBe(1);
    expect((await run("gh", "pr", "create")).code).toBe(1);
    expect(ran).toHaveLength(3);
    expect(asked).toEqual([]);
  });

  it("a token from another GitHub is not used", async () => {
    signIn();
    env.INSPA_GITHUB_API = "http://127.0.0.1:9";
    expect(await run("gh", "auth", "status")).toEqual(NO_GH);
    expect(asked).toEqual([]);
  });
});

describe("git with Inspa's sign-in", () => {
  it.each([PRIVATE.stderr, "git@github.com: Permission denied (publickey).", "Host key verification failed."])("runs again after: %s", async (stderr) => {
    signIn();
    local = (_cmd, _args, given) => (given ? { code: 0, stdout: "", stderr: "pushed" } : { code: 128, stdout: "", stderr });
    expect(await run("git", "push", "-u", "origin", "inspa/x")).toMatchObject({ code: 0 });
    const again = ran[1]!;
    expect(again.args).toContain("credential.helper=");
    expect(again.args).toContain("url.https://github.com/.insteadOf=git@github.com:");
    expect(again.args.slice(-4)).toEqual(["push", "-u", "origin", "inspa/x"]);
    expect(again.args.join(" ")).not.toContain(TOKEN);
    expect(again.env).toMatchObject({ INSPA_GIT_TOKEN: TOKEN, INSPA_GIT_ORIGIN: "https://github.com" });
  });
});

describe("gh answered by GitHub's API", () => {
  beforeEach(signIn);

  it("auth status: signed in, or not any more", async () => {
    github = () => [200, { login: "ana" }];
    expect(await run("gh", "auth", "status")).toMatchObject({ code: 0, stdout: "ana\n" });
    expect(asked).toEqual([{ method: "GET", path: "/user", auth: `Bearer ${TOKEN}` }]);
    github = () => [401, { message: "Bad credentials" }];
    const out = await run("gh", "auth", "status");
    expect(out.code).toBe(1);
    expect(handoffProblem(out.stderr)).toBe("sign-in");
  });

  it("repo create: on the account, or in an organization", async () => {
    github = (_method, path) => (path === "/user" ? [200, { login: "ana" }] : [201, { html_url: "https://github.com/x/notes" }]);
    expect(await run("gh", "repo", "create", "notes", "--private")).toMatchObject({ code: 0, stdout: "https://github.com/x/notes\n" });
    await run("gh", "repo", "create", "Ana/notes", "--public");
    await run("gh", "repo", "create", "acme/notes", "--private");
    expect(asked.filter((a) => a.method === "POST").map(({ path, body }) => [path, body])).toEqual([
      ["/user/repos", { name: "notes", private: true }],
      ["/user/repos", { name: "notes", private: false }],
      ["/orgs/acme/repos", { name: "notes", private: true }],
    ]);
    github = () => [422, { message: "Repository creation failed.", errors: [{ message: "name already exists on this account" }] }];
    const taken = await run("gh", "repo", "create", "notes", "--private");
    expect(taken.code).toBe(1);
    expect(taken.stderr).toContain("already exists");
  });

  it("repo view: what the account may do", async () => {
    const view = () => run("gh", "repo", "view", "acme/app", "--json", "viewerPermission", "--jq", ".viewerPermission");
    github = () => [200, { permissions: { admin: false, maintain: false, push: true, pull: true } }];
    expect((await view()).stdout).toBe("WRITE\n");
    github = () => [200, { permissions: { pull: true } }];
    expect((await view()).stdout).toBe("READ\n");
    github = () => [404, { message: "Not Found" }];
    expect(handoffProblem((await view()).stderr)).toBe("no-access");
    github = () => [
      403,
      { message: "Although you appear to have the correct authorization credentials, the `acme` organization has enabled OAuth App access restrictions" },
    ];
    expect(handoffProblem((await view()).stderr)).toBe("not-allowed");
  });

  const create = (...more: string[]) =>
    run("gh", "pr", "create", ...more, "--base", "main", "--head", "inspa/x", "--title", "Calmer", "--body-file", bodyFile());

  it("pr create: on the project's own repository, as a draft when asked", async () => {
    github = () => [201, { html_url: "https://github.com/acme/app/pull/7" }];
    expect(await create("--draft")).toEqual({ code: 0, stdout: "https://github.com/acme/app/pull/7\n", stderr: "" });
    expect(asked[0]).toMatchObject({
      method: "POST",
      path: "/repos/acme/app/pulls",
      body: { title: "Calmer", head: "inspa/x", base: "main", body: "What changed", draft: true },
    });
    await create();
    expect(asked[1]!.body).toMatchObject({ draft: false });
  });

  it("pr create: names the one that is open already, and says what GitHub didn't take", async () => {
    github = (method) =>
      method === "GET"
        ? [200, [{ html_url: "https://github.com/acme/app/pull/3" }]]
        : [422, { message: "Validation Failed", errors: [{ message: "A pull request already exists for acme:inspa/x." }] }];
    const open = await create();
    expect(open).toMatchObject({ code: 1, stderr: expect.stringMatching(/already exists[\s\S]*\/pull\/3$/) });
    expect(asked[1]!.path).toBe("/repos/acme/app/pulls?state=open&head=acme%3Ainspa%2Fx");
    github = () => [422, { message: "Validation Failed", errors: [{ resource: "PullRequest", field: "base", code: "invalid" }] }];
    expect(handoffProblem((await create()).stderr)).toBe("no-base");
  });

  it("pr view: reads as gh's own answer does", async () => {
    const commits = { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [{ name: "check", status: "COMPLETED", conclusion: "FAILURE" }] } } } }] };
    const pr = { number: 7, url: "https://github.com/acme/app/pull/7", state: "OPEN", reviewDecision: "APPROVED", title: "Calmer", isDraft: true, commits };
    github = () => [200, { data: { repository: { pullRequest: pr, pullRequests: { nodes: [pr] } } } }];
    for (const ref of [pr.url, "7", "inspa/x"]) {
      expect(parsePrView((await run("gh", "pr", "view", ref, "--json", "x")).stdout)).toEqual({
        number: 7,
        url: pr.url,
        state: "open",
        approved: true,
        title: "Calmer",
        draft: true,
        checks: { state: "failing", total: 1, failed: 1, failing: "check" },
      });
    }
    expect(asked.map((a) => a.body!.variables)).toEqual([
      { owner: "acme", name: "app", number: 7 },
      { owner: "acme", name: "app", number: 7 },
      { owner: "acme", name: "app", head: "inspa/x" },
    ]);
    github = () => [200, { data: { repository: { pullRequests: { nodes: [] } } } }];
    expect((await run("gh", "pr", "view", "inspa/x", "--json", "x")).code).toBe(1);
  });

  it("sending to engineers: the account, an issue, a fork and its clone", async () => {
    github = (method, at) => (at === "/user" ? [200, { login: "ana" }] : [method === "POST" ? 202 : 200, { html_url: `https://github.com${at}/1` }]);
    expect((await run("gh", "api", "user", "--jq", ".login")).stdout).toBe("ana\n");
    expect((await run("gh", "issue", "create", "--repo", "acme/web", "--title", "T", "--body-file", bodyFile())).stdout).toContain("/repos/acme/web/issues/1");
    expect((await run("gh", "repo", "fork", "acme/web", "--clone=false")).code).toBe(0);
    local = (cmd) => (cmd === "git" ? { code: 0, stdout: "", stderr: "" } : NO_GH);
    expect((await run("gh", "repo", "clone", "ana/web", "/tmp/x", "--", "--depth", "1")).code).toBe(0);
    expect(ran.at(-1)!.args).toEqual(["clone", "--depth", "1", "https://github.com/ana/web.git", "/tmp/x"]);
  });

  it("offline, and a command it doesn't know", async () => {
    github = () => {
      throw new Error(`secret ${TOKEN}`);
    };
    const out = await run("gh", "auth", "status");
    expect(handoffProblem(out.stderr)).toBe("offline");
    expect(JSON.stringify(out)).not.toContain(TOKEN);
    expect(await run("gh", "release", "create")).toEqual(NO_GH);
  });
});

it("the comments on a pull request are asked with the sign-in when there is no gh, and an error is no comments", async () => {
  signIn();
  const pullRequest = { state: "OPEN", comments: { nodes: [{ id: "c1", body: "Too loud", author: { login: "bo" }, createdAt: "2026-12-01T00:00:00Z" }] } };
  github = () => [200, { data: { repository: { pullRequest } } }];
  const read = ghReviewReader(createGithubRunner({ base, env, fetch: fetchFake }));
  expect((await read(dir, "https://github.com/acme/42/pull/7"))?.comments).toMatchObject([
    { id: "c1", said: [{ author: "bo", text: "Too loud" }], team: false },
  ]);
  expect(asked).toMatchObject([{ method: "POST", path: "/graphql", body: { variables: { owner: "acme", name: "42", number: 7 } }, auth: `Bearer ${TOKEN}` }]);
  github = () => [200, { errors: [{ message: "no" }] }];
  expect(await read(dir, "https://github.com/acme/app/pull/7")).toBeUndefined();
  expect(await read(dir, "https://gitlab.com/acme/app/pull/7")).toBeUndefined();
});
