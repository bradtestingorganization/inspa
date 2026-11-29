import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { changedFiles, EditHistory, FakeAgent, handEditedFiles, readPickIntent, rejectedOf, type DevServerStarter, type EditTask } from "@inspa/core";
import { createVariantsApi, type HandoffRequest, type VariantsApi } from "./api.js";
import { createSessionState, type SessionState } from "./session-state.js";

const FIXTURE = fileURLToPath(new URL("../../core/test/fixtures/basic", import.meta.url));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const context = { target: { file: "src/App.tsx", line: 7, component: "App" } };

let dir: string;
let repo: string;
let server: Server;
let base: string;
let api: VariantsApi;
let handoffs: HandoffRequest[];
let stopped: number;
let tasks: EditTask[];
let planning = true;
/** FakeAgent delay for runs (#444: keeps a retry running while the test pokes the API). */
let agentDelay = 0;
let session: SessionState;
let history: EditHistory;

async function start(withHandoff = true) {
  session = createSessionState(repo);
  history = new EditHistory();
  const startDevServer: DevServerStarter = async ({ port }) => ({
    url: `http://localhost:${port}/`,
    stop: async () => void stopped++,
  });
  api = createVariantsApi({
    root: repo,
    agent: () => {
      const fake = new FakeAgent(agentDelay ? { delayMs: agentDelay } : {});
      return {
        name: "fake",
        run: (task, o) => (tasks.push(task), fake.run(task, o)),
        ...(planning ? { plan: (req, o) => fake.plan(req, o), planEdit: (req, o) => fake.planEdit(req, o) } : {}),
      };
    },
    beforeUrl: "http://localhost:5173/",
    startDevServer,
    session,
    history,
    handoff: withHandoff
      ? async (req) => {
          // Mocked handoff: no screenshots, push, or gh.
          handoffs.push(req);
          return { branch: req.branch, prUrl: "https://example.test/pr/1", screenshots: [] };
        }
      : undefined,
  });
  server = createServer((req, res) => {
    void api.handle(req, res).then((handled) => {
      if (!handled) res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const post = (p: string, body: unknown) => fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

// The fixture repo is committed once per file and copied for each test: the git processes are what cost
// seconds on a loaded CI box (#401).
let template: string;

beforeAll(async () => {
  template = await mkdtemp(path.join(tmpdir(), "inspa-api-template-"));
  await cp(FIXTURE, template, { recursive: true });
  git(template, "init", "-q", "-b", "main");
  git(template, "config", "user.email", "t@example.com");
  git(template, "config", "user.name", "T");
  // Hermetic commits: a machine-wide `commit.gpgsign` (as on the cloud agents) signs every commit the product makes (#549).
  git(template, "config", "commit.gpgsign", "false");
  git(template, "add", "-A");
  git(template, "commit", "-q", "-m", "init");
});

afterAll(async () => {
  await rm(template, { recursive: true, force: true });
});

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-api-"));
  repo = path.join(dir, "repo");
  await cp(template, repo, { recursive: true });
  handoffs = [];
  stopped = 0;
  tasks = [];
  planning = true;
  agentDelay = 0;
});

afterEach(async () => {
  await api?.close();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  await rm(dir, { recursive: true, force: true });
});

describe("POST /api/variants and /api/handoff", () => {
  it("creates 3 variants, hands off the picked one, and cleans up the rest", async () => {
    await start();
    const res = await post("/api/variants", { prompt: "Make the summary pop", context, n: 3 });
    expect(res.status).toBe(200);
    const { variants } = (await res.json()) as { variants: { id: string; branch: string; url: string }[] };
    expect(variants.map((v) => v.branch)).toEqual(["inspa/make-the-summary-pop-a", "inspa/make-the-summary-pop-b", "inspa/make-the-summary-pop-c"]);
    expect(variants.every((v) => /^http:\/\/localhost:\d+\/$/.test(v.url))).toBe(true);

    const listed = (await (await fetch(base + "/api/variants")).json()) as { variants: unknown[] };
    expect(listed.variants).toHaveLength(3);

    const picked = variants[1]!;
    const h = await post("/api/handoff", { id: picked.id, notes: "B reads best" });
    expect(h.status).toBe(200);
    expect(await h.json()).toMatchObject({ kept: picked.branch, handoff: { prUrl: "https://example.test/pr/1" } });

    expect(handoffs).toHaveLength(1);
    expect(handoffs[0]).toMatchObject({
      root: path.join(repo, ".inspa", "worktrees", picked.id),
      branch: picked.branch,
      baseRef: "main",
      beforeUrl: "http://localhost:5173/",
      afterUrl: picked.url,
      prompt: "Make the summary pop",
      notes: "B reads best",
      source: context.target,
      // #193: the PR names the option, says what changed, and crops the selected element.
      option: "b",
      sourceRoot: path.join(repo, ".inspa", "worktrees", picked.id),
      selector: expect.stringMatching(/^\[data-inspa-src/),
    });
    expect(typeof handoffs[0]!.summary).toBe("string");
    expect(stopped).toBe(3);
    expect(git(repo, "branch", "--list", "--format=%(refname:short)", "inspa/*").trim()).toBe(picked.branch);
    expect(existsSync(path.join(repo, ".inspa", "worktrees", variants[0]!.id))).toBe(false);
    expect(api.current()).toEqual([]);
  });

  it("says when the designer's uncommitted changes are not in the variants or the handoff (#192)", async () => {
    await start();
    const clean = (await (await post("/api/variants", { prompt: "clean", context, n: 1 })).json()) as Record<string, unknown>;
    expect(clean["uncommittedNote"]).toBeUndefined();

    await writeFile(path.join(repo, "src", "App.tsx"), "// edited, not committed\n");
    await writeFile(path.join(repo, "notes.txt"), "draft\n");
    const res = (await (await post("/api/variants", { prompt: "dirty", context, n: 1 })).json()) as {
      variants: { id: string }[];
      uncommittedFiles?: number;
      uncommittedNote?: string;
    };
    expect(res.uncommittedFiles).toBe(2);
    expect(res.uncommittedNote).toBe("Your uncommitted changes in 2 files are not included (variants start from HEAD).");
    const listed = (await (await fetch(base + "/api/variants")).json()) as Record<string, unknown>;
    expect(listed["uncommittedFiles"]).toBe(2);

    const h = (await (await post("/api/handoff", { id: res.variants[0]!.id })).json()) as Record<string, unknown>;
    expect(h["uncommittedNote"]).toContain("2 files");
  });

  it("a new variants request replaces the previous unpicked set", async () => {
    await start();
    await post("/api/variants", { prompt: "first", context, n: 2 });
    const res = await post("/api/variants", { prompt: "second", context, n: 1 });
    expect(res.status).toBe(200);
    expect(stopped).toBe(2);
    expect(git(repo, "branch", "--list", "--format=%(refname:short)", "inspa/*").trim()).toBe("inspa/second-a");
  });

  it("builds the full agent context from an overlay selection", async () => {
    await start();
    const selection = { src: "src/App.tsx:7:5", component: "App", props: { tone: "warm" } };
    const res = await post("/api/variants", { prompt: "Warmer", selection, n: 2 });
    expect(res.status).toBe(200);
    expect(tasks).toHaveLength(2);
    const ctx = tasks[0]!.context;
    expect(ctx.target).toMatchObject({ file: "src/App.tsx", line: 7, component: "App" });
    expect(ctx.props).toEqual({ tone: "warm" });
    expect(ctx.surroundingSource).toEqual(expect.any(String));
    expect(ctx.surroundingSource!.length).toBeGreaterThan(0);

    expect((await post("/api/variants", { prompt: "x", selection: {} })).status).toBe(400);
    expect((await post("/api/variants", { prompt: "x", selection: { src: "../outside.tsx:1:1" } })).status).toBe(400);
  });

  it("validates requests", async () => {
    await start();
    expect((await post("/api/variants", { context })).status).toBe(400);
    expect((await post("/api/variants", { prompt: "x" })).status).toBe(400);
    expect((await post("/api/variants", { prompt: "x", context, n: 0 })).status).toBe(400);
    expect((await post("/api/handoff", { id: "nope" })).status).toBe(404);
    expect((await post("/api/handoff", {})).status).toBe(400);
    const bad = await fetch(base + "/api/variants", { method: "POST", body: "not json" });
    expect(bad.status).toBe(400);
    expect((await fetch(base + "/api/handoff")).status).toBe(405);
    expect((await fetch(base + "/api/other")).status).toBe(404);
  });
});

describe("planned directions (#188)", () => {
  it("POST /api/variants/plan returns the directions without creating anything", async () => {
    await start();
    const res = await post("/api/variants/plan", { prompt: "denser", context, n: 2 });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { directions: { name: string; changes: string[] }[]; planned: boolean };
    expect(body.planned).toBe(true);
    expect(body.directions.map((d) => d.name)).toEqual(["Warm", "Cool"]);
    expect(api.current()).toEqual([]);
    expect(git(repo, "branch", "--list", "inspa/*")).toBe("");
  });

  it("POST /api/variants plans first, gives each run its direction, and returns what each changed", async () => {
    await start();
    const res = await post("/api/variants", { prompt: "denser", context, n: 2, slug: "dense" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      variants: { direction: { name: string }; outsideScope: string[]; diffs: { file: string }[]; findings?: unknown[] }[];
      plan: { planned: boolean; note?: string };
    };
    expect(body.plan).toEqual({ planned: true });
    expect(body.variants.map((v) => v.direction.name)).toEqual(["Warm", "Cool"]);
    expect(tasks.map((t) => t.direction?.name).sort()).toEqual(["Cool", "Warm"]);
    expect(body.variants[0]!.outsideScope).toEqual([]);
    expect(body.variants[0]!.diffs.map((d) => d.file)).toEqual(["src/App.tsx"]);
    expect(Array.isArray(body.variants[0]!.findings)).toBe(true);
    // #524: each tile says which model ran it and how long it took.
    for (const v of body.variants as unknown as Array<{ model: string; elapsedMs: number }>) {
      expect(v.model).toBe("default");
      expect(v.elapsedMs).toBeGreaterThanOrEqual(0);
    }
  });

  it("runs the designer's edited directions as given; n is their count", async () => {
    await start();
    const directions = [
      { name: "Mine", changes: ["bigger header"] },
      { name: "Yours", changes: [] },
      { name: "Theirs", changes: ["zebra rows"] },
    ];
    const res = await post("/api/variants", { prompt: "denser", context, n: 2, slug: "edited", directions });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { variants: { direction: { name: string } }[] };
    expect(body.variants.map((v) => v.direction.name)).toEqual(["Mine", "Yours", "Theirs"]);
    expect(tasks.find((t) => t.direction?.name === "Mine")!.direction!.changes).toEqual(["bigger header"]);
    const bad = await post("/api/variants", { prompt: "x", context, directions: [{ changes: [] }] });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toMatch(/Bad "directions"/);
  });

  it("an agent that can't plan falls back to distinct takes, with a note", async () => {
    planning = false;
    await start();
    const res = await post("/api/variants", { prompt: "denser", context, n: 2, slug: "noplan" });
    const body = (await res.json()) as { plan: { planned: boolean; note: string }; variants: { direction: { name: string } }[] };
    expect(body.plan.planned).toBe(false);
    expect(body.plan.note).toMatch(/Couldn't plan distinct directions/);
    expect(body.variants.map((v) => v.direction.name)).toEqual(["Option A", "Option B"]);
    const list = (await (await fetch(base + "/api/variants")).json()) as { plan: { planned: boolean } };
    expect(list.plan.planned).toBe(false);
  });
});

describe("Plan first (#736)", () => {
  it("POST /api/edit-plan returns a plan and questions without editing or creating anything", async () => {
    await start();
    const before = await readFile(path.join(repo, "src", "App.tsx"), "utf8");
    const res = await post("/api/edit-plan", { prompt: "make this page feel more premium", context });
    expect(res.status).toBe(200);
    const { plan } = (await res.json()) as { plan: { steps: string[]; files: string[]; components: string[]; tokens: string[]; questions: string[] } };
    expect(plan.steps).toHaveLength(2);
    expect(plan.files).toEqual(["src/App.tsx"]);
    expect(plan.components).toEqual(["App"]);
    expect(plan.questions).toHaveLength(1);
    expect(await readFile(path.join(repo, "src", "App.tsx"), "utf8")).toBe(before);
    expect(tasks).toEqual([]);
    expect(api.current()).toEqual([]);
  });

  it("answers 422 with why when the agent can't plan", async () => {
    planning = false;
    await start();
    const res = await post("/api/edit-plan", { prompt: "premium", context });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toMatch(/can't plan before editing/);
  });

  it("POST /api/variants with an approved plan runs it N ways, and Retry keeps the plan", async () => {
    await start();
    const plan = { steps: ["Bolder header", "Accent links"], answers: [{ question: "Zebra?", answer: "no" }] };
    const res = await post("/api/variants", { prompt: "premium", context, n: 2, slug: "planned", plan });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { plan: { planned: boolean; note: string }; variants: { id: string; direction: { name: string } }[] };
    expect(body.variants.map((v) => v.direction.name)).toEqual(["Option A", "Option B"]);
    expect(body.plan.note).toMatch(/approved 2-step plan/);
    expect(tasks).toHaveLength(2);
    expect(tasks.every((t) => t.plan?.steps.join("|") === "Bolder header|Accent links" && t.plan.answers?.length === 1)).toBe(true);
    const retry = await post("/api/variants/regenerate", { id: body.variants[0]!.id, mode: "retry" });
    expect(retry.status).toBe(200);
    expect(tasks.at(-1)!.plan?.steps).toEqual(plan.steps);
    const bad = await post("/api/variants", { prompt: "x", context, plan: { steps: [] } });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toMatch(/Bad "plan"/);
  });
});

describe("POST /api/variants/continue (#208)", () => {
  type V = { id: string; branch: string };
  const create = async (prompt: string) =>
    (await (await post("/api/variants", { prompt, context, n: 3 })).json()) as { variants: V[]; uncommittedNote?: string };
  const app = () => readFile(path.join(repo, "src", "App.tsx"), "utf8");

  it("applies option B as a session step, cleans up, and the next options build on it", async () => {
    await start();
    expect(await (await fetch(base + "/api/session")).json()).toEqual({ session: null });
    const { variants } = await create("Make the summary pop");
    const b = variants[1]!;
    const optionB = git(repo, "show", `${b.branch}:src/App.tsx`);

    const res = await post("/api/variants/continue", { id: b.id });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; step: Record<string, unknown>; session: { cur: number } };
    expect(body).toMatchObject({ ok: true, step: { n: 1, kind: "variant", prompt: "Make the summary pop" }, session: { cur: 1 } });
    expect(String(body.step["summary"])).toMatch(/^option B/);
    expect((await app()).trimEnd()).toBe(optionB.trimEnd());
    expect(git(repo, "diff", "--cached", "--name-only")).toBe(""); // the designer's index is untouched
    expect(git(repo, "branch", "--list", "inspa/*")).toBe("");
    expect(stopped).toBe(3);
    expect(api.current()).toEqual([]);

    const got = (await (await fetch(base + "/api/session")).json()) as { session: { steps: Record<string, unknown>[] } };
    expect(got.session.steps.map((st) => st["kind"])).toEqual(["manual", "variant"]);
    expect(got.session.steps[1]).toMatchObject({ src: "src/App.tsx:7", component: "App", model: "default" });
    expect(typeof got.session.steps[1]!["elapsedMs"]).toBe("number"); // #524: History shows model and time

    // Options of the option: they start from the step, so option A keeps B's change underneath.
    const again = await create("Now softer");
    expect(again.uncommittedNote).toBeUndefined();
    const base2 = git(repo, "rev-parse", `${again.variants[0]!.branch}~1`);
    expect(git(repo, "show", `${base2}:src/App.tsx`).trimEnd()).toBe(optionB.trimEnd());
    expect((await post("/api/variants/continue", { id: again.variants[0]!.id })).status).toBe(200);
    expect(session.current()!.checkpoints.map((c) => c.kind)).toEqual(["manual", "variant", "variant"]);
    expect(await app()).toContain('data-inspa-edit="a"');
  }, 30_000);

  it("answers 409 with the files on a conflict and changes nothing", async () => {
    await start();
    const { variants } = await create("Make the summary pop");
    const handEdited = (await app()).replace("      <section\n", '      <section data-hand="1"\n');
    expect(handEdited).not.toBe(await app());
    await writeFile(path.join(repo, "src", "App.tsx"), handEdited);

    const res = await post("/api/variants/continue", { id: variants[1]!.id });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { ok: boolean; reason: string; files: string[]; error: string };
    expect(body).toMatchObject({ ok: false, reason: "conflict", files: ["src/App.tsx"] });
    expect(body.error).toMatch(/Nothing was changed/);
    expect(await app()).toBe(handEdited);
    expect(api.current()).toHaveLength(3); // the options stay live
    expect(session.current()!.checkpoints).toHaveLength(1);
  }, 30_000);

  it("keepRejected (#258): the options that lost stay as Rejected explore drafts, off the branch, and the reply lists them", async () => {
    await start();
    const { variants } = await create("Make the summary pop");
    const res = await post("/api/variants/continue", { id: variants[1]!.id, keepRejected: "summary", why: "reads best" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      kept?: { ref: string; takes: { letter: string; verdict: string; explore?: string }[] };
      keptError?: string;
      draftImports?: unknown;
    };
    expect(body.keptError).toBeUndefined();
    const s = session.current()!;
    expect(body.kept!.ref).toBe(`refs/inspa/explore/${s.id}`);
    expect(body.kept!.takes.map((t) => `${t.letter} ${t.verdict}`)).toEqual(["A rejected", "B picked", "C rejected"]);
    expect(body.draftImports).toBeUndefined();
    expect((await rejectedOf(repo, s.id, "summary")).map((r) => [r.id, r.rejected?.won])).toEqual([
      ["summary-a", "B"],
      ["summary-c", "B"],
    ]);
    const intent = (await readPickIntent(repo, s.id, "summary"))!;
    expect(intent.takes.map((t) => `${t.letter} ${t.note}`)).toEqual([
      "A rejected · explore/summary-a",
      "B picked, reads best",
      "C rejected · explore/summary-c",
    ]);
    // Never in the working tree, the pick's step or the session branch (master doc › Decisions › "Losing options").
    expect(git(repo, "status", "--porcelain", "--untracked-files=all")).toBe("M src/App.tsx");
    expect(existsSync(path.join(repo, "inspa"))).toBe(false);
    expect(git(repo, "branch", "--list", "inspa/*")).toBe("");
    expect(s.checkpoints.map((c) => c.kind)).toEqual(["manual", "variant"]);
    expect(await changedFiles(s, 0, 1)).toEqual(["src/App.tsx"]);
    expect(await handEditedFiles(s)).toEqual([]);
    // The agent's follow-up context is the option's change only.
    expect(history.forAgent()[0]!.files).toEqual(["src/App.tsx"]);
    // So the next x3 says nothing about hand edits.
    const again = await create("Make the summary pop");
    expect(again.uncommittedNote).toBeUndefined();
  }, 30_000);

  it("without keepRejected a pick keeps no draft (#258)", async () => {
    await start();
    const { variants } = await create("Make the summary pop");
    const body = (await (await post("/api/variants/continue", { id: variants[0]!.id })).json()) as Record<string, unknown>;
    expect(body["kept"]).toBeUndefined();
    expect(git(repo, "for-each-ref", "refs/inspa/explore/")).toBe("");
  }, 30_000);

  it("flow-level options (#258): x3 over a 4-screen flow, mix A and C by screen, and the mix lands as one step", async () => {
    const screens = ["Invoices", "Detail", "Pay", "Done"];
    const rel = (s: string) => `src/flow/${s}.tsx`;
    for (const s of screens) {
      const src = `export function ${s}() {\n  return (\n    <main className="flow">\n      <section className="${s.toLowerCase()}">\n        <h1>${s}</h1>\n      </section>\n    </main>\n  );\n}\n`;
      await mkdir(path.join(repo, "src", "flow"), { recursive: true });
      await writeFile(path.join(repo, rel(s)), src);
    }
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "flow");
    await start();
    const [first, ...rest] = screens.map((s) => ({ target: { file: rel(s), line: 4, component: s } }));
    const flow = { ...first!, also: rest };
    const created = (await (await post("/api/variants", { prompt: "Make late invoices obvious across the flow", context: flow, n: 3 })).json()) as {
      variants: { id: string; letter: string; branch: string; changedFiles: string[]; outsideScope: string[] }[];
    };
    const { variants } = created;
    // One run per option over the whole flow: each option is one branch that changed every screen, none "also changed".
    expect(variants.map((v) => v.letter)).toEqual(["a", "b", "c"]);
    expect(new Set(variants.map((v) => v.branch)).size).toBe(3);
    for (const v of variants) {
      expect([...v.changedFiles].sort()).toEqual(screens.map(rel).sort());
      expect(v.outsideScope).toEqual([]);
    }
    const [a, b, c] = variants;

    // Mix sections: the first two screens from A, the last two from C. Different files, so no conflict.
    const res = await post("/api/variants/combine", {
      picks: [
        { id: a!.id, hunks: [`${rel("Invoices")}#0`, `${rel("Detail")}#0`] },
        { id: c!.id, hunks: [`${rel("Pay")}#0`, `${rel("Done")}#0`] },
      ],
    });
    expect(res.status).toBe(200);
    const mix = (await res.json()) as { combined: string; variants: { id: string; combinedFrom?: string[] }[] };
    const combined = mix.variants.find((v) => v.id === mix.combined)!;
    expect(combined.combinedFrom).toEqual(["a", "c"]);

    // The mix lands as one step over the whole flow, and the option set is cleaned up.
    expect(b).toBeDefined();
    const picked = await post("/api/variants/continue", { id: combined.id });
    expect(picked.status).toBe(200);
    const s = session.current()!;
    expect(s.checkpoints.map((ck) => ck.kind)).toEqual(["manual", "variant"]);
    expect([...(await changedFiles(s, 0, 1))].sort()).toEqual(screens.map(rel).sort());
    expect(git(repo, "branch", "--list", "inspa/*")).toBe("");
  }, 60_000);

  it("records the continued option in the chain-editing history (#207), so follow-ups carry it", async () => {
    await start();
    const { variants } = await create("Make the summary pop");
    expect((await post("/api/variants/continue", { id: variants[1]!.id })).status).toBe(200);
    const steps = history.forAgent();
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ prompt: "Make the summary pop", src: "src/App.tsx:7", component: "App", files: ["src/App.tsx"] });
    expect(steps[0]!.summary).toMatch(/^Continued with option B/);
    expect(steps[0]!.diff).toContain('data-inspa-edit="b"');
  }, 30_000);

  it("Pick (#335): applies the option with no push and no PR call, and keeps the tile's notes as a session note", async () => {
    // A real remote, to prove nothing reaches it.
    const remote = path.join(dir, "origin.git");
    execFileSync("git", ["init", "-q", "--bare", remote]);
    git(repo, "remote", "add", "origin", remote);
    await start();
    const { variants } = await create("Make the summary pop");
    const b = variants[1]!;
    const res = await post("/api/variants/continue", { id: b.id, notes: "  B reads best  " });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { note?: { text: string; src: string } };
    expect(body.note).toMatchObject({ src: "src/App.tsx:7", component: "App" });
    expect(body.note!.text).toMatch(/^Picked option B.*: B reads best$/);
    expect(handoffs).toEqual([]); // no handoff, so no push and no gh pr create
    expect(git(remote, "for-each-ref")).toBe("");
    expect(git(repo, "for-each-ref", "refs/inspa/screenshots")).toBe(""); // no handoff screenshots ref
    expect(git(repo, "branch", "--list", "inspa/*")).toBe("");
    expect(await app()).toContain('data-inspa-edit="b"');
    const notes = (await (await fetch(base + "/api/session/notes")).json()) as { notes: { text: string }[] };
    expect(notes.notes.map((n) => n.text)).toEqual([body.note!.text]);
  }, 30_000);

  it("Pick without notes adds no session note", async () => {
    await start();
    const { variants } = await create("Make the summary pop");
    const res = await post("/api/variants/continue", { id: variants[0]!.id, notes: "   " });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { note?: unknown }).note).toBeUndefined();
    expect(((await (await fetch(base + "/api/session/notes")).json()) as { notes: unknown[] }).notes).toEqual([]);
  }, 30_000);

  it("404s for an unknown option", async () => {
    await start();
    expect((await post("/api/variants/continue", { id: "nope" })).status).toBe(404);
  });
});

describe("GET/POST /api/compare-main (#303)", () => {
  it("starts main in a worktree, reuses it, reports it, and stops it", async () => {
    await start();
    expect(await (await fetch(base + "/api/compare-main")).json()).toEqual({ state: "off" });
    const on = await post("/api/compare-main", { on: true });
    expect(on.status).toBe(200);
    const body = (await on.json()) as { state: string; url: string; ref: string; commit: string };
    expect(body).toMatchObject({ state: "ready", ref: "main", commit: git(repo, "rev-parse", "main") });
    expect(body.url).toMatch(/^http:\/\/localhost:\d+\/$/);
    const worktree = path.join(repo, ".inspa", "worktrees", "compare-base");
    expect(existsSync(worktree)).toBe(true);
    expect(api.compareBase()?.url).toBe(body.url);
    // Turning it on again reuses the running base.
    expect(((await (await post("/api/compare-main", { on: true })).json()) as { url: string }).url).toBe(body.url);
    expect(await (await fetch(base + "/api/compare-main")).json()).toMatchObject({ state: "ready", url: body.url });

    const off = await post("/api/compare-main", { on: false });
    expect(await off.json()).toEqual({ state: "off" });
    expect(stopped).toBe(1);
    expect(existsSync(worktree)).toBe(false);
  });

  it("says why when main can't start, and close() cleans up a running base", async () => {
    git(repo, "branch", "-m", "main", "feature");
    await start();
    const res = await post("/api/compare-main", { on: true });
    expect(res.status).toBe(502);
    const body = (await res.json()) as { state: string; error: string };
    expect(body.state).toBe("error");
    expect(body.error).toContain('No branch "main" to compare with');
    expect(await (await fetch(base + "/api/compare-main")).json()).toEqual(body);
    expect((await post("/api/compare-main", { on: "yes" })).status).toBe(400);

    git(repo, "branch", "main");
    expect((await post("/api/compare-main", { on: true })).status).toBe(200);
    await api.close();
    expect(stopped).toBe(1);
    expect(existsSync(path.join(repo, ".inspa", "worktrees", "compare-base"))).toBe(false);
  });
});

describe("POST /api/variants/regenerate (#444)", () => {
  type V = { id: string; letter: string; branch: string; url: string; attempt?: number; basedOn?: string; direction?: { name: string } };
  const create = async () => (await (await post("/api/variants", { prompt: "Make the summary pop", context, n: 3 })).json()) as { variants: V[] };
  const branches = () => git(repo, "branch", "--list", "--format=%(refname:short)", "inspa/*").split("\n").filter(Boolean).sort();

  it("retry replaces one option; the others keep their branch and URL; Pick works on the retried one", async () => {
    await start();
    const { variants } = await create();
    const [a, b, c] = variants;
    const res = await post("/api/variants/regenerate", { id: b!.id, mode: "retry" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { variants: V[]; replaced: Record<string, string>; failures: string[] };
    expect(body.variants.map((v) => v.letter)).toEqual(["a", "b", "c"]);
    const nb = body.variants[1]!;
    expect(body.replaced).toEqual({ [b!.id]: nb.id });
    expect(nb).toMatchObject({ branch: "inspa/make-the-summary-pop-retry-b", attempt: 2 });
    expect(nb.url).not.toBe(b!.url);
    expect(body.variants[0]).toMatchObject({ id: a!.id, url: a!.url });
    expect(body.variants[2]).toMatchObject({ id: c!.id, url: c!.url });
    expect(stopped).toBe(1);
    expect(tasks.at(-1)).toMatchObject({ prompt: "Make the summary pop", variant: 1, variantCount: 3, attempt: 2 });
    expect(branches()).toEqual(["inspa/make-the-summary-pop-a", "inspa/make-the-summary-pop-c", "inspa/make-the-summary-pop-retry-b"]);

    // The old id is gone; the list shows the new set.
    expect((await post("/api/variants/regenerate", { id: b!.id, mode: "retry" })).status).toBe(404);
    const listed = (await (await fetch(base + "/api/variants")).json()) as { variants: V[] };
    expect(listed.variants.map((v) => v.id)).toEqual(body.variants.map((v) => v.id));

    // Pick the retried B: its change lands in the app; every option is cleaned up.
    const optionB = git(repo, "show", `${nb.branch}:src/App.tsx`);
    expect(optionB).toContain("--inspa-fake-b-2");
    expect((await post("/api/variants/continue", { id: nb.id })).status).toBe(200);
    expect((await readFile(path.join(repo, "src", "App.tsx"), "utf8")).trimEnd()).toBe(optionB.trimEnd());
    expect(branches()).toEqual([]);
  }, 30_000);

  it("more like this keeps B and replaces A and C with variations of it", async () => {
    await start();
    const { variants } = await create();
    const b = variants[1]!;
    const res = await post("/api/variants/regenerate", { id: b.id, mode: "more" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { variants: V[]; replaced: Record<string, string> };
    expect(body.variants[1]).toMatchObject({ id: b.id, url: b.url });
    expect(body.variants[0]).toMatchObject({ branch: "inspa/make-the-summary-pop-like-b-a", basedOn: "b", direction: { name: "Like B #1" } });
    expect(Object.keys(body.replaced).sort()).toEqual([variants[0]!.id, variants[2]!.id].sort());
    expect(tasks.slice(-2).map((t) => t.basedOn?.letter)).toEqual(["b", "b"]);
    // Hand off one of the new options works as on an original one.
    const h = await post("/api/handoff", { id: body.variants[2]!.id });
    expect(h.status).toBe(200);
    expect(handoffs[0]).toMatchObject({ branch: "inspa/make-the-summary-pop-like-b-c", option: "c" });
  }, 30_000);

  it("validates the request and refuses Pick while a retry runs", async () => {
    await start();
    expect((await post("/api/variants/regenerate", { id: "nope", mode: "retry" })).status).toBe(404);
    const { variants } = await create();
    expect((await post("/api/variants/regenerate", { id: variants[0]!.id, mode: "again" })).status).toBe(400);
    agentDelay = 1500; // the agent factory runs per request: only the retry is slow
    const retry = post("/api/variants/regenerate", { id: variants[0]!.id, mode: "retry" });
    // Wait until the server has started the retry.
    for (let i = 0; i < 200 && tasks.length < 4; i++) await new Promise((r) => setTimeout(r, 10));
    expect(tasks).toHaveLength(4);
    const pick = await post("/api/variants/continue", { id: variants[1]!.id });
    expect(pick.status).toBe(409);
    expect(((await pick.json()) as { error: string }).error).toMatch(/Option A is still regenerating/);
    expect((await post("/api/variants/regenerate", { id: variants[0]!.id, mode: "retry" })).status).toBe(409);
    expect((await retry).status).toBe(200);
    expect((await post("/api/variants/continue", { id: variants[1]!.id })).status).toBe(200);
  }, 30_000);
});
