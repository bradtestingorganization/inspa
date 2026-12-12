/**
 * OP-5 (#1448): prompt with nothing selected on every agent. Codex and Cursor plan an open run from their recorded-format
 * streams (fixtures/README.md: `*-open-plan.jsonl`), fed through each adapter's injected transport; the plan is read by
 * the same `planOpenRun` and turned into the edit scope by the same `scopedFiles` → `openPlanScope` as Claude's and the
 * fake agent's. A guest's prompt is refused before either agent starts.
 */
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { OPEN_RUN_GUEST_REFUSAL, openPlanScope, openRunUnsupported, planOpenRun, type OpenRunContext } from "@inspa/agents";
import {
  CursorAgent,
  OpenAIAgent,
  scopedFiles,
  type AgentEvent,
  type CodexEvent,
  type CodexLike,
  type CodexThreadOptions,
  type CursorChild,
  type CursorSpawner,
  type EditTask,
} from "../index.js";

const LEDGERLY = fileURLToPath(new URL("../../../../examples/ledgerly", import.meta.url));

/** The fixture's lines with `__CWD__` replaced by `cwd`. */
function fixtureLines(name: string, cwd: string): string[] {
  return readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), "utf8")
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => l.replaceAll("__CWD__", cwd.replaceAll("\\", "/")));
}

const OPEN: OpenRunContext = {
  screens: [
    { route: "/dashboard", file: "src/dashboard/DashboardPage.tsx", name: "Dashboard", source: "page" },
    { route: "/invoices", file: "src/billing/InvoicesPage.tsx", name: "Invoices", source: "page" },
  ],
  visible: ["/dashboard", "/invoices"],
  shell: ["src/App.tsx"],
};

const openTask = (extra: Partial<EditTask> = {}): EditTask => ({
  prompt: "make the invoices table header bold",
  context: { target: { file: "src/App.tsx", line: 1 } },
  openRun: OPEN,
  ...extra,
});

const PLAN_ITEMS = [{ file: "src/billing/InvoicesPage.tsx", screen: "/invoices", why: "bold the invoices table header" }];

/** A Codex stub that replays `events` for every thread and records the thread options and the input. */
function codexReplay(events: CodexEvent[]) {
  const threads: CodexThreadOptions[] = [];
  const inputs: unknown[] = [];
  const codex: CodexLike = {
    startThread: (options) => {
      threads.push(options);
      return {
        runStreamed: async (input) => {
          inputs.push(input);
          return {
            events: (async function* () {
              yield* events;
            })(),
          };
        },
      };
    },
  };
  return { codex, threads, inputs };
}

/** A spawner whose child prints `lines` on stdout and exits 0; records each call's args. */
function cursorReplay(lines: string[]) {
  const calls: string[][] = [];
  const spawn: CursorSpawner = (_cmd, args) => {
    calls.push(args);
    const ee = new EventEmitter();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const child: CursorChild = { stdout, stderr, kill: () => true, on: ee.on.bind(ee) as CursorChild["on"] };
    setImmediate(() => {
      for (const l of lines) stdout.write(`${l}\n`);
      stdout.end();
      stderr.end();
      setTimeout(() => ee.emit("close", 0, null), 5);
    });
    return child;
  };
  return { spawn, calls };
}

describe("OpenAIAgent.planOpen (OP-5): fixtures/codex-sdk-0.167.0-open-plan.jsonl", () => {
  it("answers a nothing-selected prompt with a plan, read-only, and the plan scopes the edit like every agent's", async () => {
    const events = fixtureLines("codex-sdk-0.167.0-open-plan.jsonl", LEDGERLY).map((l) => JSON.parse(l) as CodexEvent);
    const { codex, threads, inputs } = codexReplay(events);
    const agent = new OpenAIAgent({ codex });
    const seen: AgentEvent[] = [];
    const task = openTask();
    const planned = await planOpenRun(task, (prompt) => agent.planOpen(task, prompt, { cwd: LEDGERLY, onEvent: (e) => seen.push(e) }));

    expect(planned.openRun?.plan?.items).toEqual(PLAN_ITEMS);
    expect(planned.context.target).toEqual({ file: "src/billing/InvoicesPage.tsx", line: 1 });
    // One read-only turn, on the open-run prompt (the screens, then the PLAN: instruction).
    expect(threads).toHaveLength(1);
    expect(threads[0]).toMatchObject({ sandboxMode: "read-only", workingDirectory: LEDGERLY, networkAccessEnabled: false });
    expect(inputs[0]).toMatch(/^You are planning a change/);
    expect(inputs[0]).toContain("- /invoices (Invoices): src/billing/InvoicesPage.tsx");
    expect(inputs[0]).toContain("PLAN: <file> | <screen route, or * for every screen> | <why, a few words>");
    expect(seen[0]).toEqual({ type: "status", message: "OpenAI Codex: finding what to change" });
    // Plan → scope: the one helper every agent's open run goes through.
    expect(scopedFiles(planned, LEDGERLY)).toEqual(openPlanScope(planned.openRun!.plan!, LEDGERLY));
    expect(scopedFiles(planned, LEDGERLY)?.[0]).toBe("src/billing/InvoicesPage.tsx");
  });

  it("fails a planning turn that changes a file (planning is read-only)", async () => {
    const write: CodexEvent = {
      type: "item.completed",
      item: { id: "w", type: "file_change", changes: [{ path: "src/App.tsx", kind: "update" }], status: "completed" },
    };
    const { codex } = codexReplay([{ type: "turn.started" }, write, { type: "turn.completed" }]);
    await expect(new OpenAIAgent({ codex }).planOpen(openTask(), "plan", { cwd: LEDGERLY })).rejects.toThrow(/while planning; planning is read-only/);
  });

  it("refuses a guest's prompt before Codex starts: planning doesn't run in a guest's sandbox yet", async () => {
    const { codex, threads } = codexReplay([]);
    await expect(new OpenAIAgent({ codex }).planOpen(openTask({ sandbox: "guest" }), "plan", { cwd: LEDGERLY })).rejects.toThrow(
      /guest's run: finding what to change reads the whole project, which a guest's sandbox doesn't allow yet/,
    );
    expect(threads).toHaveLength(0);
  });
});

describe("CursorAgent.planOpen (OP-5): fixtures/cursor-cli-stream-json-open-plan.jsonl", () => {
  it("answers a nothing-selected prompt with a plan in ask mode, and the plan scopes the edit like every agent's", async () => {
    const { spawn, calls } = cursorReplay(fixtureLines("cursor-cli-stream-json-open-plan.jsonl", LEDGERLY));
    const agent = new CursorAgent({ spawn, bin: "cursor-agent" });
    const seen: AgentEvent[] = [];
    const task = openTask();
    const planned = await planOpenRun(task, (prompt) => agent.planOpen(task, prompt, { cwd: LEDGERLY, onEvent: (e) => seen.push(e) }));

    expect(planned.openRun?.plan?.items).toEqual(PLAN_ITEMS);
    expect(calls).toHaveLength(1);
    const args = calls[0]!;
    expect(args).toEqual(expect.arrayContaining(["--mode", "ask", "--workspace", LEDGERLY]));
    expect(args).not.toContain("--force");
    expect(args.at(-1)).toMatch(/^You are planning a change/);
    expect(seen.map((e) => e.type)).toEqual(["status", "text", "tool", "text"]);
    expect(seen[0]).toEqual({ type: "status", message: "Cursor: finding what to change" });
    expect(scopedFiles(planned, LEDGERLY)).toEqual(openPlanScope(planned.openRun!.plan!, LEDGERLY));
  });

  it("fails a planning run that writes a file (planning is read-only)", async () => {
    const write = JSON.stringify({ type: "tool_call", subtype: "started", call_id: "w", tool_call: { writeToolCall: { args: { path: "src/App.tsx" } } } });
    const { spawn } = cursorReplay([write, JSON.stringify({ type: "result", subtype: "success", result: "PLAN: src/App.tsx | * | x" })]);
    await expect(new CursorAgent({ spawn, bin: "cursor-agent" }).planOpen(openTask(), "plan", { cwd: LEDGERLY })).rejects.toThrow(
      /while planning; planning is read-only/,
    );
  });

  it("refuses a guest's prompt before the CLI starts", async () => {
    const { spawn, calls } = cursorReplay([]);
    await expect(new CursorAgent({ spawn, bin: "cursor-agent" }).planOpen(openTask({ sandbox: "guest" }), "plan", { cwd: LEDGERLY })).rejects.toThrow(
      /guest's sandbox doesn't allow yet/,
    );
    expect(calls).toHaveLength(0);
  });
});

describe("the refusals that remain (OP-5)", () => {
  it("name the agent that can't plan, and the guest's reason, in plain words", () => {
    expect(openRunUnsupported("acme")).toBe(
      "The acme agent can't find what to change on its own, so it needs something selected. Select what to change first.",
    );
    expect(OPEN_RUN_GUEST_REFUSAL).toMatch(/^A guest's prompt needs something selected: .*guest's sandbox/);
    for (const text of [openRunUnsupported("acme"), OPEN_RUN_GUEST_REFUSAL]) expect(text).not.toMatch(/\b(?:git|commit|branch|merge|diff|repo)\b/i);
  });
});
