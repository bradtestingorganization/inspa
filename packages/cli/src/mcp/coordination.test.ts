/**
 * MCP coordination tools (#199): two MCP clients, each on its own server, sharing one run scheduler through one
 * coordinator, the way two agents in two terminals share the daemon. Asked through real MCP clients over in-process
 * transports, so it checks what an agent sees.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createSession, readAgentControls, RunScheduler, type Session, writeAgentControls } from "@inspa/core";
import {
  answerQuestionCommand,
  ClaimScopeOutputSchema,
  type CoordinationEvent,
  CoordinationEventSchema,
  ListRunsOutputSchema,
  MCP_COORDINATION_TOOL_NAMES,
  mcpCoordinationJsonSchema,
} from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answerQuestionCommandHandler, ScopeCoordinator } from "./coordination.js";
import { createMcpServer } from "./server.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const component = (name: string) => `export function ${name}() {\n  return <div className="${name.toLowerCase()}">${name}</div>;\n}\n`;

type Result = { content: Array<{ type: string; text?: string }>; isError?: boolean };
const text = (r: unknown) => (r as Result).content.map((c) => c.text ?? "").join("\n");

let root: string;
let session: Session;
let now: number;
let scheduler: RunScheduler;
let coordinator: ScopeCoordinator;
const closers: Array<() => Promise<void>> = [];

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-mcp-coord-"));
  mkdirSync(path.join(root, "src"), { recursive: true });
  for (const n of ["A", "B"]) writeFileSync(path.join(root, "src", `${n}.tsx`), component(n));
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init");
  session = await createSession(root, { name: "Coordination" });
  now = 1_000_000;
  scheduler = new RunScheduler({ root, session: () => session, now: () => now, sweepMs: 20 });
  coordinator = new ScopeCoordinator({ root, scheduler });
});

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  scheduler.close();
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

/** An MCP client named `name` on its own server, sharing the test's coordinator. */
async function agent(name: string) {
  const server = createMcpServer({ root, version: "test", coordination: coordinator });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name, version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  closers.push(async () => {
    await client.close();
    await server.close();
  });
  const call = async (tool: string, args: Record<string, unknown> = {}) => (await client.callTool({ name: tool, arguments: args })) as Result;
  return {
    client,
    call,
    claim: async (files: string[], elements?: string[]) =>
      ClaimScopeOutputSchema.parse(JSON.parse(text(await call("claim_scope", { files, ...(elements ? { elements } : {}) })))),
    runs: async () => ListRunsOutputSchema.parse(JSON.parse(text(await call("list_runs")))).runs,
  };
}

async function until(cond: () => boolean | Promise<boolean>, what: string, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("MCP coordination tools on the run scheduler (#199)", () => {
  it("lists the coordination tools, with their protocol input schemas, only when the server has a coordinator", async () => {
    const a = await agent("A");
    const { tools } = await a.client.listTools();
    for (const name of MCP_COORDINATION_TOOL_NAMES) {
      expect(tools.find((t) => t.name === name)?.inputSchema).toEqual(mcpCoordinationJsonSchema(name));
    }
    // One tool per name: the coordinator's ask_designer takes the runs desk's place.
    expect(tools.filter((t) => t.name === "ask_designer")).toHaveLength(1);
    expect(MCP_COORDINATION_TOOL_NAMES).toEqual(["claim_scope", "release_scope", "report_progress", "ask_designer", "post_comment", "list_runs"]);

    const plain = createMcpServer({ root, version: "test" });
    const [x, y] = InMemoryTransport.createLinkedPair();
    const c = new Client({ name: "plain", version: "0" });
    await Promise.all([plain.connect(x), c.connect(y)]);
    const names = (await c.listTools()).tools.map((t) => t.name);
    expect(names).not.toContain("claim_scope");
    expect(names).not.toContain("list_runs");
    expect(names).not.toContain("post_comment");
    // Without a coordinator, ask_designer is the runs desk's (text, quickAnswers, target).
    const desk = (await c.listTools()).tools.find((t) => t.name === "ask_designer");
    expect(Object.keys((desk?.inputSchema as { properties: object }).properties)).toEqual(["text", "quickAnswers", "target"]);
    await c.close();
    await plain.close();
  });

  it("A is granted, B queues naming A, A's release lands its edit and grants B; list_runs shows both", async () => {
    const a = await agent("agent-a");
    const b = await agent("agent-b");

    const ca = await a.claim(["src/A.tsx"], ["src/A.tsx:2:10"]);
    expect(ca.status).toBe("granted");
    const cb = await b.claim(["src/A.tsx"]);
    expect(cb).toMatchObject({ status: "queued", holder: "agent-a" });
    if (ca.status !== "granted" || cb.status !== "queued") throw new Error("unreachable");

    // Both show, with owner agent, scope and state; both are external runs.
    let runs = await b.runs();
    expect(runs.find((r) => r.runId === ca.leaseId)).toMatchObject({
      agent: "agent-a",
      scope: { files: ["src/A.tsx"], elements: ["src/A.tsx:2:10"] },
      state: "running",
      external: true,
    });
    expect(runs.find((r) => r.runId === cb.leaseId)).toMatchObject({ agent: "agent-b", scope: { files: ["src/A.tsx"] }, state: "queued", external: true });

    // B may not give back A's lease.
    const stolen = await b.call("release_scope", { leaseId: ca.leaseId });
    expect(stolen.isError).toBe(true);
    expect(text(stolen)).toMatch(/agent-a's, not yours/);

    // A edits its file, reports progress, then releases: the edit lands as A's step and B is granted.
    writeFileSync(path.join(root, "src", "A.tsx"), component("A").replace('"a"', '"a pop"'));
    expect((await a.call("report_progress", { runId: ca.leaseId, plan: ["Make A pop"], step: "Editing A", status: "working" })).isError).toBeFalsy();
    expect(JSON.parse(text(await a.call("release_scope", { leaseId: ca.leaseId })))).toMatchObject({ released: ca.leaseId });
    await until(() => scheduler.get(ca.leaseId)?.state === "landed", "A to land");
    await until(async () => (await b.claim(["src/A.tsx"])).status === "granted", "B to be granted");
    expect(await b.claim(["src/A.tsx"])).toEqual({ status: "granted", leaseId: cb.leaseId });

    const landed = scheduler.get(ca.leaseId)!;
    expect(landed.author.agent).toBe("agent-a");
    expect(landed.landed?.step).toBeGreaterThan(0);
    expect(git(root, "show", `${landed.landed!.sha}:src/A.tsx`)).toContain('"a pop"');
    expect(readFileSync(path.join(root, "src", "A.tsx"), "utf8")).toContain('"a pop"');

    runs = await a.runs();
    expect(runs.find((r) => r.runId === ca.leaseId)).toMatchObject({
      state: "landed",
      progress: { status: "working", step: "Editing A", plan: ["Make A pop"] },
    });
    expect(runs.find((r) => r.runId === cb.leaseId)).toMatchObject({ state: "running", agent: "agent-b" });

    await b.call("release_scope", { leaseId: cb.leaseId });
    await until(() => scheduler.get(cb.leaseId)?.state === "landed", "B to land");
  });

  it("a lease not renewed for 30 s is released, and the next claim is granted", async () => {
    // The lease sweep runs only when this test says (#1352): its interval is a fake one, and the clock is `now`.
    scheduler.close();
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    scheduler = new RunScheduler({ root, session: () => session, now: () => now, sweepMs: 20 });
    coordinator = new ScopeCoordinator({ root, scheduler });
    const sweep = () => vi.advanceTimersByTime(20);
    // A run renews its lease once it has read its files' starting tree (git, so slow on a loaded runner). Moving the
    // clock before that renewal lands would let it push A's expiry past the end of the test: wait for it first.
    const started = new Set<string>();
    scheduler.subscribe((r) => {
      if (r.state === "running" && r.base) started.add(r.id);
    });

    const a = await agent("agent-a");
    const b = await agent("agent-b");
    const ca = await a.claim(["src/B.tsx"]);
    const cb = await b.claim(["src/B.tsx"]);
    expect(cb).toMatchObject({ status: "queued", holder: "agent-a" });
    if (ca.status !== "granted" || cb.status !== "queued") throw new Error("unreachable");
    await until(() => started.has(ca.leaseId), "A's run to start");

    // B keeps calling tools at 20 s: that renews B's leases, not A's.
    now += 20_000;
    await b.runs();
    sweep();
    expect(scheduler.get(ca.leaseId)?.state).toBe("running");

    // A calls one tool (any tool renews its lease), then goes quiet for 31 s.
    await a.runs();
    now += 29_000;
    sweep();
    expect(scheduler.get(ca.leaseId)?.state).toBe("running");
    now += 2_000;
    sweep();
    expect(scheduler.get(ca.leaseId)?.state).toBe("failed");
    expect(scheduler.get(ca.leaseId)?.error).toMatch(/lease expired/);
    expect(scheduler.get(cb.leaseId)?.state).toBe("running");
    expect(await b.claim(["src/B.tsx"])).toEqual({ status: "granted", leaseId: cb.leaseId });
    await b.call("release_scope", { leaseId: cb.leaseId });
  });

  it("refuses a claim on a locked element, and a queued claim given back is cancelled", async () => {
    writeAgentControls(root, { lock: "src/A.tsx:2" });
    expect(readAgentControls(root).locks).toEqual(["src/A.tsx:2"]);
    const a = await agent("agent-a");
    const refused = await a.claim(["src/A.tsx"], ["src/A.tsx:2:10"]);
    expect(refused).toMatchObject({ status: "refused", locked: ["src/A.tsx:2:10"] });
    expect(scheduler.list()).toHaveLength(0);

    const b = await agent("agent-b");
    const ca = await a.claim(["src/A.tsx"]);
    const cb = await b.claim(["src/A.tsx"]);
    if (ca.status !== "granted" || cb.status !== "queued") throw new Error(`unexpected ${ca.status}/${cb.status}`);
    expect(JSON.parse(text(await b.call("release_scope", { leaseId: cb.leaseId })))).toMatchObject({ state: "stopped" });
    await a.call("release_scope", { leaseId: ca.leaseId });
    await until(() => scheduler.get(ca.leaseId)?.state === "landed", "A to land");
  });

  it("checks arguments against the protocol schema", async () => {
    const a = await agent("agent-a");
    const r = await a.call("claim_scope", { files: [] });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/Invalid arguments for claim_scope: `files`/);
  });

  it("ask_designer sends question.asked and resolves when questions.answer is sent; the asker's lease is kept alive meanwhile", async () => {
    const events: CoordinationEvent[] = [];
    coordinator = new ScopeCoordinator({ root, scheduler, onEvent: (e) => events.push(CoordinationEventSchema.parse(e)), keepAliveMs: 10, now: () => now });
    const a = await agent("agent-a");
    const ca = await a.claim(["src/A.tsx"]);
    if (ca.status !== "granted") throw new Error("unreachable");

    const asking = a.call("ask_designer", { question: "Overdue first, or by date?", options: ["Overdue first", "By date"], elementId: "src/A.tsx:2:10" });
    await until(() => events.length === 1, "question.asked");
    const asked = events[0]!;
    if (asked.type !== "question.asked") throw new Error(`unexpected ${asked.type}`);
    expect(asked.question).toMatchObject({
      agent: "agent-a",
      runId: ca.leaseId,
      question: "Overdue first, or by date?",
      options: ["Overdue first", "By date"],
      elementId: "src/A.tsx:2:10",
    });
    expect(coordinator.questions().map((q) => q.id)).toEqual([asked.question.id]);

    // Waiting on the designer is not being dead: 40 s go by and the lease holds.
    now += 40_000;
    await new Promise((r) => setTimeout(r, 80));
    expect(scheduler.get(ca.leaseId)?.state).toBe("running");

    // The command, checked against its protocol schema: a blank answer and an unknown question are refused.
    expect(answerQuestionCommand.request.safeParse({ questionId: asked.question.id, answer: "Overdue first" }).success).toBe(true);
    expect(answerQuestionCommandHandler(coordinator, { questionId: asked.question.id, answer: "  " })).toMatchObject({ status: 400 });
    expect(answerQuestionCommandHandler(coordinator, { questionId: "q-nope", answer: "x" })).toMatchObject({ status: 404, body: { reason: "not-found" } });
    const ok = answerQuestionCommandHandler(coordinator, { questionId: asked.question.id, answer: "Overdue first" });
    expect(ok).toEqual({ status: 200, body: { ok: true, questionId: asked.question.id } });
    expect(answerQuestionCommand.response.parse(ok.body)).toEqual(ok.body);

    const r = await asking;
    expect(r.isError).toBeFalsy();
    expect(JSON.parse(text(r))).toEqual({ answer: "Overdue first" });
    expect(events[1]).toEqual({ type: "question.answered", questionId: asked.question.id, answer: "Overdue first" });
    expect(coordinator.questions()).toEqual([]);
    // Answered once: a second answer finds nothing waiting.
    expect(answerQuestionCommandHandler(coordinator, { questionId: asked.question.id, answer: "By date" })).toMatchObject({ status: 404 });

    await a.call("release_scope", { leaseId: ca.leaseId });
    await until(() => scheduler.get(ca.leaseId)?.state === "landed", "A to land");
  });

  it("ask_designer stops waiting when the client cancels the call", async () => {
    const events: CoordinationEvent[] = [];
    coordinator = new ScopeCoordinator({ root, scheduler, onEvent: (e) => events.push(e) });
    const a = await agent("agent-a");
    const controller = new AbortController();
    const asking = a.client.callTool({ name: "ask_designer", arguments: { question: "Which screen?" } }, undefined, { signal: controller.signal });
    await until(() => events.length === 1, "question.asked");
    controller.abort();
    await expect(asking).rejects.toThrow();
    await until(() => coordinator.questions().length === 0, "the question to be withdrawn");
    const id = (events[0] as Extract<CoordinationEvent, { type: "question.asked" }>).question.id;
    expect(answerQuestionCommandHandler(coordinator, { questionId: id, answer: "late" })).toMatchObject({ status: 404 });
  });

  it("post_comment sends one comment.created pinned to the element", async () => {
    const events: CoordinationEvent[] = [];
    coordinator = new ScopeCoordinator({ root, scheduler, onEvent: (e) => events.push(CoordinationEventSchema.parse(e)), now: () => now });
    const critic = await agent("a11y-critic");
    const r = await critic.call("post_comment", { elementId: "src/B.tsx:2:10", body: "This text is 3.1:1 on its background; needs 4.5:1." });
    expect(r.isError).toBeFalsy();
    const { commentId } = JSON.parse(text(r)) as { commentId: string };
    expect(events).toEqual([
      {
        type: "comment.created",
        comment: { id: commentId, agent: "a11y-critic", elementId: "src/B.tsx:2:10", body: "This text is 3.1:1 on its background; needs 4.5:1.", at: now },
      },
    ]);
    expect(coordinator.listComments().map((c) => c.id)).toEqual([commentId]);

    const bad = await critic.call("post_comment", { body: "no element" });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toMatch(/`elementId`/);
    const noLine = await critic.call("post_comment", { elementId: "src/B.tsx", body: "a file is not an element" });
    expect(noLine.isError).toBe(true);
    expect(text(noLine)).toMatch(/file:line/);
    expect(events).toHaveLength(1);
  });
});
