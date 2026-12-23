// Playwright project `options-losers` with `--project options-losers`, else part of the shared `e2e` project (see
// e2e/projects.mjs): losing options kept as explore drafts (#594; master doc › Decisions › "Losing options", P1-2,
// FR-19, RN-8, RN-13). On a throwaway git copy of the demo, a session runs ×3 on the invoices page the way engine
// does (one branch per option, each from its own worktree), picks B, and hands the run to the built
// `keepRejectedOptions`. The losers A and C are on `refs/inspa/explore/<session>` (`git for-each-ref`) with their
// reasons and metrics, not in the working tree or `inspa/drafts/`; Make it real brings back exactly C.
//
// Starts no inspa and no browser: no server route calls `keepRejectedOptions` until engine's ×3 run (#258) does, so
// this drives the built `@inspa/core` (`packages/core/dist`) on a real repository, as html-export.spec.ts does.
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";
import { designDir, git, makeDemoCopy, product, removeDir } from "./helpers";

type Core = typeof import("@inspa/core");

let app = "";
let wt = "";
let core: Core;

const PAGE = "src/billing/InvoicesPage.tsx";

test.beforeAll(async () => {
  core = (await import(pathToFileURL(path.join(product, "packages/core/dist/index.js")).href)) as Core;
  app = makeDemoCopy(".e2e-options-losers-");
  wt = mkdtempSync(path.join(tmpdir(), "inspa-options-losers-wt-"));
});

test.afterAll(async () => {
  if (app) await removeDir(app);
  if (wt) await removeDir(wt);
});

test("pick B of ×3: A and C are explore drafts on the session's ref, not in the working tree; Make it real brings back C", async () => {
  const s = await core.createSession(app, { name: "Calmer invoices" });
  const base = git(app, "rev-parse", "HEAD");
  const original = readFileSync(path.join(designDir(app), PAGE), "utf8");
  const before = { status: git(app, "status", "--porcelain"), head: base, index: git(app, "ls-files", "-s") };

  // Engine's ×3: each option on its own branch, written in its own worktree.
  const looks: Record<string, string> = { a: "stat-first", b: "big-preview", c: "split" };
  for (const [l, look] of Object.entries(looks)) {
    const dir = path.join(wt, l);
    git(app, "worktree", "add", "-q", "-b", `inspa/invoices-${l}`, dir, base);
    writeFileSync(path.join(dir, PAGE), `${original}\n// option ${look}\n`);
    git(dir, "commit", "-q", "--no-gpg-sign", "-am", `option ${l}`);
  }

  const res = await core.keepRejectedOptions(app, {
    session: s.id,
    name: "invoices",
    prompt: "Make the invoices page calmer",
    options: [
      {
        letter: "a",
        direction: "Stat first",
        baseCommit: base,
        branch: "inspa/invoices-a",
        reasons: ["too busy"],
        votes: 1,
        metrics: { onSystem: 0.9, contrastIssues: 1 },
      },
      { letter: "b", direction: "Big preview", baseCommit: base, branch: "inspa/invoices-b" },
      {
        letter: "c",
        direction: "Split layout",
        baseCommit: base,
        branch: "inspa/invoices-c",
        why: "weak on phone",
        metrics: { bundleDeltaKb: 2, lcpDeltaMs: 30 },
      },
    ],
    picked: "b",
    why: "3 votes to 1",
    parent: { route: "/", file: PAGE },
  });

  // The losers are on refs/inspa/explore/<session>, and only there.
  expect(git(app, "for-each-ref", "--format=%(refname)", "refs/inspa/explore/")).toBe(`refs/inspa/explore/${s.id}`);
  const tree = git(app, "ls-tree", "-r", "--name-only", res.ref).split("\n");
  expect(tree).toEqual(["_picks/invoices/intent.md", "invoices-a/explore.json", `invoices-a/${PAGE}`, "invoices-c/explore.json", `invoices-c/${PAGE}`]);
  expect(git(app, "show", `${res.ref}:invoices-c/${PAGE}`)).toContain("// option split");

  // Not in the working tree, the index, HEAD or inspa/drafts/.
  expect({ status: git(app, "status", "--porcelain"), head: git(app, "rev-parse", "HEAD"), index: git(app, "ls-files", "-s") }).toEqual(before);
  expect(existsSync(path.join(designDir(app), "inspa", "drafts"))).toBe(false);
  expect(readFileSync(path.join(designDir(app), PAGE), "utf8")).toBe(original);

  // Rejected, with their reasons and metrics; the pick's intent says why each lost and where it lives.
  const losers = await core.rejectedOf(app, s.id, "invoices");
  expect(losers.map((r) => [r.id, r.rejected?.reasons, r.rejected?.metrics])).toEqual([
    ["invoices-a", ["too busy"], { onSystem: 0.9, contrastIssues: 1 }],
    ["invoices-c", ["weak on phone"], { bundleDeltaKb: 2, lcpDeltaMs: 30 }],
  ]);
  expect((await core.readPickIntent(app, s.id, "invoices"))!.takes.map((t) => `${t.letter} ${t.note ?? ""}`)).toEqual([
    "A rejected: too busy · explore/invoices-a",
    "B picked, 3 votes to 1",
    "C rejected: weak on phone · explore/invoices-c",
  ]);

  // Make it real brings back exactly C, as a plain draft that says what it lost to.
  const made = await core.makeExploreDraftReal(s, "invoices-c");
  expect(made).toMatchObject({ to: "draft", name: "invoices-c", cleared: true });
  expect(readdirSync(path.join(app, "inspa", "drafts"))).toEqual(["invoices-c"]);
  const intent = readFileSync(path.join(designDir(app), "inspa/drafts/invoices-c/intent.md"), "utf8");
  expect(intent).not.toMatch(/rejected/i);
  expect(intent).toContain("lost to invoices (B won): weak on phone; made real");
  expect((await core.listExploreDrafts(app, s.id)).map((r) => r.id)).toEqual(["invoices-a"]);

  for (const l of Object.keys(looks)) git(app, "worktree", "remove", "--force", path.join(wt, l));
});
