import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyDraftsLocation,
  DRAFT_LOCATION_LABELS,
  DRAFTS_EXCLUDE_MARKER,
  DRAFTS_SIDE_BRANCH,
  draftsExcluded,
  draftsLocation,
  restoreDraftsFromSideBranch,
  setDraftsLocation,
  syncDraftsToSideBranch,
} from "./draft-location.js";

let root: string;

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}

function status(): string {
  return git("status", "--porcelain", "--untracked-files=all");
}

function writeDraft(name: string, file = "A.tsx", body = `export default function Draft() { return null; }\n`): string {
  const dir = path.join(root, "inspa", "drafts", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, file), body);
  return path.join(dir, file);
}

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "inspa-draft-location-"));
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  git("config", "commit.gpgsign", "false");
  writeFileSync(path.join(root, "README.md"), "app\n");
  git("add", "README.md");
  git("commit", "-q", "-m", "init");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("draftsLocation", () => {
  it("defaults to the project", () => {
    expect(draftsLocation(root)).toBe("project");
  });

  it("ignores a broken or unknown setting", () => {
    mkdirSync(path.join(root, "inspa"));
    writeFileSync(path.join(root, "inspa", "settings.json"), `{ "drafts": "cloud" }`);
    mkdirSync(path.join(root, ".inspa"));
    writeFileSync(path.join(root, ".inspa", "drafts-location.json"), "not json");
    expect(draftsLocation(root)).toBe("project");
  });

  it("has the three plain Settings labels", () => {
    expect(DRAFT_LOCATION_LABELS).toEqual({
      project: "With the project",
      "side-branch": "On a side branch",
      local: "On this computer only",
    });
  });

  it("refuses an unknown choice", async () => {
    await expect(setDraftsLocation(root, "cloud" as never)).rejects.toThrow(/Not a drafts location/);
  });
});

describe("local", () => {
  it("keeps inspa/drafts out of git status and brings it back on switch-back", async () => {
    const file = writeDraft("welcome");
    writeDraft("welcome", "intent.md", "---\ndraft: welcome\n---\n");
    expect(status()).toContain("inspa/drafts/welcome/A.tsx");

    expect(await setDraftsLocation(root, "local")).toBe("local");
    expect(draftsLocation(root)).toBe("local");
    // Nothing under inspa/ (nor .inspa/: it ignores itself) shows, and no committed file was written.
    expect(status()).toBe("");
    expect(existsSync(path.join(root, ".gitignore"))).toBe(false);
    expect(existsSync(path.join(root, "inspa", "settings.json"))).toBe(false);
    expect(await draftsExcluded(root)).toBe(true);
    // The draft is still on disk with its intent record.
    expect(existsSync(file)).toBe(true);
    expect(existsSync(path.join(root, "inspa", "drafts", "welcome", "intent.md"))).toBe(true);
    // A session step (git add -A) leaves it out.
    git("add", "-A", "--", ".");
    expect(git("diff", "--cached", "--name-only")).toBe("");

    expect(await setDraftsLocation(root, "project")).toBe("project");
    expect(await draftsExcluded(root)).toBe(false);
    expect(status()).toContain("inspa/drafts/welcome/A.tsx");
    expect(existsSync(file)).toBe(true);
  });

  it("adds its exclude line once and removes only its own lines", async () => {
    const exclude = path.join(root, ".git", "info", "exclude");
    mkdirSync(path.dirname(exclude), { recursive: true });
    writeFileSync(exclude, "# mine\n*.log");
    await setDraftsLocation(root, "local");
    await setDraftsLocation(root, "local");
    const text = readFileSync(exclude, "utf8");
    expect(text).toBe(`# mine\n*.log\n${DRAFTS_EXCLUDE_MARKER}\n/inspa/drafts/\n`);
    await setDraftsLocation(root, "project");
    expect(readFileSync(exclude, "utf8")).toBe("# mine\n*.log\n");
  });

  it("anchors the exclude line below a monorepo's top", async () => {
    const app = path.join(root, "apps", "web");
    mkdirSync(path.join(app, "inspa", "drafts", "welcome"), { recursive: true });
    writeFileSync(path.join(app, "inspa", "drafts", "welcome", "A.tsx"), "x\n");
    await setDraftsLocation(app, "local");
    expect(readFileSync(path.join(root, ".git", "info", "exclude"), "utf8")).toContain("/apps/web/inspa/drafts/\n");
    expect(status()).toBe("");
  });

  it("wins over the team's side branch on this machine", async () => {
    await setDraftsLocation(root, "side-branch");
    await setDraftsLocation(root, "local");
    expect(draftsLocation(root)).toBe("local");
    expect(JSON.parse(readFileSync(path.join(root, "inspa", "settings.json"), "utf8"))).toEqual({ drafts: "side-branch" });
  });
});

describe("side-branch", () => {
  it("commits the draft on inspa/workspace and leaves HEAD, its branch and the index alone", async () => {
    writeDraft("welcome");
    const shot = path.join(root, "inspa", "drafts", "welcome", "shots", "A.png");
    mkdirSync(path.dirname(shot), { recursive: true });
    writeFileSync(shot, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255, 10, 13]));
    const head = git("rev-parse", "HEAD");
    const headTree = git("rev-parse", "HEAD^{tree}");

    expect(await setDraftsLocation(root, "side-branch")).toBe("side-branch");

    expect(git("rev-parse", "HEAD")).toBe(head);
    expect(git("rev-parse", "HEAD^{tree}")).toBe(headTree);
    expect(git("rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(git("diff", "--cached", "--name-only")).toBe("");
    const files = git("ls-tree", "-r", "--name-only", DRAFTS_SIDE_BRANCH).split("\n");
    expect(files).toEqual(["inspa/drafts/welcome/A.tsx", "inspa/drafts/welcome/shots/A.png"]);
    expect(git("log", "--format=%s", DRAFTS_SIDE_BRANCH, "--", "inspa/drafts")).toBe("inspa: keep drafts on the side branch");
    // The first commit on the side branch has no parent (it is not built on the session branch).
    expect(git("rev-list", "--count", DRAFTS_SIDE_BRANCH)).toBe("1");
    // Drafts stay out of the session branch's steps; only the team setting shows.
    expect(status()).toBe("?? inspa/settings.json");
  });

  it("makes no commit when nothing changed, and a new one when a draft changes", async () => {
    const file = writeDraft("welcome");
    await setDraftsLocation(root, "side-branch");
    const tip = git("rev-parse", DRAFTS_SIDE_BRANCH);
    expect(await syncDraftsToSideBranch(root)).toEqual({});
    expect(git("rev-parse", DRAFTS_SIDE_BRANCH)).toBe(tip);

    writeFileSync(file, "export default function Draft() { return 1; }\n");
    const { commit } = await syncDraftsToSideBranch(root);
    expect(commit).toBeTruthy();
    expect(git("rev-parse", `${DRAFTS_SIDE_BRANCH}^`)).toBe(tip);
    expect(git("show", `${DRAFTS_SIDE_BRANCH}:inspa/drafts/welcome/A.tsx`)).toContain("return 1");
  });

  it("never drops a draft from the branch that is missing on disk", async () => {
    writeDraft("welcome");
    writeDraft("pricing");
    await setDraftsLocation(root, "side-branch");
    rmSync(path.join(root, "inspa", "drafts", "pricing"), { recursive: true });
    writeDraft("welcome", "B.tsx");
    await syncDraftsToSideBranch(root);
    expect(git("ls-tree", "-r", "--name-only", DRAFTS_SIDE_BRANCH).split("\n")).toEqual([
      "inspa/drafts/pricing/A.tsx",
      "inspa/drafts/welcome/A.tsx",
      "inspa/drafts/welcome/B.tsx",
    ]);
  });

  it("drops only the deleted drafts it is handed, and only when they are gone from disk (#431)", async () => {
    writeDraft("welcome");
    writeDraft("pricing");
    writeDraft("about");
    await setDraftsLocation(root, "side-branch");
    rmSync(path.join(root, "inspa", "drafts", "pricing"), { recursive: true });
    rmSync(path.join(root, "inspa", "drafts", "about"), { recursive: true });
    // welcome is still on disk, src/ is not a draft, ../ escapes: none of them leave the branch.
    const { commit } = await syncDraftsToSideBranch(root, "inspa: delete pricing", {
      removed: ["inspa/drafts/pricing", "inspa/drafts/welcome/A.tsx", "src/app.tsx", "inspa/drafts/../settings.json"],
    });
    expect(commit).toBeTruthy();
    expect(git("ls-tree", "-r", "--name-only", DRAFTS_SIDE_BRANCH).split("\n")).toEqual([
      "inspa/drafts/about/A.tsx",
      "inspa/drafts/welcome/A.tsx",
    ]);
  });

  it("two syncs at once both land: the slower one rebuilds on the new tip (#431)", async () => {
    writeDraft("welcome");
    await setDraftsLocation(root, "side-branch");
    writeDraft("pricing");
    writeDraft("about");
    const results = await Promise.all([1, 2, 3, 4].map((n) => syncDraftsToSideBranch(root, `sync ${n}`)));
    expect(results.some((r) => r.commit)).toBe(true);
    expect(git("ls-tree", "-r", "--name-only", DRAFTS_SIDE_BRANCH).split("\n")).toEqual([
      "inspa/drafts/about/A.tsx",
      "inspa/drafts/pricing/A.tsx",
      "inspa/drafts/welcome/A.tsx",
    ]);
    // Same moment, different files: a write that lands mid-race is never lost.
    const racing = syncDraftsToSideBranch(root, "a");
    writeDraft("team");
    await Promise.all([racing, syncDraftsToSideBranch(root, "b")]);
    expect(await syncDraftsToSideBranch(root)).toEqual({});
    expect(git("ls-tree", "-r", "--name-only", DRAFTS_SIDE_BRANCH)).toContain("inspa/drafts/team/A.tsx");
  });

  it("restores missing drafts from the branch on open, without overwriting what is on disk", async () => {
    writeDraft("welcome");
    const shot = path.join(root, "inspa", "drafts", "welcome", "shots", "A.png");
    mkdirSync(path.dirname(shot), { recursive: true });
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255, 10, 13]);
    writeFileSync(shot, png);
    writeDraft("pricing");
    await setDraftsLocation(root, "side-branch");

    rmSync(path.join(root, "inspa", "drafts", "welcome"), { recursive: true });
    writeFileSync(path.join(root, "inspa", "drafts", "pricing", "A.tsx"), "edited\n");

    expect(await applyDraftsLocation(root)).toBe("side-branch");
    expect(readFileSync(path.join(root, "inspa", "drafts", "welcome", "A.tsx"), "utf8")).toContain("Draft");
    expect(readFileSync(shot)).toEqual(png);
    expect(readFileSync(path.join(root, "inspa", "drafts", "pricing", "A.tsx"), "utf8")).toBe("edited\n");
    expect(await restoreDraftsFromSideBranch(root)).toEqual([]);
  });

  it("brings the branch's drafts back when switching to the project, and deletes nothing", async () => {
    writeDraft("welcome");
    await setDraftsLocation(root, "side-branch");
    rmSync(path.join(root, "inspa", "drafts", "welcome"), { recursive: true });
    writeDraft("later");

    expect(await setDraftsLocation(root, "project")).toBe("project");
    expect(existsSync(path.join(root, "inspa", "drafts", "welcome", "A.tsx"))).toBe(true);
    expect(existsSync(path.join(root, "inspa", "drafts", "later", "A.tsx"))).toBe(true);
    expect(await draftsExcluded(root)).toBe(false);
    // The branch is kept, and the team setting is gone (the default is never written as a key).
    expect(git("rev-parse", "--verify", "--quiet", DRAFTS_SIDE_BRANCH)).toBeTruthy();
    expect(JSON.parse(readFileSync(path.join(root, "inspa", "settings.json"), "utf8"))).toEqual({});
  });

  it("keeps the team's other settings", async () => {
    mkdirSync(path.join(root, "inspa"));
    writeFileSync(path.join(root, "inspa", "settings.json"), `{ "theme": "dark" }`);
    await setDraftsLocation(root, "side-branch");
    expect(JSON.parse(readFileSync(path.join(root, "inspa", "settings.json"), "utf8"))).toEqual({ theme: "dark", drafts: "side-branch" });
  });

  it("does nothing outside git", async () => {
    const plain = mkdtempSync(path.join(os.tmpdir(), "inspa-draft-location-nogit-"));
    try {
      mkdirSync(path.join(plain, "inspa", "drafts", "welcome"), { recursive: true });
      writeFileSync(path.join(plain, "inspa", "drafts", "welcome", "A.tsx"), "x\n");
      expect(await syncDraftsToSideBranch(plain)).toEqual({});
      expect(await restoreDraftsFromSideBranch(plain)).toEqual([]);
      expect(await setDraftsLocation(plain, "local")).toBe("local");
      expect(existsSync(path.join(plain, "inspa", "drafts", "welcome", "A.tsx"))).toBe(true);
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });
});
