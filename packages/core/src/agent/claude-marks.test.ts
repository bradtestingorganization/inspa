/**
 * The marks of a Claude run's start (#1701), with no real AI: `StartMarks` on its own, and through
 * `ClaudeAgent` on the cold path (an injected `query`) and the warm path (an injected `startup`).
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClaudeAgent, type QueryFn, type SdkMessage } from "./claude.js";
import { contextOf, shortSession, StartMarks } from "./claude-marks.js";
import { WarmPool, type StartupFn } from "./claude-warm.js";
import type { AgentMark, EditTask } from "./types.js";

const init = (session: string): SdkMessage => ({ type: "system", subtype: "init", session_id: session });
const said = (usage?: unknown): SdkMessage => ({ type: "assistant", message: { content: [{ type: "text", text: "Looking." }], ...(usage ? { usage } : {}) } });
const done = (extra: Record<string, unknown> = {}): SdkMessage => ({ type: "result", subtype: "success", result: "Headline: Done\nDone.", ...extra });

describe("StartMarks (#1701)", () => {
  it("turns init, the first assistant message and the result into ready, first-output and report, once each", () => {
    const marks: AgentMark[] = [];
    const m = new StartMarks({ onMark: (x) => marks.push(x), turn: 3, warm: true });
    m.prompt(1200, 1, undefined);
    m.see(init("0f3a9c2e-first-session"));
    m.see(init("ffffffff-second-session")); // a second init of the same run changes nothing
    m.see(said({ input_tokens: 12, cache_creation_input_tokens: 300, cache_read_input_tokens: 18_000, output_tokens: 40 }));
    m.see(said({ input_tokens: 99_999 }));
    m.see(done({ time_to_request_ms: 410, ttft_ms: 2300, duration_api_ms: 5100, num_turns: 3 }));
    m.see(done({ ttft_ms: 1 }));
    expect(marks).toEqual([
      { type: "prompt", chars: 1200, files: 1 },
      { type: "ready", session: "0f3a9c2e", turn: 3, warm: true },
      { type: "first-output", contextTokens: 18_312, cacheReadTokens: 18_000 },
      { type: "report", requestMs: 410, ttftMs: 2300, apiMs: 5100, turns: 3 },
    ]);
  });

  it("passes on only what was reported: no session, no usage and no timings give marks without numbers, never zeros", () => {
    const marks: AgentMark[] = [];
    const m = new StartMarks({ onMark: (x) => marks.push(x), turn: 1, warm: false });
    m.see({ type: "system", subtype: "init" });
    m.see(said());
    m.see(done({ ttft_ms: "soon", time_to_request_ms: -4, duration_api_ms: Number.NaN }));
    expect(marks).toEqual([{ type: "ready", turn: 1 }, { type: "first-output" }]);
  });

  it("does nothing without a listener, and a listener that throws never fails the run", () => {
    expect(() => new StartMarks({ onMark: undefined, turn: 1, warm: false }).see(init("abc"))).not.toThrow();
    const m = new StartMarks({
      onMark: () => {
        throw new Error("listener broke");
      },
      turn: 1,
      warm: false,
    });
    expect(() => {
      m.prompt(10, undefined, undefined);
      m.see(init("abc"));
      m.see(said());
      m.see(done({ ttft_ms: 5 }));
    }).not.toThrow();
  });

  it("shortSession keeps 8 letters or digits; contextOf sums what the call was sent", () => {
    expect(shortSession("0f3a9c2e-first")).toBe("0f3a9c2e");
    expect(shortSession("--")).toBeUndefined();
    expect(shortSession(42)).toBeUndefined();
    expect(contextOf({ input_tokens: 5, cache_read_input_tokens: 0 })).toEqual({ contextTokens: 5, cacheReadTokens: 0 });
    expect(contextOf({ output_tokens: 9 })).toEqual({});
    expect(contextOf(undefined)).toEqual({});
  });
});

describe("ClaudeAgent sends the marks of an edit's start (#1701)", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "inspa-claude-marks-"));
    await writeFile(join(dir, "App.tsx"), "export const App = () => <h1>Hello</h1>;\n");
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const task = (): EditTask => ({ prompt: "slightly larger", context: { target: { file: "App.tsx", line: 1, column: 26, component: "App" }, surroundingSource: "<h1>Hello</h1>", surroundingStartLine: 1 } });
  const edit = (n: number) => writeFile(join(dir, "App.tsx"), `export const App = () => <h1 data-n="${n}">Hello</h1>;\n`);

  it("cold: every edit is a new session at turn 1, and is never marked warm", async () => {
    let calls = 0;
    const query: QueryFn = () =>
      (async function* (): AsyncGenerator<SdkMessage> {
        const n = ++calls;
        yield init(`c01d000${n}-aaaa`);
        yield said({ input_tokens: 20_000 + n, cache_read_input_tokens: 0 });
        await edit(n);
        yield done({ ttft_ms: 900, time_to_request_ms: 150 });
      })();
    const seen: AgentMark[][] = [];
    for (let i = 0; i < 2; i++) {
      const marks: AgentMark[] = [];
      const result = await new ClaudeAgent({ query }).run(task(), { cwd: dir, onMark: (m) => marks.push(m) });
      expect(result.warm).toBeUndefined();
      seen.push(marks);
    }
    expect(seen.map((marks) => marks.find((m) => m.type === "ready"))).toEqual([
      { type: "ready", session: "c01d0001", turn: 1 },
      { type: "ready", session: "c01d0002", turn: 1 },
    ]);
    expect(seen[0]!.map((m) => m.type)).toEqual(["prompt", "ready", "first-output", "report"]);
    const prompt = seen[0]![0] as Extract<AgentMark, { type: "prompt" }>;
    expect(prompt.files).toBe(1); // a one-element edit is scoped to its file
    expect(prompt.chars).toBeGreaterThan(task().prompt.length);
  });

  it("warm: consecutive edits are turns 1, 2, 3 of one session, marked warm, and the later prompts are shorter", async () => {
    let startups = 0;
    const startup: StartupFn = async () => {
      startups++;
      const session = `aa${startups}aaaaa-bbbb`;
      return {
        query: (input) =>
          (async function* (): AsyncGenerator<SdkMessage> {
            let n = 0;
            for await (const _ of input) {
              n++;
              yield init(session);
              yield said({ input_tokens: 40, cache_read_input_tokens: n === 1 ? 0 : 20_000 });
              await edit(n);
              yield done({ ttft_ms: 700 });
            }
          })(),
        close: () => undefined,
      };
    };
    const coldCalls: unknown[] = [];
    const query: QueryFn = (p) => {
      coldCalls.push(p);
      throw new Error("the cold path must not run");
    };
    const pool = new WarmPool();
    const agent = () => new ClaudeAgent({ query, startup, warm: true, pool }); // a new adapter per edit, like `getAgentFor`
    agent().prepare({ cwd: dir });
    const ready: Array<Extract<AgentMark, { type: "ready" }>> = [];
    const prompts: number[] = [];
    const cached: Array<number | undefined> = [];
    for (let i = 0; i < 3; i++) {
      const result = await agent().run(task(), {
        cwd: dir,
        onMark: (m) => {
          if (m.type === "ready") ready.push(m);
          if (m.type === "prompt") prompts.push(m.chars);
          if (m.type === "first-output") cached.push(m.cacheReadTokens);
        },
      });
      expect(result.warm).toBe(true);
      agent().prepare({ cwd: dir }); // what Inspa does after every edit
    }
    pool.closeAll();
    expect(startups).toBe(1);
    expect(coldCalls).toHaveLength(0);
    expect(ready).toEqual([
      { type: "ready", session: "aa1aaaaa", turn: 1, warm: true },
      { type: "ready", session: "aa1aaaaa", turn: 2, warm: true },
      { type: "ready", session: "aa1aaaaa", turn: 3, warm: true },
    ]);
    expect(cached).toEqual([0, 20_000, 20_000]);
    expect(prompts[1]).toBeLessThan(prompts[0]!);
    expect(prompts[2]).toBe(prompts[1]);
  });
});
