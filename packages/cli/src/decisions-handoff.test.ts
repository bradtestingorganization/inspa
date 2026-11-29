// Decision memory, engine half (#686; master doc › E15 › RN-13 Option criteria, PN-10 Decisions, P1-12): a ×3 pick
// made through the daemon's routes carries its criteria, the votes with their reasons, the pick's time and its History
// step; Send to dev (`POST /api/session/handoff`, the real handoffSession) lists the decision in the summary; and
// `GET /api/decisions` shows the criteria, the vote and the step. Real git, the fake agent, a mocked gh and preview.
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import * as core from "@inspa/core";
import type { CommandRunner, Decision, DevServerStarter, EditApiOptions } from "@inspa/core";
import { createVariantsApi, type VariantsApi } from "./api.js";
import { createDecisionsApi } from "./decisions-api.js";
import { createSessionState, type SessionState } from "./session-state.js";
// The shell's own git-word check (drafts' `packages/ui/src/modes/`), as decisions-words.test.ts uses it.
// eslint-disable-next-line inspa/package-boundaries
import { gitWordsIn } from "../../ui/src/modes/shell.js";

const FIXTURE = fileURLToPath(new URL("../../core/test/fixtures/basic", import.meta.url));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const context = { target: { file: "src/App.tsx", line: 7, component: "App" } };

let dir: string;
let repo: string;
let server: Server;
let base: string;
let api: VariantsApi;
let state: SessionState;
let bodies: string[];

/** Real git; `gh` opens a PR and the body it was given is kept, so the test reads the summary as sent. */
const run: CommandRunner = async (cmd, args, o) => {
  if (cmd === "gh") {
    if (args[0] === "--version") return { code: 0, stdout: "gh version 2.0.0", stderr: "" };
    if (args[0] === "auth") return { code: 0, stdout: "", stderr: "Logged in" };
    if (args[0] === "repo") return { code: 0, stdout: "WRITE\n", stderr: "" };
    const i = args.indexOf("--body");
    if (i >= 0) bodies.push(args[i + 1]!);
    const f = args.indexOf("--body-file");
    if (f >= 0) bodies.push(execFileSync("cat", [args[f + 1]!], { encoding: "utf8" }));
    return { code: 0, stdout: "https://github.com/acme/app/pull/9\n", stderr: "" };
  }
  if (cmd === "git" && args[0] === "push") return { code: 0, stdout: "", stderr: "" };
  return core.defaultRunner(cmd, args, o);
};

async function start() {
  state = createSessionState(repo, { resume: false });
  const startDevServer: DevServerStarter = async ({ port }) => ({ url: `http://localhost:${port}/`, stop: async () => undefined });
  api = createVariantsApi({
    root: repo,
    agent: () => {
      const fake = new core.FakeAgent();
      return { name: "fake", run: (task, o) => fake.run(task, o), plan: (req, o) => fake.plan(req, o), planEdit: (req, o) => fake.planEdit(req, o) };
    },
    beforeUrl: "http://localhost:5173/",
    startDevServer,
    session: state,
    basePreview: async () => ({ url: "http://localhost:6000/", stop: async () => undefined }),
    sessionHandoff: (s, o) => core.handoffSession(s, { ...o, run, screenshot: async () => undefined, gh: true }),
  });
  const decisions = createDecisionsApi({ root: repo } as EditApiOptions);
  server = createServer((req, res) => {
    const p = new URL(req.url ?? "/", "http://x").pathname;
    if (decisions(req, res, p)) return;
    void api.handle(req, res).then((handled) => {
      if (!handled) res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const post = (p: string, body: unknown) => fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-decisions-handoff-"));
  repo = path.join(dir, "repo");
  await cp(FIXTURE, repo, { recursive: true });
  await writeFile(path.join(repo, ".gitignore"), ".inspa/\n");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  git(repo, "config", "commit.gpgsign", "false");
  git(repo, "remote", "add", "origin", "https://github.com/acme/app.git");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  bodies = [];
});

afterEach(async () => {
  await api?.close();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  await rm(dir, { recursive: true, force: true });
});

it("a ×3 pick with criteria and a vote reason, then Send to dev: the summary lists the decision; /api/decisions has criteria, vote and step", async () => {
  await start();
  // The composer's criteria, set before ×3 runs (E15 › RN-13).
  const made = await post("/api/variants", { prompt: "Make the summary pop", context, n: 3, criteria: ["scannability", "fewer clicks"] });
  expect(made.status).toBe(200);
  const { variants } = (await made.json()) as { variants: { id: string; letter: string }[] };
  expect(variants.map((v) => v.letter)).toEqual(["a", "b", "c"]);

  const picked = await post("/api/variants/continue", {
    id: variants[1]!.id,
    keepRejected: "summary",
    why: "reads best",
    votes: [
      { letter: "b", who: "Sam", reason: "scans fastest" },
      { letter: "B", who: "Maya" },
      { letter: "a", who: "Lee", reason: "calmer" },
    ],
    rejected: { a: "too busy", C: "weak on phone" },
  });
  expect(picked.status).toBe(200);
  const reply = (await picked.json()) as { step: { n: number }; keptError?: string; kept?: unknown };
  expect(reply.keptError).toBeUndefined();
  expect(reply.kept).toBeDefined();
  const s = state.current()!;
  expect(reply.step.n).toBe(1);

  // GET /api/decisions: the criteria, the vote and the step.
  const listed = (await (await fetch(`${base}/api/decisions`)).json()) as { decisions: Decision[] };
  expect(listed.decisions).toHaveLength(1);
  const d = listed.decisions[0]!;
  expect(d).toMatchObject({ id: `pick:${s.id}:summary`, kind: "flow", asked: "Make the summary pop", chosen: { letter: "B", why: "reads best" } });
  expect(d.criteria).toEqual(["scannability", "fewer clicks"]);
  expect(d.votes).toEqual([
    { letter: "B", who: "Sam", reason: "scans fastest" },
    { letter: "B", who: "Maya" },
    { letter: "A", who: "Lee", reason: "calmer" },
  ]);
  expect(d.links).toEqual({ step: 1, session: s.id });
  expect(d.losers.map((l) => [l.letter, l.reasons, l.lives.kind])).toEqual([
    ["A", ["too busy"], "explore-draft"],
    ["C", ["weak on phone"], "explore-draft"],
  ]);
  // The pick has its own time, not the losers' creation time.
  expect(Date.now() - Date.parse(d.when!)).toBeLessThan(60_000);
  // Search finds it by a word of a vote's reason (PN-10).
  expect(((await (await fetch(`${base}/api/decisions?q=fastest`)).json()) as { decisions: Decision[] }).decisions).toHaveLength(1);

  // Send to dev: the summary carries a Decisions section, in the designer's words, with no git words.
  const handed = await post("/api/session/handoff", {});
  expect(handed.status).toBe(200);
  const result = (await handed.json()) as { handoff: { decisions?: Decision[]; prUrl: string | null } };
  expect(result.handoff.prUrl).toBe("https://github.com/acme/app/pull/9");
  expect(result.handoff.decisions?.map((x) => x.id)).toEqual([d.id]);
  expect(bodies).toHaveLength(1);
  const body = bodies[0]!;
  const section = body.slice(body.indexOf("## Decisions"), body.indexOf("## ", body.indexOf("## Decisions") + 3));
  expect(section).toContain("**Make the summary pop**");
  expect(section).toContain("Chose B");
  expect(section).toContain("Why: “reads best”");
  expect(section).toContain("Judged on: scannability, fewer clicks");
  expect(section).toContain("3 votes: B (Sam): “scans fastest”; B (Maya); A (Lee): “calmer”");
  expect(section).toContain("Not picked: A");
  expect(section).toContain("“too busy” (kept as an explore draft)");
  expect(section).toContain("“weak on phone” (kept as an explore draft)");
  expect(gitWordsIn(section)).toEqual([]);
}, 60_000);

it("a pick whose step is left out of the hand-off is not in its Decisions section", async () => {
  await start();
  const { variants } = (await (await post("/api/variants", { prompt: "Make the summary pop", context, n: 3, criteria: ["calm"] })).json()) as {
    variants: { id: string }[];
  };
  expect((await post("/api/variants/continue", { id: variants[0]!.id, keepRejected: "summary" })).status).toBe(200);
  // A second step, so the pick's step can be unticked.
  const s = await state.ensure();
  await writeFile(path.join(repo, "src", "Button.tsx"), "export const Button = () => <button>Two</button>;\n");
  await core.checkpoint(s, { kind: "prompt", prompt: "relabel the button", src: "src/Button.tsx:1", component: "Button" });

  const handed = await post("/api/session/handoff", { exclude: [1] });
  expect(handed.status).toBe(200);
  const result = (await handed.json()) as { handoff: { decisions?: Decision[] } };
  expect(result.handoff.decisions).toEqual([]);
  expect(bodies[0]).not.toContain("## Decisions");
}, 60_000);

it("refuses criteria and votes it can't keep, before anything changes", async () => {
  await start();
  expect((await post("/api/variants", { prompt: "Make the summary pop", context, n: 3, criteria: "calm" })).status).toBe(400);
  const { variants } = (await (await post("/api/variants", { prompt: "Make the summary pop", context, n: 3 })).json()) as { variants: { id: string }[] };
  const bad = await post("/api/variants/continue", { id: variants[0]!.id, keepRejected: "summary", votes: [{ letter: "7" }] });
  expect(bad.status).toBe(400);
  expect(state.current()?.cur ?? 0).toBe(0);
}, 60_000);
