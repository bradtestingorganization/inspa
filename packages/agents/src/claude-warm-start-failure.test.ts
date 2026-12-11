/** A warm agent that cannot start is no longer silent (#1701): the edit that runs cold because of it says why, once. */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClaudeAgent, type QueryFn, type SdkMessage } from "./claude.js";
import { WarmPool, type StartupFn } from "./claude-warm.js";
import type { AgentEvent, EditTask } from "./adapter.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "inspa-warm-start-"));
  await writeFile(join(dir, "App.tsx"), "export const App = () => <h1>Hello</h1>;\n");
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const task = (): EditTask => ({
  prompt: "slightly larger",
  context: { target: { file: "App.tsx", line: 1, column: 26, component: "App" }, surroundingSource: "<h1>Hello</h1>", surroundingStartLine: 1 },
});
const settle = () => new Promise((r) => setTimeout(r, 5));

function cold() {
  let calls = 0;
  const query: QueryFn = () =>
    (async function* (): AsyncGenerator<SdkMessage> {
      calls++;
      await writeFile(join(dir, "App.tsx"), `export const App = () => <h1 data-n="${calls}">Hello</h1>;\n`);
      yield { type: "result", subtype: "success", result: "Headline: Done\nDone." };
    })();
  return { query, calls: () => calls };
}

async function run(agent: ClaudeAgent): Promise<string[]> {
  const said: string[] = [];
  const result = await agent.run(task(), { cwd: dir, onEvent: (e: AgentEvent) => void (e.type === "status" && said.push(e.message)) });
  expect(result.warm).toBeUndefined();
  return said.filter((m) => m.includes("warm agent"));
}

describe("a warm agent that cannot start (#1701)", () => {
  it("the edit runs cold and says why, in one line, once; the next edit says nothing unless the start failed again", async () => {
    const pool = new WarmPool();
    const c = cold();
    const startup: StartupFn = async () => {
      throw new Error("Claude Code is not signed in.\n  Run `claude` and sign in, then try again.");
    };
    const agent = () => new ClaudeAgent({ query: c.query, startup, warm: true, pool });
    agent().prepare({ cwd: dir });
    await settle();
    expect(await run(agent())).toEqual([
      "Claude: the warm agent could not start (Claude Code is not signed in. Run `claude` and sign in, then try again.); this edit runs on a fresh agent",
    ]);
    expect(await run(agent())).toEqual([]); // told once: nothing was prepared in between
    agent().prepare({ cwd: dir });
    await settle();
    expect(await run(agent())).toHaveLength(1); // it failed again, so this edit says so too
    expect(c.calls()).toBe(3);
    pool.closeAll();
  });

  it("an edit with no warm agent yet, and one with the warm agent off, say nothing about it", async () => {
    const pool = new WarmPool();
    const c = cold();
    const startup: StartupFn = async () => {
      throw new Error("never asked");
    };
    expect(await run(new ClaudeAgent({ query: c.query, startup, warm: true, pool }))).toEqual([]);
    expect(await run(new ClaudeAgent({ query: c.query, startup, pool }))).toEqual([]);
    pool.closeAll();
  });

  it("a long reason is cut to one short line", async () => {
    const pool = new WarmPool();
    const c = cold();
    const startup: StartupFn = async () => {
      throw new Error(`boom ${"x".repeat(400)}`);
    };
    const agent = () => new ClaudeAgent({ query: c.query, startup, warm: true, pool });
    agent().prepare({ cwd: dir });
    await settle();
    const [line] = await run(agent());
    expect(line!.length).toBeLessThan(260);
    expect(line).toContain("...); this edit runs on a fresh agent");
    pool.closeAll();
  });
});
