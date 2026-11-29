import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PagesPushError, pushSnapshot, SNAPSHOT_RECORD } from "./git-publish.js";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
  }).trim();

let tmp: string;
let project: string;
let remote: string;

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "inspa-pages-test-"));
  remote = path.join(tmp, "remote.git");
  project = path.join(tmp, "app");
  git(tmp, "init", "-q", "--bare", remote);
  mkdirSync(project);
  git(project, "init", "-q", "-b", "main");
  writeFileSync(path.join(project, "index.html"), "<html></html>\n");
  git(project, "add", "-A");
  git(project, "commit", "-q", "-m", "app");
  git(project, "remote", "add", "origin", remote);
  git(project, "push", "-q", "origin", "main");
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const record = (id: string, createdAt: string) => ({ path: SNAPSHOT_RECORD, data: JSON.stringify({ id, createdAt }) });
const files = (id: string, createdAt: string, size = 10) => [
  { path: "index.html", data: "x".repeat(size) },
  { path: "app/a.js", data: `// ${id}` },
  record(id, createdAt),
];
const remoteFiles = () => git(remote, "ls-tree", "-r", "--name-only", "inspa-pages").split("\n");

describe("pushSnapshot (local bare remote)", () => {
  it("creates inspa-pages with s/<id>/ and .nojekyll, leaving the project's HEAD, index and files alone", async () => {
    // Uncommitted work in the project: staged and unstaged.
    writeFileSync(path.join(project, "index.html"), "<html>edited</html>\n");
    writeFileSync(path.join(project, "new.txt"), "staged\n");
    git(project, "add", "new.txt");
    const before = { head: git(project, "rev-parse", "HEAD"), status: git(project, "status", "--porcelain"), branch: git(project, "branch", "--show-current") };

    const r = await pushSnapshot({ repoDir: project, remote: "origin", id: "abcd2345", files: files("abcd2345", "2026-11-29T00:00:00.000Z") });

    expect(r.branch).toBe("inspa-pages");
    expect(r.pruned).toEqual([]);
    expect(git(remote, "rev-parse", "inspa-pages")).toBe(r.commit);
    expect(remoteFiles()).toEqual([".nojekyll", "s/abcd2345/app/a.js", "s/abcd2345/index.html", `s/abcd2345/${SNAPSHOT_RECORD}`]);
    expect({
      head: git(project, "rev-parse", "HEAD"),
      status: git(project, "status", "--porcelain"),
      branch: git(project, "branch", "--show-current"),
    }).toEqual(before);
    expect(readFileSync(path.join(project, "index.html"), "utf8")).toBe("<html>edited</html>\n");
    expect(git(project, "for-each-ref", "refs/inspa/")).toBe("");
    // main on the remote is untouched.
    expect(git(remote, "ls-tree", "-r", "--name-only", "main")).toBe("index.html");
  });

  it("adds to the branch on top of its tip, never forcing", async () => {
    const first = await pushSnapshot({ repoDir: project, remote, id: "first234", files: files("first234", "2026-11-01T00:00:00.000Z") });
    const second = await pushSnapshot({ repoDir: project, remote, id: "second23", files: files("second23", "2026-11-02T00:00:00.000Z") });
    expect(git(remote, "rev-parse", "inspa-pages^")).toBe(first.commit);
    expect(git(remote, "rev-parse", "inspa-pages")).toBe(second.commit);
    expect(remoteFiles().filter((f) => f.endsWith("index.html"))).toEqual(["s/first234/index.html", "s/second23/index.html"]);
  });

  it("starts over from the new tip when the branch moved meanwhile", async () => {
    await pushSnapshot({ repoDir: project, remote, id: "first234", files: files("first234", "2026-11-01T00:00:00.000Z") });
    // Another machine publishes from its own clone.
    const other = path.join(tmp, "other");
    git(tmp, "clone", "-q", remote, other);
    await pushSnapshot({ repoDir: other, remote: "origin", id: "theirs23", files: files("theirs23", "2026-11-02T00:00:00.000Z") });
    await pushSnapshot({ repoDir: project, remote, id: "mine2345", files: files("mine2345", "2026-11-03T00:00:00.000Z") });
    expect(remoteFiles().filter((f) => f.endsWith("index.html"))).toEqual(["s/first234/index.html", "s/mine2345/index.html", "s/theirs23/index.html"]);
  });

  it("prunes the oldest snapshots past 90% of the site limit; they stay in history", async () => {
    const limit = 3000; // prune past 2700 bytes
    const a = await pushSnapshot({
      repoDir: project,
      remote,
      id: "oldest23",
      files: files("oldest23", "2026-11-01T00:00:00.000Z", 1000),
      siteLimitBytes: limit,
    });
    await pushSnapshot({ repoDir: project, remote, id: "middle23", files: files("middle23", "2026-11-02T00:00:00.000Z", 1000), siteLimitBytes: limit });
    const c = await pushSnapshot({
      repoDir: project,
      remote,
      id: "newest23",
      files: files("newest23", "2026-11-03T00:00:00.000Z", 1000),
      siteLimitBytes: limit,
    });
    expect(c.pruned).toEqual(["oldest23"]);
    expect(c.siteBytes).toBeLessThanOrEqual(2700);
    expect(remoteFiles().filter((f) => f.endsWith("index.html"))).toEqual(["s/middle23/index.html", "s/newest23/index.html"]);
    expect(git(remote, "cat-file", "-t", `${a.commit}:s/oldest23/index.html`)).toBe("blob");
    expect(git(remote, "log", "-1", "--format=%B", "inspa-pages")).toContain("Pruned (kept in history): oldest23");
  });

  it("refuses a snapshot that alone doesn't fit, and bad ids or paths", async () => {
    await expect(pushSnapshot({ repoDir: project, remote, id: "huge2345", files: files("huge2345", "x", 5000), siteLimitBytes: 3000 })).rejects.toThrow(
      PagesPushError,
    );
    await expect(pushSnapshot({ repoDir: project, remote, id: "../up", files: [] })).rejects.toThrow(/Not a snapshot id/);
    await expect(pushSnapshot({ repoDir: project, remote, id: "abcd2345", files: [{ path: "../x", data: "" }] })).rejects.toThrow(/Not a snapshot file path/);
    expect(git(remote, "branch", "--list")).not.toContain("inspa-pages");
  });

  it("a push the remote refuses (a hook, a protected branch) says so instead of retrying as if the branch moved", async () => {
    const hook = path.join(remote, "hooks", "pre-receive");
    writeFileSync(hook, "#!/bin/sh\necho 'inspa-pages is protected' >&2\nexit 1\n", { mode: 0o755 });
    const err = await pushSnapshot({ repoDir: project, remote: "origin", id: "abcd2345", files: files("abcd2345", "2026-11-29T00:00:00.000Z") }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(PagesPushError);
    expect((err as Error).message).toMatch(/^Couldn't push to inspa-pages: .*inspa-pages is protected/s);
    expect((err as Error).message).not.toContain("kept moving");
  });
});
