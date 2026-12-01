/**
 * Replay tests (#1084): feed one stream per provider (see fixtures/README.md for provenance)
 * through each adapter's injected transport and check the EditResult and emitted events, so a
 * change in the Codex SDK or Cursor CLI output format is caught by one fixture diff.
 */
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CursorAgent,
  OpenAIAgent,
  type AgentEvent,
  type CodexEvent,
  type CodexLike,
  type CursorChild,
  type CursorSpawner,
  type EditTask,
} from "../index.js";

const PROJECT = fileURLToPath(new URL("../../test/fixtures/basic", import.meta.url));

/** The fixture's lines with `__CWD__` replaced by `cwd`. */
function fixtureLines(name: string, cwd: string): string[] {
  const text = readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), "utf8");
  return text
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => l.replaceAll("__CWD__", cwd.replaceAll("\\", "/")));
}

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "inspa-replay-"));
  await cp(PROJECT, dir, { recursive: true });
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const task: EditTask = { prompt: "make it pop", context: { target: { file: "src/App.tsx", line: 6, component: "App" } } };
const HEADLINE = "Bolder invoice heading with more summary padding";

describe("replay: OpenAI Codex SDK stream (fixtures/codex-sdk-0.167.0-edit.jsonl)", () => {
  it("parses the recorded-format events into the EditResult and progress events", async () => {
    const events = fixtureLines("codex-sdk-0.167.0-edit.jsonl", dir).map((l) => JSON.parse(l) as CodexEvent);
    const codex: CodexLike = {
      startThread: () => ({
        runStreamed: async () => ({
          events: (async function* () {
            yield* events;
          })(),
        }),
      }),
    };
    const seen: AgentEvent[] = [];
    const result = await new OpenAIAgent({ codex }).run(task, { cwd: dir, onEvent: (e) => seen.push(e) });

    expect(result.changedFiles).toEqual(["src/App.tsx"]);
    expect(result.headline).toBe(HEADLINE);
    expect(result.summary).toMatch(/^In src\/App\.tsx I made the `<h1>` bold/);
    // `cached_input_tokens` is already part of `input_tokens`.
    expect(result.usage).toEqual({ provider: "openai", inputTokens: 18234, outputTokens: 412 });

    expect(seen.map((e) => e.type)).toEqual(["status", "tool", "file-changed", "text"]);
    expect(seen[1]).toMatchObject({ tool: "command", message: "Run bash -lc 'sed -n 1,40p src/App.tsx'" });
    expect(seen[2]).toEqual({ type: "file-changed", message: "Editing src/App.tsx", file: "src/App.tsx" });
  });
});

/** A spawner whose child prints `lines` on stdout and exits 0. */
function replaySpawn(lines: string[]): CursorSpawner {
  return () => {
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
}

describe("replay: Cursor CLI stream-json (fixtures/cursor-cli-stream-json-edit.jsonl)", () => {
  it("parses the recorded-format lines into the EditResult and progress events", async () => {
    const spawn = replaySpawn(fixtureLines("cursor-cli-stream-json-edit.jsonl", dir));
    const seen: AgentEvent[] = [];
    const result = await new CursorAgent({ spawn, bin: "cursor-agent" }).run(task, { cwd: dir, onEvent: (e) => seen.push(e) });

    expect(result.changedFiles).toEqual(["src/App.tsx"]);
    expect(result.headline).toBe(HEADLINE);
    expect(result.summary).toMatch(/^In src\/App\.tsx I made the `<h1>` bold/);
    // inputTokens + cacheReadTokens + cacheWriteTokens.
    expect(result.usage).toEqual({ provider: "cursor", inputTokens: 9120 + 4096, outputTokens: 356 });

    expect(seen.map((e) => e.type)).toEqual(["status", "text", "tool", "tool", "file-changed", "text"]);
    expect(seen[2]).toMatchObject({ tool: "read", message: `read ${dir}/src/App.tsx` });
    expect(seen[3]).toMatchObject({ tool: "write" });
    expect(seen[4]).toEqual({ type: "file-changed", message: "Editing src/App.tsx", file: "src/App.tsx" });
  });
});
