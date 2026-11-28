// A multi-select across files over `POST /api/edit` (#1367): one agent call per file at the same
// time, landing as ONE session step with one undo; and "their components" targets (#1368).
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FAKE_STUCK_HINT, FakeAgent, type AgentAdapter, type EditTask, type RunOptions } from "@inspa/core";
import { createEditApi, NDJSON, parseEditRequest } from "./edit-api.js";
import { createSessionState, type SessionState } from "./session-state.js";

const FIXTURE = fileURLToPath(new URL("../../core/test/fixtures/basic", import.meta.url));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let repo: string;
let server: Server;
let base: string;
let state: SessionState;
let agent: AgentAdapter;

type Ev = Record<string, unknown> & { type: string };
type Step = { n: number; kind: string; prompt?: string; summary?: string; src?: string; files?: string[]; also?: unknown[]; timing?: { groups?: Array<{ file: string; ok: boolean }> } };

async function edit(body: unknown): Promise<Ev[]> {
  const res = await fetch(`${base}/api/edit`, { method: "POST", headers: { "content-type": "application/json", accept: NDJSON }, body: JSON.stringify(body) });
  expect(res.status).toBe(200);
  return (await res.text())
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Ev);
}
const session = async () => ((await (await fetch(`${base}/api/session`)).json()) as { session: { cur: number; steps: Step[] } | null }).session!;
const read = (rel: string) => readFile(path.join(repo, rel), "utf8");

/** <h1> and <p> in App.tsx, <button> in Button.tsx, <span> in Badge.tsx. */
const THREE = {
  src: "src/App.tsx:6:7",
  component: "App",
  also: [{ src: "src/Button.tsx:2:10", component: "Button" }, { src: "src/App.tsx:12:9" }, { src: "src/Badge.tsx:2:10", component: "Badge" }],
};

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-edit-multi-"));
  repo = path.join(dir, "repo");
  await cp(FIXTURE, repo, { recursive: true });
  await writeFile(path.join(repo, ".gitignore"), ".inspa/\n");
  await writeFile(path.join(repo, "src/Badge.tsx"), 'export function Badge() {\n  return <span className="badge">New</span>;\n}\n');
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  state = createSessionState(repo, { resume: false });
  agent = new FakeAgent();
  const handle = createEditApi({ root: repo, agent: () => agent, session: state });
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (!handle(req, res, url.pathname) && !state.handle(req, res)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  if (server?.listening) await new Promise<void>((r) => server.close(() => r()));
  await rm(dir, { recursive: true, force: true });
});

describe("POST /api/edit with elements in several files (#1367)", () => {
  it("streams each file's call, lands one session step, and one undo puts every file back", async () => {
    const events = await edit({ selection: THREE, prompt: "make these match" });
    const groups = events.filter((e) => e.type === "group");
    expect(groups.filter((g) => g.state === "queued").map((g) => g.file)).toEqual(["src/App.tsx", "src/Button.tsx", "src/Badge.tsx"]);
    expect(groups.filter((g) => g.state === "done")).toHaveLength(3);
    expect(events.filter((e) => e.type === "agent-output").every((e) => !!e.group)).toBe(true);
    const done = events.at(-1)!;
    expect(done).toMatchObject({ type: "done", files: ["src/App.tsx", "src/Badge.tsx", "src/Button.tsx"] });
    expect((done.groups as unknown[]).length).toBe(3);
    expect(done.partial).toBeUndefined();

    // ONE step for all three files, with the time of each call on it.
    const s = await session();
    expect(s.cur).toBe(1);
    expect(s.steps.filter((st) => st.n > 0)).toHaveLength(1);
    const step = s.steps.find((st) => st.n === 1)!;
    expect(step).toMatchObject({ kind: "prompt", prompt: "make these match", src: "src/App.tsx:6:7" });
    expect(step.also).toHaveLength(3);
    expect(step.files).toEqual(["src/App.tsx", "src/Badge.tsx", "src/Button.tsx"]);
    expect(step.timing!.groups!.map((g) => [g.file, g.ok])).toEqual([
      ["src/App.tsx", true],
      ["src/Button.tsx", true],
      ["src/Badge.tsx", true],
    ]);

    // The thread keeps each call's lines, named by file.
    const thread = (await (await fetch(`${base}/api/session/thread`)).json()) as { entries: Array<{ progress: string[]; status: string; step?: number }> };
    expect(thread.entries).toHaveLength(1);
    expect(thread.entries[0]).toMatchObject({ status: "done", step: 1 });
    expect(thread.entries[0]!.progress).toEqual(expect.arrayContaining(["Badge.tsx: started", "Badge.tsx: Edited src/Badge.tsx", "Badge.tsx: done"]));

    // ONE undo.
    const undo = await fetch(`${base}/api/session/undo`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(undo.status).toBe(200);
    expect(git(repo, "status", "--porcelain")).toBe("");
    expect((await session()).cur).toBe(0);
  });

  it("a file that fails is left unchanged; the rest is one step the designer can keep or undo", async () => {
    const events = await edit({ selection: THREE, prompt: `make these match ${FAKE_STUCK_HINT}src/Button.tsx` });
    const done = events.at(-1)!;
    expect(done).toMatchObject({ type: "done", partial: true, files: ["src/App.tsx", "src/Badge.tsx"] });
    expect(done.groups).toEqual([
      expect.objectContaining({ file: "src/App.tsx", ok: true, changed: ["src/App.tsx"] }),
      expect.objectContaining({ file: "src/Button.tsx", ok: false, changed: [], error: expect.stringContaining("could not be made inside src/Button.tsx") }),
      expect.objectContaining({ file: "src/Badge.tsx", ok: true, changed: ["src/Badge.tsx"] }),
    ]);
    expect(await read("src/Button.tsx")).not.toContain("data-inspa-edit");
    const s = await session();
    expect(s.cur).toBe(1);
    const step = s.steps.find((st) => st.n === 1)!;
    expect(step.files).toEqual(["src/App.tsx", "src/Badge.tsx"]);
    expect(step.summary).toContain("2 of 3 files changed. Left unchanged: Button.tsx.");
    // Discard all = undo the step.
    await fetch(`${base}/api/session/undo`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  it("the JSON answer carries the calls too", async () => {
    const res = await fetch(`${base}/api/edit`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ selection: THREE, prompt: `x ${FAKE_STUCK_HINT}src/Badge.tsx` }) });
    const body = (await res.json()) as { ok: boolean; partial?: boolean; groups?: Array<{ file: string; ok: boolean }> };
    expect(body).toMatchObject({ ok: true, partial: true });
    expect(body.groups!.map((g) => g.ok)).toEqual([true, true, false]);
  });
});

describe("their components (#1368)", () => {
  it("parseEditRequest keeps what a usage selection is a usage of (#1611), and drops a malformed one", () => {
    const parse = (usageOf: unknown) => parseEditRequest(JSON.stringify({ selection: { src: "src/App.tsx:8:7", component: "Button", usageOf }, prompt: "blue" })).selection.usageOf;
    expect(parse({ component: "Button", from: "outside", definedIn: "../../packages/ui/src/Button.tsx", extra: 1 })).toEqual({ component: "Button", from: "outside", definedIn: "../../packages/ui/src/Button.tsx" });
    expect(parse({ component: "Picker", from: "package", package: "date-kit" })).toEqual({ component: "Picker", from: "package", package: "date-kit" });
    expect(parse({ component: "App", from: "unknown", definedIn: "x" })).toEqual({ component: "App", from: "unknown" });
    expect(parse({ component: "App", from: "elsewhere" })).toBeUndefined();
    expect(parse("Button")).toBeUndefined();
  });

  it("parseEditRequest keeps the scope, definition and uses of each other element", () => {
    const { selection } = parseEditRequest(
      JSON.stringify({
        prompt: "rounder",
        selection: {
          src: "src/Button.tsx:2:10",
          component: "Button",
          scope: "component",
          uses: 4,
          also: [
            { src: "src/Card.tsx:2:10", component: "Card", usage: "src/App.tsx:9:5", scope: "component", uses: 2 },
            { src: "src/App.tsx:13:9", component: "Chip", scope: "instance", definition: "src/Chip.tsx:1:1" },
            { src: "src/App.tsx:6:7", scope: "everything", uses: -1, definition: 5 },
          ],
        },
      }),
    );
    expect(selection.also).toEqual([
      { src: "src/Card.tsx:2:10", component: "Card", usage: "src/App.tsx:9:5", scope: "component", uses: 2 },
      { src: "src/App.tsx:13:9", component: "Chip", scope: "instance", definition: "src/Chip.tsx:1:1" },
      { src: "src/App.tsx:6:7" },
    ]);
  });

  it("two component definitions in two files: one call each, each told it edits the component itself", async () => {
    const seen: EditTask[] = [];
    agent = {
      name: "spy",
      async run(task: EditTask, opts: RunOptions) {
        seen.push(task);
        return new FakeAgent().run(task, opts);
      },
    };
    const selection = {
      src: "src/Button.tsx:2:10",
      component: "Button",
      usage: "src/App.tsx:13:9",
      scope: "component",
      uses: 1,
      also: [{ src: "src/Badge.tsx:2:10", component: "Badge", usage: "src/App.tsx:14:9", scope: "component", uses: 3 }],
    };
    const done = (await edit({ selection, prompt: "rounder corners" })).at(-1)!;
    expect(done).toMatchObject({ type: "done", files: ["src/Badge.tsx", "src/Button.tsx"] });
    expect(seen).toHaveLength(2);
    const badge = seen.find((t) => t.context.target.file === "src/Badge.tsx")!;
    expect(badge.context.scope).toMatchObject({ kind: "component", component: "Badge", definition: "src/Badge.tsx:2:10", uses: 3 });
    expect(badge.part).toMatchObject({ of: 2, otherFiles: ["src/Button.tsx"] });
    // The call sites are untouched: each component changed once, at its definition.
    expect(git(repo, "status", "--porcelain")).not.toContain("App.tsx");
  });
});
