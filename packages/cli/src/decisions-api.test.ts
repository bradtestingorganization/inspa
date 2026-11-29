/**
 * Decision memory's route (decisions-api.ts, #657): picks made through the real pick route (with criteria and votes)
 * and a flow-level pick kept on the explore ref come back from `GET /api/decisions`, valid against the protocol
 * command and searchable. The no-git-words check over every string is `decisions-words.test.ts`.
 */
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createExploreDraft, EditHistory, parseIntent, readIntent, recordDraftAsked, writePickIntent } from "@inspa/core";
import { findCommand, type Decision } from "@inspa/protocol";
import { createDecisionsApi } from "./decisions-api.js";
import { createEditRoutes } from "./edit-routes.js";
import { createProposalsApi } from "./proposals-api.js";
import { createSessionState, type SessionState } from "./session-state.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const DAY = 24 * 60 * 60 * 1000;

let dir: string;
let server: Server;
let base: string;
let session: SessionState;

async function write(rel: string, text: string): Promise<void> {
  await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
  await writeFile(path.join(dir, rel), text);
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-decisions-api-"));
  await write("package.json", JSON.stringify({ name: "app", dependencies: { react: "^19.0.0" } }));
  await write("src/App.tsx", "export function App() { return <main />; }\n");
  // Two screen drafts with three takes each, as + New screen and ×3 leave them.
  for (const slug of ["welcome", "invoices"]) {
    for (const l of ["A", "B", "C"]) await write(`inspa/drafts/${slug}/${l}.tsx`, `export default function T() { return <main>${l}</main>; }\n`);
  }
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Maya");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  recordDraftAsked(dir, "welcome", {
    prompt: "Calm first screen, one action",
    by: "Maya, with Claude Code",
    takes: [
      { letter: "A", summary: "stat-first" },
      { letter: "B", summary: "big preview" },
      { letter: "C", summary: "split" },
    ],
  });
  recordDraftAsked(dir, "invoices", {
    prompt: "Overdue invoices louder",
    by: "Maya, with Claude Code",
    takes: [
      { letter: "A", summary: "pill only" },
      { letter: "B", summary: "tinted row" },
      { letter: "C", summary: "grouped" },
    ],
  });
  session = createSessionState(dir);
  const routes = createEditRoutes({ root: dir, session, history: new EditHistory() }, [createProposalsApi, createDecisionsApi]);
  server = createServer((req, res) => {
    const p = new URL(req.url ?? "/", "http://x").pathname;
    if (!routes(req, res, p) && !session.handle(req, res)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await rm(dir, { recursive: true, force: true });
});

const pick = async (body: unknown) => {
  const res = await fetch(`${base}/api/prototypes/pick`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
};

const decisions = async (query = "") => {
  const res = await fetch(`${base}/api/decisions${query}`);
  expect(res.status).toBe(200);
  const body = await res.json();
  // The answer is the protocol command's shape.
  return findCommand("GET", "/api/decisions")!.response.parse(body) as { decisions: Decision[] };
};

/** A flow-level pick on session `s1` beside /invoices, kept the way `keepRejectedOptions` keeps one. */
async function flowPick() {
  const parent = { route: "/invoices", file: "src/App.tsx" };
  const a = await createExploreDraft(dir, "s1", {
    name: "status-a",
    parent,
    fidelity: "real",
    intent: { asked: "Status column clearer" },
    files: { "src/App.tsx": "export const A = 1;\n" },
    rejected: { pick: "status", option: "A", won: "B", reasons: ["icons alone confuse"], votes: 0 },
  });
  await writePickIntent(
    dir,
    "s1",
    "status",
    parseIntent(
      `---\ndraft: status\nstatus: picked B\nby: Sam, with Codex\ncriteria: [legibility]\npicked-at: ${new Date(Date.now() - 2 * DAY).toISOString()}\n---\n## Asked\n"Status column clearer"\n## Takes\nA  icons only   # rejected: icons alone confuse · explore/${a.id}\nB  word chips   # picked, reads at a glance\n## Votes\nB  Priya  # labels win\n`,
    ),
  );
}

describe("GET /api/decisions (#657)", () => {
  it("lists every pick with its losers and where they live, valid against the protocol", async () => {
    await pick({
      slug: "welcome",
      take: "B",
      why: "one clear action",
      rejected: { A: "too busy" },
      criteria: ["calm", "works on phone"],
      votes: [{ letter: "B", who: "Maya", reason: "calmest" }],
    });
    await pick({
      slug: "invoices",
      take: "B",
      why: "the tint reads from across the room",
      criteria: ["scannability"],
      votes: [
        { letter: "B", who: "Sam", reason: "scans fastest" },
        { letter: "A", who: "Priya" },
      ],
    });
    await flowPick();
    const before = git(dir, "status", "--porcelain");

    const { decisions: all } = await decisions();
    expect(all.map((d) => d.id).sort()).toEqual(["draft:invoices", "draft:welcome", "pick:s1:status"]);
    const welcome = all.find((d) => d.id === "draft:welcome")!;
    expect(welcome.criteria).toEqual(["calm", "works on phone"]);
    expect(welcome.votes).toEqual([{ letter: "B", who: "Maya", reason: "calmest" }]);
    expect(welcome.chosen).toEqual({ letter: "B", summary: "big preview", why: "one clear action" });
    expect(welcome.losers.map((l) => [l.letter, l.reasons, l.lives])).toEqual([
      ["A", ["too busy"], { kind: "draft", draft: "welcome", letter: "A" }],
      ["C", [], { kind: "draft", draft: "welcome", letter: "C" }],
    ]);
    expect(Date.now() - Date.parse(welcome.when!)).toBeLessThan(60_000);
    const flow = all.find((d) => d.id === "pick:s1:status")!;
    expect(flow.losers).toEqual([
      { letter: "A", summary: "icons only", reasons: ["icons alone confuse"], lives: { kind: "explore-draft", id: "status-a", session: "s1" } },
    ]);
    // Reading changed nothing git sees.
    expect(git(dir, "status", "--porcelain")).toBe(before);
  });

  it("searches by a word from a reason and narrows by screen or component", async () => {
    await pick({ slug: "welcome", take: "B", why: "one clear action" });
    await pick({ slug: "invoices", take: "B", why: "the tint reads from across the room" });
    await flowPick();
    expect((await decisions("?q=tint")).decisions.map((d) => d.id)).toEqual(["draft:invoices"]);
    expect((await decisions("?q=glance")).decisions.map((d) => d.id)).toEqual(["pick:s1:status"]);
    expect((await decisions("?q=LABELS")).decisions.map((d) => d.id)).toEqual(["pick:s1:status"]); // a vote's reason
    expect((await decisions("?screen=%2Finvoices")).decisions.map((d) => d.id)).toEqual(["pick:s1:status"]);
    expect((await decisions("?screen=welcome")).decisions.map((d) => d.id)).toEqual(["draft:welcome"]);
    expect((await decisions("?component=StatusPill")).decisions).toEqual([]);
  });

  it("links each pick to the History step it made, after any outside edits (E15 › PN-10)", async () => {
    const pickStep = async (body: unknown): Promise<number> => {
      const res = await fetch(`${base}/api/prototypes/pick`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const out = (await res.json()) as { step?: number };
      expect(res.status, JSON.stringify(out)).toBe(200);
      expect(typeof out.step).toBe("number");
      return out.step!;
    };
    // A step in the request is never taken: the link is the step the pick's own checkpoint became.
    const first = await pickStep({ slug: "welcome", take: "B", why: "one clear action", step: 99 });
    // An edit made outside inspa: the pick records it as its own step first, so the pick's step is one further on.
    await write("src/App.tsx", "export function App() { return <main>edited by hand</main>; }\n");
    const second = await pickStep({ slug: "invoices", take: "B", why: "the tint reads from across the room" });
    expect(second).toBe(first + 2);

    const { session: s } = (await (await fetch(`${base}/api/session`)).json()) as {
      session: { id: string; steps: Array<{ n: number; kind: string; prompt?: string }> };
    };
    const stepN = (n: number) => s.steps.find((x) => x.n === n);
    expect(stepN(first)?.prompt).toBe("Picked take B of welcome");
    expect(stepN(second - 1)?.kind).toBe("manual");
    expect(stepN(second)?.prompt).toBe("Picked take B of invoices");

    const { decisions: all } = await decisions();
    expect(all.find((d) => d.id === "draft:welcome")?.links).toEqual({ draft: "welcome", step: first, session: s.id });
    expect(all.find((d) => d.id === "draft:invoices")?.links).toEqual({ draft: "invoices", step: second, session: s.id });
    // The step number is in the file the step itself recorded.
    expect(readIntent(dir, "invoices")).toMatchObject({ pickedStep: second, pickedSession: s.id });
  });

  it("answers 405 for another method", async () => {
    const res = await fetch(`${base}/api/decisions`, { method: "POST", body: "{}" });
    expect(res.status).toBe(405);
  });
});
