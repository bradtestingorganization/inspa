// Playwright project `decisions-handoff` (derived from this file, see e2e/projects.mjs): decision memory's engine half (#686; master doc › E15 › RN-13 Option criteria, PN-10 Decisions, P1-12): on Ledgerly with the fake agent, ×3 with criteria from the composer, a pick with a vote reason, then Send to dev: the summary lists the decision with no git words, and `GET /api/decisions` shows the criteria, the vote and the step; starts `inspa` itself
//
// The composer's criteria field and the vote come from the editor and Cloud (#141); this spec sends the requests from
// the editor's own page, as they will. The demo copy has no remote, so Send to dev stops at the manual steps, which
// carry the summary to paste.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-decisions-handoff-");
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

/** Words the app never shows a designer unless "I ship code" is on (master doc › Terms). */
const GIT_WORDS = /\b(?:git|commits?|branch(?:es)?|push(?:ed)?|pull(?:ed)?|merges?|rebase|diffs?|refs?|HEAD|PRs?|pull requests?)\b/i;

interface Reply {
  status: number;
  body: Record<string, unknown>;
}
const call = (page: Page, method: string, path: string, body?: unknown): Promise<Reply> =>
  page.evaluate(
    async ([m, p, b]) => {
      const res = await fetch(p, { method: m, ...(b === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(b) }) });
      return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
    },
    [method, path, body] as const,
  );

interface Decision {
  id: string;
  criteria: string[];
  votes: Array<{ letter: string; who?: string; reason?: string }>;
  links: { step?: number; session?: string };
  chosen: { letter: string; why?: string };
  losers: Array<{ letter: string; reasons: string[] }>;
}

test("×3 with criteria, a pick with a vote reason, Send to dev: the summary lists the decision; /api/decisions has criteria, vote and step", async ({
  page,
}) => {
  test.setTimeout(300_000);
  await page.goto(inspaUrl);
  await expect(page.getByTestId("editor-session")).toHaveText("Original app", { timeout: 30_000 });
  const context = { target: { file: "src/billing/InvoiceTable.tsx", line: 14, component: "InvoiceTable" } };

  const made = await test.step("×3 on the Customer header, judged on scannability and fewer clicks", async () => {
    const r = await call(page, "POST", "/api/variants", { prompt: "Bolder header", context, n: 3, criteria: ["scannability", "fewer clicks"] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body as { variants: Array<{ id: string; letter: string }> };
  });
  expect(made.variants.map((v) => v.letter)).toEqual(["a", "b", "c"]);

  const step = await test.step("pick B with the vote and its reasons", async () => {
    const r = await call(page, "POST", "/api/variants/continue", {
      id: made.variants[1]!.id,
      keepRejected: "header",
      why: "reads best",
      votes: [
        { letter: "b", who: "Sam", reason: "scans fastest" },
        { letter: "a", who: "Lee" },
      ],
      rejected: { a: "too loud" },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body["keptError"]).toBeUndefined();
    return (r.body["step"] as { n: number }).n;
  });

  const decision = await test.step("GET /api/decisions shows the criteria, the vote and the step", async () => {
    const r = await call(page, "GET", "/api/decisions");
    expect(r.status).toBe(200);
    const list = r.body["decisions"] as Decision[];
    expect(list).toHaveLength(1);
    const d = list[0]!;
    expect(d.criteria).toEqual(["scannability", "fewer clicks"]);
    expect(d.votes).toEqual([
      { letter: "B", who: "Sam", reason: "scans fastest" },
      { letter: "A", who: "Lee" },
    ]);
    expect(d.links.step).toBe(step);
    expect(d.chosen).toMatchObject({ letter: "B", why: "reads best" });
    expect(d.losers.find((l) => l.letter === "A")?.reasons).toEqual(["too loud"]);
    return d;
  });

  await test.step("Send to dev: the summary has the Decisions section, with no git words", async () => {
    const r = await call(page, "POST", "/api/session/handoff", {});
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const handoff = r.body["handoff"] as { decisions?: Decision[]; manualSteps?: string };
    expect(handoff.decisions?.map((d) => d.id)).toEqual([decision.id]);
    const summary = handoff.manualSteps ?? "";
    const at = summary.indexOf("## Decisions");
    expect(at, "the summary has a Decisions section").toBeGreaterThan(-1);
    const section = summary.slice(at, summary.indexOf("\n## ", at + 3) > 0 ? summary.indexOf("\n## ", at + 3) : undefined);
    expect(section).toContain("**Bolder header");
    expect(section).toContain("Chose B");
    expect(section).toContain("Why: “reads best”");
    expect(section).toContain("Judged on: scannability, fewer clicks");
    expect(section).toContain("B (Sam): “scans fastest”");
    expect(section).toContain("“too loud” (kept as an explore draft)");
    expect(section).not.toMatch(GIT_WORDS);
  });
});
