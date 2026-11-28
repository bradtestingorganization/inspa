// Is the warm agent really reused? (#1701) Through the product's own path, with real git and a real
// design session, and a stand-in for the Claude Agent SDK instead of a real agent:
//   PUT /api/selection (what the UI does when the designer selects) → three POST /api/edit.
// The edit API is given a NEW ClaudeAgent for every edit, as `getAgentFor` does; what survives from
// edit to edit is the warm pool. The timings each edit records must then show one session with turns
// 1, 2, 3, and `inspa doctor --timings` must print it; the cold path must show a new session each time.
// An edit that changes no file must be in the table too.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClaudeAgent, formatTimingTable, recentEditTimings, WarmPool, type QueryFn, type SdkMessage, type StartupFn, type ToolDecision } from "@inspa/core";
import { createEditApi, prepareEditAgent } from "./edit-api.js";
import { createSelectionApi } from "./selection-api.js";
import { createSessionState } from "./session-state.js";

const REL = "src/Hero.tsx";
const HERO = `import React from "react";

export function Hero() {
  return (
    <section>
      <h1 className="title">Welcome</h1>
      <p>Lead text</p>
    </section>
  );
}
`;
const HEADING = { src: `${REL}:6:7`, component: "Hero", tag: "h1", text: "Welcome" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let repo: string;
let server: Server | undefined;
let pool: WarmPool;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-warm-reuse-"));
  repo = path.join(dir, "repo");
  await mkdir(path.join(repo, "src"), { recursive: true });
  await writeFile(path.join(repo, REL), HERO);
  await writeFile(path.join(repo, ".gitignore"), ".inspa/\n");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  pool = new WarmPool();
});

afterEach(async () => {
  pool.closeAll();
  if (server?.listening) await new Promise<void>((r) => server!.close(() => r()));
  server = undefined;
  await rm(dir, { recursive: true, force: true });
});

type Permit = (tool: string, input: Record<string, unknown>) => Promise<ToolDecision>;

/** What one Claude Code turn does here: say something, edit the heading through the permission callback (or not), answer. */
async function* turn(options: Record<string, unknown>, session: string, n: number, change: boolean): AsyncGenerator<SdkMessage> {
  yield { type: "system", subtype: "init", session_id: session };
  yield { type: "assistant", message: { content: [{ type: "text", text: "Looking at the heading." }], usage: { input_tokens: 30, cache_read_input_tokens: n === 1 ? 0 : 19_000 + n } } };
  if (change) {
    const file = path.join(repo, REL);
    // The Edit writes exactly what its input says, as Claude Code's does: the landing check takes that text to be the agent's (#1780).
    const was = await readFile(file, "utf8");
    const old = /className="title[^"]*"/.exec(was)![0];
    const input = { file_path: file, old_string: old, new_string: `className="title t${session.slice(0, 2)}${n}"` };
    yield { type: "assistant", message: { content: [{ type: "tool_use", name: "Edit", input }] } };
    const decision = await (options.canUseTool as Permit)("Edit", input);
    if (decision.behavior !== "allow") throw new Error(`the edit was refused: ${decision.message}`);
    await writeFile(file, was.replace(old, input.new_string));
  }
  yield { type: "result", subtype: "success", result: change ? `Headline: Heading ${n}\nChanged the heading.` : "Headline: Nothing to change\nThe tokens have no darker colour.", ttft_ms: 800 + n, time_to_request_ms: 120 };
}

/** A stand-in for the SDK: `startup()` makes one long-lived process per call, `query()` one process per call. */
function standIn(noChangeOn?: number) {
  const count = { startups: 0, coldQueries: 0, warmMessages: [] as number[] };
  const startup: StartupFn = async ({ options }) => {
    const id = ++count.startups;
    count.warmMessages.push(0);
    return {
      query: (input) =>
        (async function* (): AsyncGenerator<SdkMessage> {
          let n = 0;
          for await (const _ of input) {
            n++;
            count.warmMessages[id - 1] = n;
            yield* turn(options, `wa${id}00000-warm`, n, n !== noChangeOn);
          }
        })(),
      close: () => undefined,
    };
  };
  const query: QueryFn = ({ options }) => {
    const id = ++count.coldQueries;
    return turn(options, `c${id}000000-cold`, 1, id !== noChangeOn);
  };
  return { startup, query, count };
}

async function serve(agent: () => ClaudeAgent): Promise<string> {
  const state = createSessionState(repo, { resume: false });
  const editOpts = { root: repo, agent, session: state };
  const edit = createEditApi(editOpts);
  // As in server.ts: a selection starts the edit agent.
  const selection = createSelectionApi({ onSelect: () => prepareEditAgent(editOpts) });
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (!selection(req, res, url.pathname) && !edit(req, res, url.pathname) && !state.handle(req, res)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

const select = (base: string) => fetch(`${base}/api/selection`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ src: HEADING.src, component: HEADING.component }) });
async function editOnce(base: string, prompt: string): Promise<{ ok: boolean; files?: string[] }> {
  const res = await fetch(`${base}/api/edit`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ selection: HEADING, prompt }) });
  return (await res.json()) as { ok: boolean; files?: string[] };
}
/** The edits as `inspa doctor --timings` reads them, oldest first. */
const timings = async () => (await recentEditTimings(repo)).reverse();

describe("the warm agent across consecutive edits, through /api/selection and /api/edit (#1701)", () => {
  it("warm on: one process is started at the selection and serves all three edits as turns 1, 2, 3 of one session", async () => {
    const sdk = standIn();
    const base = await serve(() => new ClaudeAgent({ model: "haiku", warm: true, startup: sdk.startup, query: sdk.query, pool }));
    expect((await select(base)).status).toBe(200);
    for (const prompt of ["slightly larger", "a little bolder", "more space below"]) expect(await editOnce(base, prompt)).toMatchObject({ ok: true, files: [REL] });

    expect(sdk.count).toEqual({ startups: 1, coldQueries: 0, warmMessages: [3] });
    const rows = await timings();
    expect(rows.map((r) => r.title)).toEqual(["slightly larger", "a little bolder", "more space below"]);
    expect(rows.map((r) => r.timing.warm)).toEqual([true, true, true]);
    expect(rows.map((r) => r.timing.start?.session)).toEqual(["wa100000", "wa100000", "wa100000"]);
    expect(rows.map((r) => r.timing.start?.turn)).toEqual([1, 2, 3]);
    expect(rows.map((r) => r.timing.start?.cacheReadTokens)).toEqual([0, 19_002, 19_003]);
    // The later prompts carry only the request and its element.
    expect(rows[1]!.timing.start!.promptChars!).toBeLessThan(rows[0]!.timing.start!.promptChars!);
    for (const { timing: t } of rows) {
      expect(t.mode).toBe("scoped");
      expect(t.start).toMatchObject({ files: 1, requestMs: 120 });
      // The stamps are in order: handed over, taken, first output, first tool call.
      expect(t.agentReadyMs!).toBeGreaterThanOrEqual(t.agentStartedMs!);
      expect(t.firstOutputMs!).toBeGreaterThanOrEqual(t.agentReadyMs!);
      expect(t.firstToolMs!).toBeGreaterThanOrEqual(t.firstOutputMs!);
    }
    const table = formatTimingTable(await recentEditTimings(repo));
    expect(table).toContain("Start, broken down");
    expect(table.match(/wa100000 warm/g)).toHaveLength(3);
  });

  it("warm off (the default): every edit is a new process and a new session at turn 1, and nothing is started at the selection", async () => {
    const sdk = standIn();
    const base = await serve(() => new ClaudeAgent({ model: "haiku", startup: sdk.startup, query: sdk.query, pool }));
    await select(base);
    for (const prompt of ["slightly larger", "a little bolder", "more space below"]) expect(await editOnce(base, prompt)).toMatchObject({ ok: true });

    expect(sdk.count).toEqual({ startups: 0, coldQueries: 3, warmMessages: [] });
    const rows = await timings();
    expect(rows.map((r) => r.timing.warm)).toEqual([undefined, undefined, undefined]);
    expect(rows.map((r) => r.timing.start?.session)).toEqual(["c1000000", "c2000000", "c3000000"]);
    expect(rows.map((r) => r.timing.start?.turn)).toEqual([1, 1, 1]);
    // Every cold prompt is the full one (and it grows with the session's history; it never shrinks to a follow-up).
    const chars = rows.map((r) => r.timing.start!.promptChars!);
    expect(chars[1]!).toBeGreaterThanOrEqual(chars[0]!);
    expect(chars[2]!).toBeGreaterThanOrEqual(chars[1]!);
  });

  it("an edit sent without a selection first still gets the warm agent from the second edit on", async () => {
    const sdk = standIn();
    const base = await serve(() => new ClaudeAgent({ model: "haiku", warm: true, startup: sdk.startup, query: sdk.query, pool }));
    for (const prompt of ["slightly larger", "a little bolder", "more space below"]) expect(await editOnce(base, prompt)).toMatchObject({ ok: true });
    // The first edit found no warm agent and ran cold; finishing it started one, which served the next two.
    expect(sdk.count).toEqual({ startups: 1, coldQueries: 1, warmMessages: [2] });
    expect((await timings()).map((r) => [r.timing.warm ?? false, r.timing.start?.turn])).toEqual([[false, 1], [true, 1], [true, 2]]);
  });

  it("an edit that changes no file is in the timings too, marked, with its own breakdown; the warm agent goes on after it", async () => {
    const sdk = standIn(2);
    const base = await serve(() => new ClaudeAgent({ model: "haiku", warm: true, startup: sdk.startup, query: sdk.query, pool }));
    await select(base);
    expect(await editOnce(base, "slightly larger")).toMatchObject({ ok: true, files: [REL] });
    expect(await editOnce(base, "slightly darker")).toMatchObject({ ok: true, files: [] });
    expect(await editOnce(base, "more space below")).toMatchObject({ ok: true, files: [REL] });

    expect(sdk.count).toEqual({ startups: 1, coldQueries: 0, warmMessages: [3] });
    const rows = await timings();
    expect(rows.map((r) => [r.title, r.unchanged ?? false, r.timing.start?.turn])).toEqual([
      ["slightly larger", false, 1],
      ["slightly darker", true, 2],
      ["more space below", false, 3],
    ]);
    const none = rows[1]!.timing;
    expect(none.firstWriteMs).toBeUndefined();
    expect(none.doneMs!).toBeGreaterThanOrEqual(none.agentFinishedMs!);
    expect(formatTimingTable(await recentEditTimings(repo))).toMatch(/\(no file changed\) slightly darker/);
  });
});
