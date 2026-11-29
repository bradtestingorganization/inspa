/**
 * The share-link snapshot routes (#445, FR-17) behind the real server and its guard. GitHub is a fake `get`, the push
 * goes to a local bare remote, and the build is a stand-in except where noted: nothing here reaches GitHub.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type Fixture,
  type GitHubGet,
  publishSnapshot,
  type PublishSnapshotOptions,
  type PublishSnapshotResult,
  serializeFixturesFile,
  SnapshotBuildError,
} from "@inspa/core";
import { shareSnapshotPublishCommand, shareSnapshotSupportCommand } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startInspaServer, type InspaServer } from "./server.js";
import { createShareSnapshotApi, SHARE_STATE_FILE, type ShareSnapshotApiOptions, snapshotGitEnv } from "./share-snapshot-api.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));
const GITHUB_REMOTE = "https://github.com/acme/ledgerly.git";
const frames = [
  { name: "Invoices · Data", route: "/invoices" },
  { name: "Invoices · Empty", route: "/invoices", search: "?state=empty" },
];

let dirs: string[];
let root: string;
let server: InspaServer | undefined;

const tmp = (prefix: string) => {
  const d = mkdtempSync(path.join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};

beforeEach(() => {
  dirs = [];
  root = tmp("inspa-share-api-");
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

async function start(opts: Omit<ShareSnapshotApiOptions, "root">): Promise<InspaServer> {
  const api = createShareSnapshotApi({ root, env: { INSPA_CONFIG_DIR: tmp("inspa-share-config-") }, token: () => null, ...opts });
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://x/", port: 0, projectRoot: root, api });
  return server;
}

const url = () => new URL("/api/share/snapshot", server!.url).href;
const support = () => fetch(url(), { headers: { "x-inspa-token": server!.token } });
const share = (body: unknown) =>
  fetch(url(), { method: "POST", headers: { "content-type": "application/json", "x-inspa-token": server!.token }, body: JSON.stringify(body) });

/** A fake GitHub: a public repo on Free, with Pages as given (null = off). */
function fakeGitHub(pages: null | { branch: string; path: string }, calls: string[] = []): GitHubGet {
  return async (p) => {
    calls.push(p);
    if (p === "/repos/acme/ledgerly") return { status: 200, body: { private: false, owner: { login: "acme", type: "User" } } };
    if (p === "/repos/acme/ledgerly/pages")
      return pages ? { status: 200, body: { build_type: "legacy", source: pages, html_url: "https://acme.github.io/ledgerly/" } } : { status: 404, body: {} };
    if (p === "/user") return { status: 200, body: { login: "acme", plan: { name: "free" } } };
    return { status: 404, body: {} };
  };
}
const PAGES_ON = { branch: "inspa-pages", path: "/" };

/** The designer accepted the public notice earlier. */
function acknowledge(): void {
  mkdirSync(path.join(root, ".inspa"), { recursive: true });
  writeFileSync(path.join(root, SHARE_STATE_FILE), JSON.stringify({ pagesPublicAcknowledged: true }));
}

const fixture = (from: string, urlPattern: string): Fixture => ({
  method: "GET",
  urlPattern,
  status: 200,
  headers: { "content-type": "application/json" },
  body: [{ id: 1 }],
  recordedAt: "2026-11-29T00:00:00.000Z",
  from,
});

describe("GET /api/share/snapshot", () => {
  it("says plainly when there is no remote, or it isn't on GitHub, and offers Live and Private", async () => {
    let remote: string | null = null;
    await start({ remoteUrl: async () => remote, get: fakeGitHub(PAGES_ON) });
    let body = shareSnapshotSupportCommand.response.parse(await (await support()).json());
    expect(body).toMatchObject({
      support: { ok: false, reason: "no-remote", fallbacks: ["live", "private"] },
      publicAcknowledged: false,
      repo: null,
      githubSignedIn: false,
    });
    if (body.support.ok) throw new Error("expected no support");
    expect(body.support.message).toMatch(/no git remote named origin/);
    expect(body.publicNotice).toMatch(/public to anyone with the link/);

    remote = "https://gitlab.com/acme/ledgerly.git";
    body = shareSnapshotSupportCommand.response.parse(await (await support()).json());
    expect(body.support).toMatchObject({ ok: false, reason: "not-github", fallbacks: ["live", "private"] });
  });

  it("asks GitHub: Pages off comes with the steps to turn it on; serving inspa-pages is ok", async () => {
    let pages: null | { branch: string; path: string } = null;
    const calls: string[] = [];
    const get: GitHubGet = (p) => fakeGitHub(pages, calls)(p);
    await start({ remoteUrl: async () => GITHUB_REMOTE, get });
    let body = shareSnapshotSupportCommand.response.parse(await (await support()).json());
    expect(body.repo).toEqual({ owner: "acme", repo: "ledgerly" });
    expect(body.support).toMatchObject({ ok: false, reason: "pages-off", canPublish: true });
    if (body.support.ok) throw new Error("expected pages-off");
    expect(body.support.steps?.[1]).toContain("https://github.com/acme/ledgerly/settings/pages");
    expect(calls).toContain("/repos/acme/ledgerly/pages");

    pages = { branch: "gh-pages", path: "/docs" };
    body = shareSnapshotSupportCommand.response.parse(await (await support()).json());
    expect(body.support).toMatchObject({ ok: false, reason: "other-source" });

    pages = PAGES_ON;
    body = shareSnapshotSupportCommand.response.parse(await (await support()).json());
    expect(body.support).toEqual({ ok: true, siteUrl: "https://acme.github.io/ledgerly/" });
  });

  it("a GitHub that can't be reached is a lookup failure with the fallbacks, not an error", async () => {
    await start({
      remoteUrl: async () => GITHUB_REMOTE,
      get: async () => {
        throw new TypeError("fetch failed");
      },
    });
    const body = shareSnapshotSupportCommand.response.parse(await (await support()).json());
    expect(body.support).toMatchObject({ ok: false, reason: "lookup-failed", fallbacks: ["live", "private"] });
    if (body.support.ok) throw new Error("expected a lookup failure");
    expect(body.support.message).toMatch(/^Can't reach GitHub\. Signing in with GitHub may let inspa see it\. Share a Live link/);
  });
});

describe("POST /api/share/snapshot", () => {
  it("refuses a body the schema refuses, without quoting it", async () => {
    await start({ remoteUrl: async () => GITHUB_REMOTE, get: fakeGitHub(PAGES_ON) });
    const res = await share({ title: "Ledgerly", frames: [{ name: "x", route: "//evil.test/secret-route-name" }] });
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({ ok: false, reason: "invalid-request" });
    expect(text).not.toContain("secret-route-name");
  });

  it("asks for the public notice first and asks GitHub nothing; once accepted it is remembered", async () => {
    const calls: string[] = [];
    const published: PublishSnapshotOptions[] = [];
    // Pages is off, so the accepted publish really pushes: a stand-in build, to a local bare remote.
    const remote = path.join(tmp("inspa-share-remote-"), "r.git");
    execFileSync("git", ["init", "-q", "--bare", remote]);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
    const build = async (outDir: string) => {
      mkdirSync(outDir, { recursive: true });
      writeFileSync(path.join(outDir, "index.html"), "<!doctype html><html><head></head><body>Ledgerly</body></html>");
    };
    await start({
      remoteUrl: async () => GITHUB_REMOTE,
      get: fakeGitHub(null, calls),
      publish: (o) => (published.push(o), publishSnapshot({ ...o, remote, build, env: new Map() })),
    });
    let res = await share({ title: "Ledgerly", frames });
    expect(res.status).toBe(200);
    let body = shareSnapshotPublishCommand.response.parse(await res.json());
    expect(body).toMatchObject({ ok: false, reason: "public-unacknowledged" });
    expect(calls).toEqual([]);
    expect(existsSync(path.join(root, SHARE_STATE_FILE))).toBe(false);

    // Accepted now: remembered. Pages is off, which doesn't block: GitHub's branch picker lists only branches that
    // exist, so this first snapshot creates inspa-pages and the reply says what the admin does next.
    res = await share({ title: "Ledgerly", frames, publicAcknowledged: true });
    body = shareSnapshotPublishCommand.response.parse(await res.json());
    if (!body.ok) throw new Error(`expected a publish: ${body.message}`);
    expect(body).toMatchObject({ ok: true, url: null, branch: "inspa-pages" });
    expect(body.pagesSetup?.url).toBe(`https://acme.github.io/ledgerly/s/${body.id}/`);
    expect(body.pagesSetup?.message).toMatch(/link works once a repo admin turns it on for "inspa-pages"/);
    expect(body.pagesSetup?.steps[0]).toContain("https://github.com/acme/ledgerly/settings/pages");
    expect(body.pagesSetup?.steps.at(-1)).toContain('Set Branch to "inspa-pages"');
    expect(execFileSync("git", ["ls-tree", "-r", "--name-only", "inspa-pages"], { cwd: remote, encoding: "utf8" })).toContain(`s/${body.id}/index.html`);
    expect(published).toHaveLength(2);
    expect(published[1]).toMatchObject({ support: { ok: false, reason: "pages-off", canPublish: true } });
    expect(JSON.parse(readFileSync(path.join(root, SHARE_STATE_FILE), "utf8"))).toEqual({ pagesPublicAcknowledged: true });
    expect(shareSnapshotSupportCommand.response.parse(await (await support()).json()).publicAcknowledged).toBe(true);
  });

  it("publishes with origin, synthetic fixtures only, and the sign-in for git on an https GitHub remote", async () => {
    mkdirSync(path.join(root, "inspa", "fixtures"), { recursive: true });
    writeFileSync(
      path.join(root, "inspa", "fixtures", "default.json"),
      serializeFixturesFile("default", [fixture("synthetic:sample invoices", "/api/invoices"), fixture("https://api.ledgerly.test", "/api/customers")]),
    );
    acknowledge();
    const token = ["test", "token", "value"].join("-");
    let seen: PublishSnapshotOptions | undefined;
    await start({
      remoteUrl: async () => GITHUB_REMOTE,
      get: fakeGitHub(PAGES_ON),
      token: () => token,
      publish: async (o): Promise<PublishSnapshotResult> => {
        seen = o;
        return {
          ok: true,
          id: "abcdabcdabcdabcdabcd",
          url: "https://acme.github.io/ledgerly/s/abcdabcdabcdabcdabcd/",
          files: 4,
          bytes: 10,
          ms: 5,
          commit: "c0ffee",
          branch: "inspa-pages",
          pruned: [],
          siteBytes: 10,
        };
      },
    });
    const res = await share({ title: "Ledgerly invoices", frames });
    const body = shareSnapshotPublishCommand.response.parse(await res.json());
    expect(body).toMatchObject({ ok: true, url: "https://acme.github.io/ledgerly/s/abcdabcdabcdabcdabcd/", fixturesLeftOut: 1 });
    expect(seen).toMatchObject({ root, remote: "origin", title: "Ledgerly invoices", frames, publicAcknowledged: true, support: { ok: true } });
    // The repo goes along: a Next export needs the site's address before it builds (#445).
    expect(seen!.repo).toEqual({ owner: "acme", repo: "ledgerly" });
    expect(seen!.fixtures!.map((f) => f.urlPattern)).toEqual(["/api/invoices"]);
    expect(seen!.gitEnv).toMatchObject({ INSPA_GIT_HOST: "github.com", INSPA_GIT_USER: "x-access-token", INSPA_GIT_TOKEN: token });
    expect(seen!.gitEnv!.GIT_ASKPASS).toBeTruthy();
  });

  it("one publish at a time; a failed build is a 422 with the token blanked", async () => {
    acknowledge();
    const token = ["test", "token", "value"].join("-");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let started!: () => void;
    const publishing = new Promise<void>((r) => (started = r));
    await start({
      remoteUrl: async () => GITHUB_REMOTE,
      get: fakeGitHub(PAGES_ON),
      token: () => token,
      publish: async () => {
        started();
        await gate;
        throw new SnapshotBuildError(`The app's build failed:\nfetch https://x-access-token:${token}@github.com failed`);
      },
    });
    const first = share({ title: "Ledgerly", frames });
    await publishing;
    const second = await share({ title: "Ledgerly", frames });
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ ok: false, reason: "busy" });
    release();
    const res = await first;
    expect(res.status).toBe(422);
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({ ok: false, reason: "build-failed" });
    expect(text).not.toContain(token);
    expect(text).toContain("***");
  });

  it("end to end with core: a snapshot lands on inspa-pages in the remote, and the project is untouched", { timeout: 60_000 }, async () => {
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
      }).trim();
    const bare = path.join(tmp("inspa-share-remote-"), "ledgerly.git");
    git(root, "init", "-q", "-b", "main");
    writeFileSync(path.join(root, "README.md"), "ledgerly\n");
    writeFileSync(path.join(root, ".gitignore"), ".inspa/\n");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "baseline", "--no-gpg-sign");
    git(root, "init", "-q", "--bare", bare);
    git(root, "remote", "add", "origin", bare);
    const build = async (outDir: string) => {
      mkdirSync(path.join(outDir, "assets"), { recursive: true });
      writeFileSync(path.join(outDir, "index.html"), '<!doctype html><html><head><script src="./assets/app.js"></script></head><body></body></html>');
      writeFileSync(path.join(outDir, "assets", "app.js"), 'document.body.textContent="Northwind Traders";');
    };
    // The GitHub side is faked by the remote URL the route asks GitHub about; the push goes to the real `origin`.
    await start({ remoteUrl: async () => GITHUB_REMOTE, get: fakeGitHub(PAGES_ON), publish: (o) => publishSnapshot({ ...o, build, env: new Map() }) });
    const res = await share({ title: "Ledgerly invoices", frames, publicAcknowledged: true });
    const body = shareSnapshotPublishCommand.response.parse(await res.json());
    if (!body.ok) throw new Error(body.message);
    expect(body.url).toBe(`https://acme.github.io/ledgerly/s/${body.id}/`);
    expect(body.fixturesLeftOut).toBe(0);
    const files = git(bare, "ls-tree", "-r", "--name-only", "inspa-pages").split("\n");
    expect(files).toEqual(
      expect.arrayContaining([
        ".nojekyll",
        `s/${body.id}/index.html`,
        `s/${body.id}/snapshot.json`,
        `s/${body.id}/app/index.html`,
        `s/${body.id}/app/assets/app.js`,
      ]),
    );
    expect(git(root, "status", "--porcelain")).toBe("");
    expect(git(root, "branch", "--list")).toBe("* main");
  });
});

describe("snapshotGitEnv", () => {
  it("gives git the sign-in only for an https github.com remote without credentials of its own", () => {
    const env = { INSPA_CONFIG_DIR: tmp("inspa-share-config-") };
    const token = ["test", "token", "value"].join("-");
    expect(snapshotGitEnv(GITHUB_REMOTE, token, env)).toMatchObject({ INSPA_GIT_TOKEN: token, INSPA_GIT_ORIGIN: "https://github.com" });
    expect(snapshotGitEnv(GITHUB_REMOTE, null, env)).toEqual({});
    expect(snapshotGitEnv("git@github.com:acme/ledgerly.git", token, env)).toEqual({});
    expect(snapshotGitEnv("https://gitlab.com/acme/ledgerly.git", token, env)).toEqual({});
    expect(snapshotGitEnv("http://github.com/acme/ledgerly.git", token, env)).toEqual({});
  });

  it("switches the credential helpers off, so none answers instead of askpass or stores the token", () => {
    const env = { INSPA_CONFIG_DIR: tmp("inspa-share-config-") };
    const token = ["test", "token", "value"].join("-");
    const gitEnv = snapshotGitEnv(GITHUB_REMOTE, token, env);
    expect(gitEnv).toMatchObject({ GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "credential.helper", GIT_CONFIG_VALUE_0: "" });
    // Added after the process's own GIT_CONFIG_* entries, not over them.
    expect(snapshotGitEnv(GITHUB_REMOTE, token, { ...env, GIT_CONFIG_COUNT: "2" })).toMatchObject({
      GIT_CONFIG_COUNT: "3",
      GIT_CONFIG_KEY_2: "credential.helper",
      GIT_CONFIG_VALUE_2: "",
    });
    // In real git: a repo whose config stores credentials ends with an empty helper, which resets the list.
    execFileSync("git", ["init", "-q"], { cwd: root });
    execFileSync("git", ["config", "credential.helper", "store"], { cwd: root });
    const helpers = execFileSync("git", ["config", "--get-all", "credential.helper"], { cwd: root, encoding: "utf8", env: { ...process.env, ...gitEnv } });
    expect(helpers.split("\n").slice(0, -1).at(-1)).toBe("");
  });
});
