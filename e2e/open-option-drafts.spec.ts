// Playwright project `open-option-drafts` (derived from this file, see e2e/projects.mjs): ×3 with nothing selected
// (#1309, OP-3 drafts; master doc › PM-Specs-OP OP-3, PF-Explore Decide), on examples/ledgerly with INSPA_AGENT=fake,
// over the real daemon's routes (the decide strip across screens is the editor's #1270):
//   1. Nothing selected, ×3 "Make overdue louder everywhere": three options, each listing its screens with their takes;
//      each is an explore draft on the explore ref, and B's draft holds B's version of every screen it changed.
//   2. Before the pick, `git status` is clean.
//   3. Pick B: B's files change in one step, one Undo takes all of them back; A and C stay as explore drafts with the
//      reason the pick gave.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { designDir, git, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
  ],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-open-option-drafts-");
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

interface OptionSet {
  name: string;
  options: Array<{ label: string; draft?: string; screens: Array<{ route: string; files: string[] }>; files: string[] }>;
}

test("nothing selected, ×3: each option is an explore draft set across its screens, picked as one step", async ({ request }) => {
  test.setTimeout(300_000);
  const headers = { origin: new URL(baseUrl).origin };
  const api = (p: string) => new URL(p, baseUrl).toString();
  // The seeded canvas (inspa/) is the test's own; the ×3 must add nothing to what git status shows.
  const status = () => git(app, "status", "--porcelain");
  const clean = status();

  // 1. Three options, each listing its screens.
  const made = await request.post(api("/api/variants"), {
    headers,
    data: { prompt: "Make overdue louder everywhere", target: { kind: "open", visible: ["/dashboard", "/invoices"] }, n: 3 },
    timeout: 240_000,
  });
  expect(made.status(), await made.text()).toBe(200);
  const out = (await made.json()) as { variants: Array<{ id: string; letter: string; branch: string; changedFiles: string[] }>; optionSet?: OptionSet };
  const set = out.optionSet!;
  expect(set.options.map((o) => o.label)).toEqual(["A", "B", "C"]);
  for (const o of set.options) {
    expect(o.screens.length, `${o.label} lists its screens`).toBeGreaterThan(0);
    expect(o.draft, `${o.label} is an explore draft`).toBeTruthy();
  }
  const got = (await (await request.get(api("/api/variants"), { headers })).json()) as { optionSet?: OptionSet };
  expect(got.optionSet).toEqual(set);

  // Previewing B: B's explore draft holds B's version of every screen it changed.
  const b = set.options[1]!;
  const listed = (await (await request.get(api("/api/explore-drafts"), { headers })).json()) as { drafts: Array<{ id: string; files: string[] }> };
  expect(listed.drafts.map((d) => d.id).sort()).toEqual(set.options.map((o) => o.draft).sort());
  const bDraft = (await (await request.get(api(`/api/explore-drafts/${b.draft}`), { headers })).json()) as { files: Record<string, string> };
  const branchB = out.variants.find((v) => v.letter === "b")!.branch;
  for (const s of b.screens)
    for (const f of s.files) {
      const main = new Set(git(app, "show", `HEAD:${f}`).split("\n"));
      const changed = git(app, "show", `${branchB}:${f}`)
        .split("\n")
        .filter((l) => !main.has(l) && !l.startsWith("import "));
      expect(changed.length).toBeGreaterThan(0);
      for (const line of changed) expect(bDraft.files[f]).toContain(line);
    }

  // 2. Before the pick the working tree is as clean as before the ×3.
  expect(status()).toBe(clean);

  // 3. Pick B: one step; one Undo takes every file back; A and C stay as explore drafts with the reason.
  const vb = out.variants.find((v) => v.letter === "b")!;
  const before = new Map(vb.changedFiles.map((f) => [f, readFileSync(path.join(designDir(app), f), "utf8")]));
  const pick = await request.post(api("/api/variants/continue"), {
    headers,
    data: { id: vb.id, why: "loud but calm", rejected: { A: "too red", C: "too busy" } },
    timeout: 120_000,
  });
  expect(pick.status(), await pick.text()).toBe(200);
  const picked = (await pick.json()) as { kept?: { takes: Array<{ letter: string; verdict: string }> } };
  expect(picked.kept?.takes.map((t) => `${t.letter}:${t.verdict}`)).toEqual(["A:rejected", "B:picked", "C:rejected"]);
  for (const f of vb.changedFiles) expect(readFileSync(path.join(designDir(app), f), "utf8")).not.toBe(before.get(f));

  const after = (await (await request.get(api("/api/explore-drafts"), { headers })).json()) as {
    drafts: Array<{ id: string; rejected?: { option?: string; won?: string; reasons: string[] } }>;
  };
  expect(after.drafts.map((d) => [d.rejected?.option, d.rejected?.won, d.rejected?.reasons])).toEqual([
    ["A", "B", ["too red"]],
    ["C", "B", ["too busy"]],
  ]);

  const undo = await request.post(api("/api/session/undo"), { headers, data: {} });
  expect(undo.status(), await undo.text()).toBe(200);
  for (const f of vb.changedFiles) expect(readFileSync(path.join(designDir(app), f), "utf8")).toBe(before.get(f));
});
