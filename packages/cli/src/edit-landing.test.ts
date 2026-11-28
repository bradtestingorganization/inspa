// The landing check through the product (#1592, #1595): `POST /api/edit` with a real design session
// and real git, the fake agent held (`holdFile`) while someone else saves the file, then released.
// Every way an agent can get it wrong is a `fake:<word>` hint in the prompt (core's agent/fake.ts),
// each as an agent that says what it writes (like Claude) and as one that cannot (`fake:silent`,
// like Codex and Cursor). A refused edit answers 500 with the plain message, leaves the file exactly
// as the other person saved it and makes no step; an accepted one is a step of the agent's change
// only, after a step of the other save, so Undo and Redo move the agent's change alone.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as core from "@inspa/core";
import { FakeAgent, type AgentAdapter, type CommandRunner } from "@inspa/core";
import { createVariantsApi, type VariantsApi } from "./api.js";
import { createEditApi } from "./edit-api.js";
import { createSessionState, type SessionState } from "./session-state.js";

const PAIR = `import React from "react";

// A pair of paragraphs.
export function Pair() {
  return (
    <section>
      <h2>Pair</h2>
      <p className="hint">plain a</p>
      <p className="lede">plain b</p>
      <p className="note">plain c</p>
      <ul>
        <li>item</li>
        <li>item</li>
      </ul>
    </section>
  );
}
`;
const REL = "src/Pair.tsx";
const LEDE = { src: `${REL}:9:7`, component: "Pair", tag: "p", text: "plain b" };
const LIST = { src: `${REL}:11:7`, component: "Pair", tag: "ul" };
const SECOND_ITEM = { src: `${REL}:13:9`, component: "Pair", tag: "li", text: "item" };
/** Refused and undone; since #1787 the first line always names the copy of the file as it was. */
const REFUSED = expect.stringMatching(
  /^The file changed while your agent was working, so the change was undone\. Your files? as (it was|they were) (is|are) saved at \.inspa\/recovered\/.+?\. Try again\./,
);
const SAVED = "// saved by someone else";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let dir: string;
let repo: string;
let hold: string;
let server: Server;
let base: string;
let state: SessionState;
let agent: AgentAdapter;
let variants: VariantsApi;
/** Real git, no `gh`: the hand-off makes its branch and lists the manual steps. */
const runner: CommandRunner = async (cmd, args, o) => (cmd === "gh" ? { code: 127, stdout: "", stderr: "spawn gh ENOENT" } : core.defaultRunner(cmd, args, o));

type Step = { n: number; kind: string; prompt?: string; summary?: string; files?: string[] };
type Answer = { status: number; body: { ok: boolean; error?: string; reason?: string; files?: string[]; diffs?: Array<{ file: string; added: number; removed: number }> } };

const read = () => readFile(path.join(repo, REL), "utf8");
const save = async (change: (was: string) => string) => writeFile(path.join(repo, REL), change(await read()));
const session = async () => ((await (await fetch(`${base}/api/session`)).json()) as { session: { cur: number; steps: Step[] } | null }).session;
const act = async (action: string) => {
  const res = await fetch(`${base}/api/session/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  return { status: res.status, body: (await res.json()) as { ok?: boolean; reason?: string } };
};

/**
 * One edit, with `change` made to the file while the agent is held: after Inspa built its
 * context and told it where the element is, before it writes. Then the agent is released.
 */
async function editWhile(selection: object, prompt: string, change: (was: string) => string): Promise<Answer & { theirs: string }> {
  await rm(hold, { force: true });
  const posted = fetch(`${base}/api/edit`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ selection, prompt }) });
  // Held: the agent has its context (and, for a rewrite from an earlier read, has read the file).
  for (let i = 0; ; i++) {
    const thread = (await (await fetch(`${base}/api/session/thread`)).json()) as { entries: Array<{ status: string; progress: string[] }> };
    const entry = thread.entries.at(-1);
    if (entry?.status === "running" && entry.progress.some((p) => p.startsWith("FakeAgent: editing"))) break;
    if (i > 500) throw new Error("the fake agent never started");
    await sleep(10);
  }
  await save(change);
  const theirs = await read();
  await sleep(100); // a real agent writes seconds later; Inspa has seen the save by then
  await writeFile(hold, "");
  const res = await posted;
  return { status: res.status, body: (await res.json()) as Answer["body"], theirs };
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-edit-landing-"));
  repo = path.join(dir, "repo");
  hold = path.join(dir, "hold");
  await mkdir(path.join(repo, "src"), { recursive: true });
  await writeFile(path.join(repo, REL), PAIR);
  await writeFile(path.join(repo, ".gitignore"), ".inspa/\n");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  state = createSessionState(repo, { resume: false });
  agent = new FakeAgent({ holdFile: hold });
  const handle = createEditApi({ root: repo, agent: () => agent, session: state });
  variants = createVariantsApi({
    root: repo,
    beforeUrl: "http://localhost:5173/",
    session: state,
    basePreview: async () => ({ url: "http://localhost:6000/", stop: async () => undefined }),
    sessionHandoff: (x, o) => core.handoffSession(x, { ...o, run: runner, screenshot: async () => undefined, gh: false }),
  });
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname === "/api/session/handoff") return void variants.handle(req, res);
    if (!handle(req, res, url.pathname) && !state.handle(req, res)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await variants?.close();
  if (server?.listening) await new Promise<void>((r) => server.close(() => r()));
  await rm(dir, { recursive: true, force: true });
});

const lineAbove = (was: string) => `${SAVED}\n${was}`;
const lineBelow = (was: string) => `${was}// a note at the end\n`;
const withoutComment = (was: string) => was.replace("// A pair of paragraphs.\n", "");

/** Each wrong landing: what is selected, how the agent gets it wrong, and the save made under it. */
const WRONG: Array<[string, object, string, (was: string) => string]> = [
  ["a line added above, by line: the neighbour above", LEDE, "fake:by-line", lineAbove],
  ["a line removed above, by line: the neighbour below", LEDE, "fake:by-line", withoutComment],
  ["a parent of several lines, a line removed above, by line: the parent's child", LIST, "fake:by-line", withoutComment],
  ["a parent selected: the first element inside it", LIST, "fake:child", lineAbove],
  ["another part of the file, after a save above", LEDE, "fake:elsewhere", lineAbove],
  ["another part of the file, after a save below", LEDE, "fake:elsewhere", lineBelow],
  ["the whole file rewritten from what it read before a save above", LEDE, "fake:stale", lineAbove],
  ["the whole file rewritten from what it read before a save below", LEDE, "fake:stale", lineBelow],
  ["the save removes the selected element, by line: what is there now", LEDE, "fake:by-line", (was) => was.replace('      <p className="lede">plain b</p>\n', "")],
  ["the save edits the selected element", LEDE, "", (was) => was.replace("plain b", "rewritten by hand")],
  ["a line added between two identical elements, by line: the new line", SECOND_ITEM, "fake:by-line", (was) => was.replace("        <li>item</li>\n", "        <li>item</li>\n        <li>new</li>\n")],
  ["two identical elements, a line added above, by line: the first of them", SECOND_ITEM, "fake:by-line", lineAbove],
  ["one of two identical elements removed", SECOND_ITEM, "", (was) => was.replace("        <li>item</li>\n", "")],
];

for (const [kind, hint] of [
  ["an agent that says what it writes", ""],
  ["an agent that cannot say what it writes", "fake:silent"],
] as const) {
  describe(`${kind}: a wrong landing after a save under the run is refused, undone, and the save stays`, () => {
    for (const [name, selection, villain, change] of WRONG) {
      it(name, async () => {
        const r = await editWhile(selection, `make this text red ${villain} ${hint}`, change);
        expect(r.body).toMatchObject({ ok: false, reason: "agent-failed", error: REFUSED });
        expect(r.status).toBe(500);
        expect(r.theirs).not.toBe(PAIR);
        // Byte for byte what the other person saved.
        expect(await read()).toBe(r.theirs);
        // No step was made of it.
        expect((await session())?.steps.filter((s) => s.kind === "prompt") ?? []).toEqual([]);
      });
    }
  });

  describe(`${kind}: a right landing after a save under the run`, () => {
    it("is accepted as the agent's change only; Undo takes the agent's change out and leaves the save, Redo puts it back (#1595)", async () => {
      const r = await editWhile(LEDE, `make this text red ${hint}`, lineAbove);
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ ok: true, files: [REL] });
      // The edit's diff is the agent's one line, without the other person's.
      expect(r.body.diffs?.find((d) => d.file === REL)).toMatchObject({ added: 1, removed: 1 });
      const edited = await read();
      expect(edited.split("\n")[0]).toBe(SAVED);
      expect(edited.split("\n")[9]).toMatch(/<p data-inspa-edit="a"[^>]*className="lede"/);
      expect(edited.split("\n").filter((l) => l.includes("data-inspa-edit"))).toHaveLength(1);

      // Two steps: the other save, then the agent's change.
      const s = (await session())!;
      expect(s.steps.filter((x) => x.n > 0).map((x) => x.kind)).toEqual(["manual", "prompt"]);
      expect(s.steps.find((x) => x.n === 1)).toMatchObject({ summary: "Edits made outside Inspa" });
      expect(s.cur).toBe(2);

      expect((await act("undo")).status).toBe(200);
      expect(await read()).toBe(r.theirs);
      expect((await session())!.cur).toBe(1);

      expect((await act("redo")).status).toBe(200);
      expect(await read()).toBe(edited);

      // Undo twice: the agent's change, then the other save, each on its own.
      expect((await act("undo")).status).toBe(200);
      expect((await act("undo")).status).toBe(200);
      expect(await read()).toBe(PAIR);
    });

    it("a save below the element and an agent that goes by the line: accepted", async () => {
      const r = await editWhile(LEDE, `make this text red fake:by-line ${hint}`, lineBelow);
      expect(r.status).toBe(200);
      expect((await read()).split("\n")[8]).toContain("data-inspa-edit");
      expect((await read()).endsWith("// a note at the end\n")).toBe(true);
    });
  });
}

describe("nothing changes under the run", () => {
  it("is one step, as before, whatever the agent did", async () => {
    await writeFile(hold, "");
    const res = await fetch(`${base}/api/edit`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ selection: LEDE, prompt: "make this text red" }) });
    expect(res.status).toBe(200);
    expect((await session())!.steps.filter((x) => x.n > 0).map((x) => x.kind)).toEqual(["prompt"]);
    expect(existsSync(hold)).toBe(true);
  });
});

describe("imports after a save under the run: only added ones pass", () => {
  /** Held like the fake agent, then changes the selected element correctly and the file's imports with `imports`. */
  const withImports = (imports: (was: string) => string): AgentAdapter => ({
    name: "fake",
    async run(task, opts) {
      opts.onEvent?.({ type: "status", message: `FakeAgent: editing ${task.context.target.file}:${task.context.target.line}` });
      while (!existsSync(hold)) await sleep(10);
      const abs = path.join(opts.cwd, REL);
      opts.beforeWrite?.(abs);
      await writeFile(abs, imports(await readFile(abs, "utf8")).replace('<p className="lede">', '<p className="lede red">'));
      return { changedFiles: [REL], summary: "done", announced: true };
    },
  });
  const theirImport = (was: string) => was.replace('import React from "react";', 'import React, { useMemo } from "react";');

  it("an added import with the change to the element is accepted", async () => {
    agent = withImports((was) => was.replace("\n\n//", '\nimport "./red.css";\n\n//'));
    const r = await editWhile(LEDE, "make this text red", lineAbove);
    expect(r.status).toBe(200);
    expect(await read()).toContain('import "./red.css";');
  });

  it("the save edits an import and the agent takes that back: refused, and the save is back", async () => {
    agent = withImports((was) => was.replace('import React, { useMemo } from "react";', 'import React from "react";'));
    const r = await editWhile(LEDE, "make this text red", theirImport);
    expect(r.body).toMatchObject({ ok: false, error: REFUSED });
    expect(await read()).toBe(r.theirs);
    expect(r.theirs).toContain("useMemo");
  });

  it("the agent points an import at another package, or removes one: refused", async () => {
    for (const imports of [(was: string) => was.replace('"react"', '"preact/compat"'), (was: string) => was.replace('import React from "react";\n', "")]) {
      await writeFile(path.join(repo, REL), PAIR);
      agent = withImports(imports);
      const r = await editWhile(LEDE, "make this text red", lineAbove);
      expect(r.body).toMatchObject({ ok: false, error: REFUSED });
      expect(await read()).toBe(r.theirs);
    }
  });
});

const NOTE = `Your agent also changed other parts of ${REL}, outside the selected element. The step's diff shows them.`;

describe("an agent that cannot say what it writes, with nobody else writing", () => {
  const post = (prompt: string) => fetch(`${base}/api/edit`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ selection: LEDE, prompt }) });

  it("an ordinary edit that also changes another part of the file is accepted, and the result and the step say so", async () => {
    await writeFile(hold, "");
    const res = await post("make this text red fake:silent fake:elsewhere");
    const body = (await res.json()) as { ok: boolean; message: string; files: string[]; diffs?: Array<{ file: string }> };
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true, files: [REL] });
    expect(body.message.endsWith(NOTE)).toBe(true);
    expect(body.diffs?.map((d) => d.file)).toEqual([REL]);
    const steps = (await session())!.steps.filter((x) => x.n > 0);
    expect(steps.map((x) => x.kind)).toEqual(["prompt"]);
    expect(steps[0]!.summary).toContain(NOTE);
  });

  it("an edit on the selected element only is not marked; neither is an announcing agent's edit elsewhere", async () => {
    await writeFile(hold, "");
    const onElement = (await (await post("make this text red fake:silent")).json()) as { message: string };
    expect(onElement.message).not.toContain("also changed");
    const announced = (await (await post("make this text red fake:elsewhere")).json()) as { ok: boolean; message: string };
    expect(announced.ok).toBe(true);
    expect(announced.message).not.toContain("also changed");
  });
});

describe("a save and the agent's write in the same instant, by an agent that cannot say what it writes (the documented limit)", () => {
  /** Someone's save and, with nothing in between, the agent's write made from the saved file: Inspa can only see one text. */
  const sameInstant = (mine: (saved: string) => string): AgentAdapter => ({
    name: "fake",
    run: async (_task, opts) => {
      const abs = path.join(opts.cwd, REL);
      writeFileSync(abs, lineAbove(readFileSync(abs, "utf8")));
      writeFileSync(abs, mine(readFileSync(abs, "utf8")));
      opts.onEvent?.({ type: "file-changed", message: `Edited ${REL}`, file: REL });
      return { changedFiles: [REL], summary: "done" };
    },
  });

  it("the save is taken as part of the agent's step, nothing is lost on disk, and the step says the agent changed other parts", async () => {
    const mine = (saved: string) => saved.replace('<p className="lede">', '<p className="lede red">');
    agent = sameInstant(mine);
    const res = await fetch(`${base}/api/edit`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ selection: LEDE, prompt: "make this text red" }) });
    const body = (await res.json()) as { ok: boolean; message: string };
    expect(res.status).toBe(200);
    expect(body.message).toContain(NOTE);
    expect(await read()).toBe(mine(lineAbove(PAIR)));
    // One step, the agent's, with the save in it: Undo takes both out. This is the limit https://inspa.app/docs/agents.html states.
    expect((await session())!.steps.filter((x) => x.n > 0).map((x) => x.kind)).toEqual(["prompt"]);
    expect((await act("undo")).status).toBe(200);
    expect(await read()).toBe(PAIR);
  });
});

describe("the hand-off after an accepted edit with a save under it", () => {
  it("has the other save exactly once, and the agent's change", async () => {
    const r = await editWhile(LEDE, "make this text red", lineAbove);
    expect(r.status).toBe(200);
    const edited = await read();
    const res = await fetch(`${base}/api/session/handoff`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ notes: "red" }) });
    const body = (await res.json()) as { kept: string; handoff: { branch: string; steps: Array<{ n: number }> } };
    expect(res.status, JSON.stringify(body)).toBe(200);
    const handed = execFileSync("git", ["show", `${body.handoff.branch}:${REL}`], { cwd: repo, encoding: "utf8" });
    expect(handed).toBe(edited);
    expect(handed.split(SAVED).length - 1).toBe(1);
    // In the branch's whole change against main, too: the save's line is added once.
    const diff = git(repo, "diff", `main..${body.handoff.branch}`, "--", REL);
    expect(diff.split("\n").filter((l) => l === `+${SAVED}`)).toHaveLength(1);
    expect(diff.split("\n").filter((l) => l.startsWith("+") && l.includes("data-inspa-edit"))).toHaveLength(1);
    expect(body.handoff.steps.map((x) => x.n)).toEqual([1, 2]);
  });
});
