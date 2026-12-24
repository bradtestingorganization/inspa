/** Codex also writes files through its shell and doesn't say so: `commandWrites` finds them. */
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentEvent, EditTask } from "./adapter.js";
import { commandWrites, OpenAIAgent } from "./openai.js";

let root: string;
const old = new Date(Date.now() - 60_000);
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "inspa-codex-cmd-"));
  mkdirSync(join(root, "src"));
  for (const f of ["src/A.tsx", "src/B.tsx"]) {
    writeFileSync(join(root, f), "a");
    utimesSync(join(root, f), old, old);
  }
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("commandWrites", () => {
  it("names the files a command wrote, and only those", () => {
    const at = Date.now();
    writeFileSync(join(root, "src/A.tsx"), "b");
    expect(commandWrites(`/bin/bash -lc "sed -i 's/a/b/' src/A.tsx && cat src/B.tsx"`, root, at)).toEqual(["src/A.tsx"]);
    expect(commandWrites(`python3 - <<'PY'\nopen('src/A.tsx','w').write('b')\nPY`, root, at)).toEqual(["src/A.tsx"]);
  });

  it("names a file a patch inside a longer command deleted", () => {
    rmSync(join(root, "src/A.tsx"));
    const command = "touch src/A.css && apply_patch <<'PATCH'\n*** Begin Patch\n*** Delete File: src/A.tsx\n*** End Patch\nPATCH";
    expect(commandWrites(command, root, Date.now())).toEqual(["src/A.tsx"]);
  });

  it("leaves a file someone saved while a reading command ran", () => {
    const at = Date.now();
    writeFileSync(join(root, "src/A.tsx"), "mine");
    expect(commandWrites("sed -n '1,20p' src/A.tsx 2>/dev/null", root, at)).toEqual([]);
    expect(commandWrites("rg -n title src/A.tsx 2>&1", root, at)).toEqual([]);
  });

  it("never names a file outside the project", () => {
    const outside = join(tmpdir(), `inspa-outside-${process.pid}.txt`);
    writeFileSync(outside, "x");
    expect(commandWrites(`echo x > ${outside}`, root, Date.now())).toEqual([]);
    rmSync(outside);
  });
});

it("a run reports a file Codex wrote through the shell", async () => {
  const command = "/bin/bash -lc 'printf b > src/A.tsx'";
  const item = { id: "c1", type: "command_execution", command };
  async function* events() {
    yield { type: "item.started", item: { ...item, status: "in_progress" } };
    writeFileSync(join(root, "src/A.tsx"), "b");
    yield { type: "item.completed", item: { ...item, status: "completed", exit_code: 0 } };
    yield { type: "item.completed", item: { id: "m", type: "agent_message", text: "Headline: Done\nDone." } };
    yield { type: "turn.completed", usage: null };
  }
  const thread = { runStreamed: async () => ({ events: events() }) };
  const agent = new OpenAIAgent({ codex: { startThread: () => thread } } as never);
  const seen: AgentEvent[] = [];
  const context = { target: { file: "src/A.tsx", line: 1, column: 1 }, element: { tag: "div" }, component: "A", snippet: "a" };
  const result = await agent.run({ prompt: "b", context } as unknown as EditTask, { cwd: root, onEvent: (e) => seen.push(e) });
  expect(seen).toContainEqual({ type: "file-changed", message: "Editing src/A.tsx", file: "src/A.tsx" });
  expect(result.changedFiles).toEqual(["src/A.tsx"]);
});
