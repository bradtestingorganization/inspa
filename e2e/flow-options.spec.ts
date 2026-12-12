// Playwright project `flow-options` (derived from this file, see e2e/projects.mjs): flow-level options, engine half
// (#258; master doc › PANEL-Actions P1-2 and the ditch-Figma gate test 7 "×3 on a 4-screen flow; mix A and C; every
// option shows its metrics; the pick and its reason are found by search", Decisions › "Losing options", C06). On a
// copy of Ledgerly with a 4-screen flow committed in it and the fake agent: ×3 over the whole flow (one branch per
// option, every screen changed, each option with its metrics), a mix of A (Invoices, Detail) and C (Pay, Done) that
// lands as one step, and every option, A, B and C, kept as a Rejected explore draft on `refs/inspa/explore/<session>`
// (C06 "Keep the mix", #1073), B with its reason, never in the working tree, `inspa/drafts/` or a branch. The pick and its reason are found by the
// daemon's search and by `searchDecisions` read straight from the repository (what a later run sees), the intent
// record says which screen came from which option, and Send to dev hands off the four screens only (no explore
// draft, no unpromoted `inspa/drafts/` file); starts `inspa`.
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { git, killTree, makeDemoCopy, product, removeDir, startInspa } from "./helpers";

type Core = typeof import("@inspa/core");

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";
let core: Core;

const SCREENS = ["Invoices", "Detail", "Pay", "Done"] as const;
const rel = (s: string) => `src/flow/${s}.tsx`;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  core = (await import(pathToFileURL(path.join(product, "packages/core/dist/index.js")).href)) as Core;
  tmp = makeDemoCopy(".e2e-flow-options-");
  // The flow: four screens, each a plain component whose line 4 is the <section> the options change.
  mkdirSync(path.join(tmp, "src", "flow"), { recursive: true });
  for (const s of SCREENS)
    writeFileSync(
      path.join(tmp, rel(s)),
      `export function ${s}() {\n  return (\n    <main className="flow">\n      <section className="flow-${s.toLowerCase()}">\n        <h1>${s}</h1>\n      </section>\n    </main>\n  );\n}\n`,
    );
  git(tmp, "add", "-A");
  git(tmp, "commit", "-q", "--no-gpg-sign", "-m", "Invoices flow: four screens");
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

interface Reply {
  status: number;
  body: Record<string, unknown>;
}
const call = (page: Page, method: string, p: string, body?: unknown): Promise<Reply> =>
  page.evaluate(
    async ([m, u, b]) => {
      const res = await fetch(u, { method: m, ...(b === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(b) }) });
      return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
    },
    [method, p, body] as const,
  );

interface Option {
  id: string;
  letter: string;
  branch: string;
  changedFiles: string[];
  outsideScope: string[];
  combinedFrom?: string[];
  metrics?: Record<string, number>;
}

test("gate 7: ×3 on a 4-screen flow, every option with metrics; mix A and C; A, B and C stay Rejected explore drafts; the pick is found by search", async ({
  page,
}) => {
  test.setTimeout(300_000);
  await page.goto(inspaUrl);
  const [first, ...rest] = SCREENS.map((s) => ({ target: { file: rel(s), line: 4, component: s } }));

  const options = await test.step("×3 over the whole flow: one branch per option, every screen changed, each with its metrics", async () => {
    const r = await call(page, "POST", "/api/variants", { prompt: "Make late invoices obvious across the flow", context: { ...first!, also: rest }, n: 3 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const variants = r.body["variants"] as Option[];
    expect(variants.map((v) => v.letter)).toEqual(["a", "b", "c"]);
    expect(new Set(variants.map((v) => v.branch)).size).toBe(3);
    for (const v of variants) {
      expect([...v.changedFiles].sort(), v.letter).toEqual(SCREENS.map(rel).sort());
      expect(v.outsideScope, v.letter).toEqual([]);
      // Every option shows its metrics (gate 7, E15 › RN-13): the check pass's on-system score at least.
      expect(typeof v.metrics?.["onSystem"], `${v.letter} metrics ${JSON.stringify(v.metrics)}`).toBe("number");
    }
    return variants;
  });
  const [a, b, c] = options;

  const mix = await test.step("mix sections: Invoices and Detail from A, Pay and Done from C", async () => {
    const r = await call(page, "POST", "/api/variants/combine", {
      picks: [
        { id: a!.id, hunks: [`${rel("Invoices")}#0`, `${rel("Detail")}#0`] },
        { id: c!.id, hunks: [`${rel("Pay")}#0`, `${rel("Done")}#0`] },
      ],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const combined = (r.body["variants"] as Option[]).find((v) => v.id === r.body["combined"])!;
    expect(combined.combinedFrom).toEqual(["a", "c"]);
    return combined;
  });

  const { session, kept } = await test.step("keep the mix: one step over the whole flow, A, B and C kept as Rejected explore drafts", async () => {
    const r = await call(page, "POST", "/api/variants/continue", {
      id: mix.id,
      keepRejected: "late-invoices",
      why: "overdue rows read at a glance",
      rejected: { b: "headline amount buries the overdue rows" },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body["keptError"]).toBeUndefined();
    const s = r.body["session"] as { id: string; steps: Array<{ kind: string }> };
    expect(s.steps.map((st) => st.kind)).toEqual(["manual", "variant"]);
    return { session: s, kept: r.body["kept"] as { ref: string; takes: Array<{ letter: string; verdict: string; explore?: string; files: string[] }> } };
  });

  await test.step("A, B and C are on refs/inspa/explore/<session> with every screen, and only there", async () => {
    expect(kept.ref).toBe(`refs/inspa/explore/${session.id}`);
    expect(git(tmp, "for-each-ref", "--format=%(refname)", "refs/inspa/explore/")).toBe(kept.ref);
    // C06: after a mix every option stays, the ones it took sections from too (#1073); their verdict says they were used.
    const takeB = kept.takes.find((t) => t.letter === "B")!;
    expect(takeB).toMatchObject({ verdict: "rejected", explore: "late-invoices-b" });
    expect(kept.takes.filter((t) => t.letter === "A" || t.letter === "C").map((t) => [t.verdict, t.explore])).toEqual([
      ["picked", "late-invoices-a"],
      ["picked", "late-invoices-c"],
    ]);
    const tree = git(tmp, "ls-tree", "-r", "--name-only", kept.ref).split("\n");
    for (const l of ["a", "b", "c"]) {
      for (const s of SCREENS) expect(tree).toContain(`late-invoices-${l}/${rel(s)}`);
      expect(git(tmp, "show", `${kept.ref}:late-invoices-${l}/${rel("Pay")}`)).toContain(`data-inspa-edit="${l}"`);
    }

    // Never in the working tree, inspa/drafts/, the index or a branch (Decisions › Losing options).
    expect(existsSync(path.join(tmp, "inspa", "drafts"))).toBe(false);
    expect(b, "option B was made").toBeDefined();
    expect(git(tmp, "branch", "--list", "inspa/*").trim()).toBe("");
    expect(git(tmp, "diff", "--cached", "--name-only")).toBe("");
    expect(git(tmp, "ls-files", "--others", "--exclude-standard")).toBe("");
    expect(git(tmp, "diff", "--name-only").split("\n").sort()).toEqual(SCREENS.map(rel).sort());
    // The mix landed on every screen: the agent writes the combined option from A's and C's sections (the fake
    // agent marks it with its own letter), and the session step is that option, nothing of B.
    for (const s of SCREENS) {
      const src = readFileSync(path.join(tmp, rel(s)), "utf8");
      expect(src, s).toContain(`data-inspa-edit="${mix.letter}"`);
      expect(src, s).not.toContain('data-inspa-edit="b"');
    }
  });

  await test.step("A, B and C are Rejected, against the mix; B with its reason; the intent record links every take", async () => {
    const losers = await core.rejectedOf(tmp, session.id, "late-invoices");
    expect(losers.map((r) => r.id).sort()).toEqual(["late-invoices-a", "late-invoices-b", "late-invoices-c"]);
    for (const r of losers) expect(r.rejected?.won).toBe("Detail from A, Invoices from A, Done from C, Pay from C");
    const rb = losers.find((r) => r.id === "late-invoices-b");
    expect(rb?.rejected?.reasons).toEqual(["headline amount buries the overdue rows"]);
    const intent = (await core.readPickIntent(tmp, session.id, "late-invoices"))!;
    const notes = intent.takes.map((t) => `${t.letter} ${t.note ?? ""}`);
    // Which section came from which option: the mix's screens, by option, on A's and C's takes.
    expect(intent.status).toBe("picked mix");
    for (const l of ["A", "C"])
      expect(notes.find((n) => n.startsWith(`${l} `))).toBe(
        `${l} picked: Detail from A, Invoices from A, Done from C, Pay from C, overdue rows read at a glance · explore/late-invoices-${l.toLowerCase()}`,
      );
    expect(notes.find((n) => n.startsWith("B "))).toBe("B rejected: headline amount buries the overdue rows · explore/late-invoices-b");
  });

  await test.step("the pick and its reason are found by search: the daemon's and the repository's own", async () => {
    const r = await call(page, "GET", "/api/decisions?q=glance");
    expect(r.status).toBe(200);
    const found = r.body["decisions"] as Array<{ id: string; losers: Array<{ letter: string; reasons: string[] }> }>;
    expect(found.map((d) => d.id)).toEqual([`pick:${session.id}:late-invoices`]);
    expect(found[0]!.losers.find((l) => l.letter === "B")?.reasons).toEqual(["headline amount buries the overdue rows"]);
    // What a later run sees: the decision read back from the repository, not the daemon's memory.
    const index = await core.listDecisions(tmp);
    expect(core.searchDecisions(index, { q: "buries" }).map((d) => d.id)).toEqual([`pick:${session.id}:late-invoices`]);
  });

  await test.step("Send to dev hands off the four screens only: no explore draft and no unpromoted draft", async () => {
    // An unpromoted draft in the working tree, as Make it real or a sketch would leave one (#45, #28).
    mkdirSync(path.join(tmp, "inspa", "drafts", "scratch"), { recursive: true });
    writeFileSync(path.join(tmp, "inspa", "drafts", "scratch", "A.tsx"), "export const A = () => null;\n");
    const base = git(tmp, "rev-parse", "HEAD");
    const r = await call(page, "POST", "/api/session/handoff", {});
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const handoff = r.body["handoff"] as { branch?: string };
    const handed = git(tmp, "diff", "--name-only", `${base}..${handoff.branch!}`).split("\n").sort();
    expect(handed).toEqual(SCREENS.map(rel).sort());
  });
});
