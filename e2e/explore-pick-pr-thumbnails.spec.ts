// Playwright project `explore-pick-pr-thumbnails` (derived from this file, see e2e/projects.mjs): the PR says why
// (#1602 AC2; master doc › PF-Explore › Decide, Make it real; PM-Specs-DX › DX-15). On the demo with the fake agent:
// three takes drawn from marks, B picked with a criterion and reasons, Make it real, then Send to dev in push-only mode.
// The PR body carries an "Explored" section with three thumbnails, one per take, and B marked as picked.
//
// No GitHub: the remote's URL is a github.com one so the body links its pictures the way a real PR does, and git's
// `url.<bare>.pushInsteadOf` sends every push to a local bare repository instead. Starts `inspa` itself.
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

const GITHUB_URL = "https://github.com/acme/invoices.git";
const MARKS = [
  { kind: "box", x: 116, y: 100, w: 400, h: 64 },
  { kind: "note", at: { x: 130, y: 120 }, text: "Pick a plan" },
  { kind: "box", x: 116, y: 188, w: 192, h: 160 },
  { kind: "box", x: 324, y: 188, w: 192, h: 160 },
  { kind: "box", x: 116, y: 372, w: 400, h: 48 },
  { kind: "note", at: { x: 130, y: 390 }, text: "Continue" },
];

let tmp = "";
let bare = "";
let inspa: ChildProcess | undefined;
let base = "";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-explore-pick-pr-");
  bare = `${tmp}-remote.git`; // outside the copy: a session's steps snapshot its untracked files
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
  // pushInsteadOf, not insteadOf: `git remote get-url` keeps the github.com URL (the body links its pictures there).
  git(tmp, "config", `url.${bare}.pushInsteadOf`, GITHUB_URL);
  git(tmp, "remote", "add", "origin", GITHUB_URL);
  git(tmp, "push", "-q", "-u", "origin", "main");
  const started = await startInspa(tmp);
  inspa = started.child;
  base = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  if (bare) await removeDir(bare);
  expect(
    tmp && existsSync(tmp),
    `temp dir ${tmp} should be removed`,
  ).toBeFalsy();
});

test("explore, pick B with a reason, Make it real, Send to dev: the PR body's Explored section has three thumbnails", async ({
  request,
}) => {
  test.setTimeout(300_000);
  const url = (p: string) => new URL(p, base).toString();
  const headers = { origin: new URL(base).origin };
  const post = async (p: string, data: unknown) => {
    const res = await request.post(url(p), { headers, data, timeout: 180_000 });
    const text = await res.text();
    expect(res.status(), text).toBe(200);
    return JSON.parse(text) as Record<string, unknown>;
  };

  // Make it real only shoots the takes once the screenshot browser is up; a frame's first snapshot starts it.
  const snap = url("/api/frames/desk/snapshot?route=/&w=1280&h=800");
  await expect
    .poll(async () => (await request.get(snap)).status(), { timeout: 90_000 })
    .toBe(200);

  await post("/api/sketch-drafts", { marks: MARKS, takes: 3, name: "plans" });
  await post("/api/explore-drafts/plans-b/pick", {
    losers: ["plans-a", "plans-c"],
    why: "clearest plan cards",
    criteria: ["scannable"],
    reasons: { "plans-a": ["too busy"], "plans-c": ["button too far down"] },
  });
  await post("/api/explore-drafts/plans-b/make-real", {});

  const sent = await post("/api/session/handoff", { push: true });
  const handoff = sent["handoff"] as Record<string, unknown>;
  expect(handoff).toMatchObject({ pushed: true });
  const body = String(handoff["prBody"]);
  expect(body).toContain("Explored");
  expect(body).toContain("B (picked)");
  expect(body).toContain("scannable");
  const thumbs =
    body.match(/!\[take [ABC]\]\([^)]*explored-[^)]*\.png[^)]*\)/g) ?? [];
  expect(thumbs, body).toHaveLength(3);
  expect(body).not.toContain("couldn't be attached");
  // Each picture was pushed: the link's revision holds the file on the remote.
  for (const t of thumbs) {
    const m = /\/blob\/([^/]+)\/(.+)\?raw=true\)$/.exec(t);
    expect(m, t).toBeTruthy();
    expect(
      () =>
        git(
          bare,
          "cat-file",
          "-e",
          `${decodeURI(m![1]!)}:${decodeURI(m![2]!)}`,
        ),
      t,
    ).not.toThrow();
  }
});
