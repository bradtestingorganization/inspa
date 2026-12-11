import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent, captureBaseline, fileDiffs, runEdit, snapshotTree, summarizeHunks, MAX_DIFF_FILE_BYTES } from "../index.js";

let repo: string;
let root: string; // a subfolder of the repo, like an app inside a monorepo
const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" }).toString();

beforeEach(async () => {
  repo = await mkdtemp(join(tmpdir(), "inspa-diff-test-"));
  root = join(repo, "app");
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(join(root, "src/A.tsx"), ["one", "two", "three", "four", "five", "six", "seven", "eight"].join("\n") + "\n");
  await writeFile(join(root, "src/B.tsx"), "b\n");
  await writeFile(join(root, "src/App.tsx"), "export function App() {\n  return (\n    <main>\n      <section>hi</section>\n    </main>\n  );\n}\n");
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
});
afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
});

describe("summarizeHunks", () => {
  it("counts lines and finds the first new-side changed line", () => {
    expect(summarizeHunks("@@ -3,3 +3,3 @@\n two\n-three\n+THREE\n four")).toEqual({ added: 1, removed: 1, line: 4 });
    expect(summarizeHunks("@@ -0,0 +1,2 @@\n+a\n+b")).toEqual({ added: 2, removed: 0, line: 1 });
    expect(summarizeHunks("@@ -1,2 +0,0 @@\n-a\n-b")).toEqual({ added: 0, removed: 2, line: 1 });
    expect(summarizeHunks("")).toEqual({ added: 0, removed: 0 });
  });
});

describe("fileDiffs", () => {
  it("diffs a clean file against HEAD, from a root inside the repo", async () => {
    const base = await captureBaseline(root, await snapshotTree(root));
    await writeFile(join(root, "src/A.tsx"), "one\ntwo\nthree\nfour\nFIVE\nsix\nseven\neight\n");
    const [d] = await fileDiffs(root, ["src/A.tsx"], base);
    expect(d).toMatchObject({ file: "src/A.tsx", status: "modified", added: 1, removed: 1, line: 5 });
    expect(d!.diff.startsWith("@@ -2,7 +2,7 @@")).toBe(true);
    expect(d!.diff).toContain("\n-five\n+FIVE\n");
    expect(d!.diff).not.toContain("diff --git");
  });

  it("sees a new draft (#28) like any other file, and nothing in the git-ignored .inspa/", async () => {
    await writeFile(join(repo, ".gitignore"), ".inspa/\n");
    git("add", ".gitignore");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "ignore");
    await mkdir(join(root, "inspa/drafts/welcome"), { recursive: true });
    await mkdir(join(root, ".inspa/prototypes"), { recursive: true });
    await writeFile(join(root, ".inspa/prototypes/old.tsx"), "export default () => null;\n");
    const base = await captureBaseline(root, await snapshotTree(root));
    await writeFile(join(root, "inspa/drafts/welcome/A.tsx"), "export default () => null;\n");
    const after = await snapshotTree(root);
    expect([...after.keys()]).toEqual(["inspa/drafts/welcome/A.tsx"]);
    const [d] = await fileDiffs(root, ["inspa/drafts/welcome/A.tsx"], base);
    expect(d).toMatchObject({ file: "inspa/drafts/welcome/A.tsx", status: "added", added: 1 });
  });

  it("diffs an already-dirty file against its pre-edit content, not HEAD", async () => {
    await writeFile(join(root, "src/B.tsx"), "b\nlocal\n");
    const base = await captureBaseline(root, await snapshotTree(root));
    await writeFile(join(root, "src/B.tsx"), "b\nlocal\nagent\n");
    const [d] = await fileDiffs(root, ["src/B.tsx"], base);
    expect(d).toMatchObject({ status: "modified", added: 1, removed: 0, line: 3 });
    expect(d!.diff).not.toContain("+local");
  });

  it("reports added, deleted, binary and too-large files", async () => {
    const base = await captureBaseline(root, await snapshotTree(root));
    await writeFile(join(root, "src/New.tsx"), "new\n");
    await unlink(join(root, "src/B.tsx"));
    await writeFile(join(root, "src/img.bin"), Buffer.from([0, 1, 2, 0, 255]));
    await writeFile(join(root, "src/big.txt"), "x".repeat(MAX_DIFF_FILE_BYTES + 1));
    const diffs = await fileDiffs(root, ["src/B.tsx", "src/New.tsx", "src/big.txt", "src/img.bin"], base);
    expect(diffs.map((d) => [d.file, d.status])).toEqual([
      ["src/B.tsx", "deleted"],
      ["src/New.tsx", "added"],
      ["src/big.txt", "added"],
      ["src/img.bin", "added"],
    ]);
    expect(diffs[0]).toMatchObject({ added: 0, removed: 1, diff: "@@ -1 +0,0 @@\n-b" });
    expect(diffs[1]).toMatchObject({ added: 1, removed: 0, line: 1 });
    expect(diffs[2]).toMatchObject({ truncated: true, diff: "" });
    expect(diffs[3]).toMatchObject({ binary: true, diff: "" });
  });
});

describe("runEdit diffs", () => {
  it("leaves node_modules/** out of an edit's files in a project with no .gitignore (#1455)", async () => {
    const fake = new FakeAgent();
    const agent: typeof fake = Object.assign(Object.create(fake) as FakeAgent, {
      async run(...args: Parameters<FakeAgent["run"]>) {
        // What Vite's dep optimizer writes while a turn runs.
        await mkdir(join(root, "node_modules/.vite/deps_temp_1a2b"), { recursive: true });
        await writeFile(join(root, "node_modules/.vite/deps_temp_1a2b/react.js"), "export default 1;\n");
        await mkdir(join(root, "node_modules/.vite/deps"), { recursive: true });
        await writeFile(join(root, "node_modules/.vite/deps/react.js"), "export default 1;\n");
        return fake.run(...args);
      },
    });
    const done = await runEdit({ root, selection: { src: "src/App.tsx:4:7", component: "App" }, prompt: "make it pop", agent }).result;
    expect(done.type).toBe("done");
    if (done.type !== "done") return;
    expect(done.files).toEqual(["src/App.tsx"]);
    expect(done.diffs!.map((d) => d.file)).toEqual(["src/App.tsx"]);
  });


  it("puts a per-file diff on the done event", async () => {
    const done = await runEdit({
      root,
      selection: { src: "src/App.tsx:4:7", component: "App" },
      prompt: "make it pop",
      agent: new FakeAgent(),
    }).result;
    expect(done.type).toBe("done");
    if (done.type !== "done") return;
    expect(done.diffs).toHaveLength(1);
    expect(done.diffs![0]).toMatchObject({ file: "src/App.tsx", status: "modified", line: 4 });
    expect(done.diffs![0]!.added).toBeGreaterThan(0);
    expect(done.diffs![0]!.diff).toContain('+      <section data-inspa-edit="a"');
  });
});
