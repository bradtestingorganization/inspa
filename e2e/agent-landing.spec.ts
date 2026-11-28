// Playwright project `agent-landing` (derived from this file, see e2e/projects.mjs): the landing check (#1592): a file saved while the agent runs moves the selected element; a by-line agent's edit on the neighbour is refused and undone, a by-source agent's edit lands; starts `inspa` itself
//
// E2E for #1592, the ticket's reproduction, with the fake agent held (INSPA_FAKE_HOLD_FILE, e2e/fake-hold.ts):
// select the Status header, prompt, and while the agent is held save the file with one new line at
// the top (an editor save, a formatter, another agent). Then release the agent.
//  1. An agent that goes by the line it was told (INSPA_FAKE_LOCATE=line) changes the element one
//     line above (the Due header). Inspa refuses the result: the prompt fails with a plain message, the agent's
//     change is undone, the other save stays, and no step is made.
//  2. An agent that finds the element by the source it was shown (the fake agent's default, and what
//     a real agent does) changes the Status header: the edit is accepted, as the ticket expects, as a
//     step of its own after a step of the other save, so Undo and Redo move the agent's change alone
//     (#1595). An agent that then rewrites the file from an earlier read (`fake:stale`) is refused.
// Every other wrong landing runs through the edit API in packages/cli/src/edit-landing.test.ts.
import { type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { fakeHold, type FakeHold } from "./fake-hold";
import { expectInApp, killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

const DONE_MS = 60_000;
const REL = "src/billing/InvoiceTable.tsx";
const SAVED = "// saved by someone else while the agent was working";
/**
 * A refused edit's message (#1592): it says the change was undone and, since #1761, names the copy of
 * the file as it was before the undo (under `.inspa/recovered/`). Checked by its meaning, not its exact
 * wording: where in the message the copy is named is a design decision of its own.
 */
const UNDONE = "The file changed while your agent was working, so the change was undone.";
function expectRefusedMessage(message: string): void {
  expect(message.startsWith(UNDONE)).toBe(true);
  // #1787: the copy is named on the first line, not below it.
  const copy = /\.inspa\/recovered\/\S+?\.tsx/.exec(message.split("\n")[0]!)?.[0];
  expect(copy, `no copy named in: ${message}`).toBeDefined();
  expect(existsSync(join(app, copy!))).toBe(true);
}

let app = "";
let hold: FakeHold | undefined;
let inspa: ChildProcess | undefined;
let original = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(() => {
  app = makeDemoCopy(".e2e-landing-");
  hold = fakeHold(app);
  original = readFileSync(join(app, REL), "utf8");
});

test.afterEach(async () => {
  if (inspa) await killTree(inspa);
  inspa = undefined;
});

test.afterAll(async () => {
  hold?.remove();
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

/** The Status header's line; the Due header is on the line above it, at the same column. */
const statusLine = (source: string) => source.split(/\r?\n/).findIndex((l) => l.includes(">Status</th>")) + 1;

test("a by-line agent lands on the neighbour: the prompt fails, its change is undone, the other save stays", async ({ page }) => {
  test.setTimeout(240_000);
  hold!.hold();
  const started = await startInspa(app, { ...hold!.env, INSPA_FAKE_LOCATE: "line" });
  inspa = started.child;
  const line = statusLine(original);
  const frame = page.frameLocator('iframe[title="Your app"]');
  await page.goto(new URL("/?view=editor", started.url).toString());
  const status = frame.getByRole("columnheader", { name: "Status" });
  await expectInApp(page, () => expect(status).toBeVisible({ timeout: 30_000 }));
  await expect(async () => {
    await status.click();
    await expect(page.getByTestId("selection-chip")).toContainText(`${REL}:${line}`, { timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  await page.getByLabel("Describe the change").fill("make this text red");
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  const entry = page.getByTestId("thread-entry").first();
  // The agent has its context (the element is at `line`) and is held before it reads the file.
  await expect(entry.getByTestId("thread-progress")).toContainText(`FakeAgent: editing ${REL}:${line}`, { timeout: 30_000 });

  // Someone else saves the file with a new first line; the selected element is now one line lower.
  writeFileSync(join(app, REL), `${SAVED}\n${original}`);
  hold!.release();

  await expect(entry).toHaveAttribute("data-status", "error", { timeout: DONE_MS });
  await expect(entry).toContainText(UNDONE);
  await expect(entry).toContainText(".inspa/recovered/");
  // The agent's change is gone (it was on the Due header); the other save is still there.
  expect(readFileSync(join(app, REL), "utf8")).toBe(`${SAVED}\n${original}`);
  const { session } = (await (await page.request.get(new URL("/api/session", started.url).toString())).json()) as { session: { steps: unknown[] } | null };
  expect((session?.steps ?? []).filter((s) => (s as { kind?: string }).kind === "prompt")).toHaveLength(0);
});

test("a by-source agent lands on the moved element: accepted as its own step, Undo and Redo leave the other save alone; a rewrite from an earlier read is refused", async ({ request }) => {
  test.setTimeout(240_000);
  writeFileSync(join(app, REL), original);
  hold!.hold();
  const started = await startInspa(app, hold!.env);
  inspa = started.child;
  const line = statusLine(original);
  const headers = { origin: new URL(started.url).origin };
  const url = (path: string) => new URL(path, started.url).toString();
  /** POST the prompt, and once the agent is held (it has its context) save the file and release it. */
  const editWhile = async (prompt: string, at: number, saved: string) => {
    hold!.hold();
    const before = ((await (await request.get(url("/api/session/thread"))).json()) as { entries: unknown[] }).entries.length;
    const posted = request.post(url("/api/edit"), {
      headers,
      data: { prompt, selection: { src: `${REL}:${at}:11`, component: "InvoiceTable", tag: "th", text: "Status" } },
      timeout: 120_000,
    });
    await expect(async () => {
      const thread = (await (await request.get(url("/api/session/thread"))).json()) as { entries: Array<{ progress: string[] }> };
      expect(thread.entries.length).toBeGreaterThan(before);
      expect(thread.entries.at(-1)?.progress.join("\n") ?? "").toContain(`FakeAgent: editing ${REL}:${at}`);
    }).toPass({ timeout: 30_000 });
    writeFileSync(join(app, REL), saved);
    await new Promise((r) => setTimeout(r, 500)); // a real agent writes seconds later
    hold!.release();
    return posted;
  };
  const read = () => readFileSync(join(app, REL), "utf8");

  const res = await editWhile("make this text red", line, `${SAVED}\n${original}`);
  expect(res.status(), await res.text()).toBe(200);
  const edited = read();
  const lines = edited.split(/\r?\n/);
  expect(lines[0]).toBe(SAVED);
  // The header moved down one line, and that is where the edit is: on it, and on nothing else.
  expect(lines[line]).toMatch(/<th data-inspa-edit="a"[^>]*>Status<\/th>/);
  expect(lines.filter((l) => l.includes("data-inspa-edit"))).toHaveLength(1);

  // #1595: the other save is its own step before the agent's, so Undo takes out the agent's change only.
  const steps = async () => ((await (await request.get(url("/api/session"))).json()) as { session: { cur: number; steps: Array<{ n: number; kind: string }> } }).session;
  expect((await steps()).steps.filter((x) => x.n > 0).map((x) => x.kind)).toEqual(["manual", "prompt"]);
  expect((await request.post(url("/api/session/undo"), { headers, data: {} })).status()).toBe(200);
  expect(read()).toBe(`${SAVED}\n${original}`);
  expect((await request.post(url("/api/session/redo"), { headers, data: {} })).status()).toBe(200);
  expect(read()).toBe(edited);

  // An agent that writes the whole file from what it read before a save would take the save out: refused.
  const theirs = `${edited}// a second save\n`;
  const stale = await editWhile("make this text red fake:stale", line + 1, theirs);
  expect(stale.status()).toBe(500);
  expectRefusedMessage(((await stale.json()) as { error: string }).error);
  expect(read()).toBe(theirs);
});
