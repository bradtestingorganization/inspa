/**
 * The harness pack's hooks (#1380) also run for edits started from Inspa: `inspa init --agent
 * claude` writes them to the project's `.claude/settings.json`, and the Claude adapter loads the
 * project's settings for every run. This pins that link. If a change stops loading project
 * settings (for speed, say), the Design Check hook stops running for Inspa's own edits and
 * https://inspa.app/docs/agents.html ("Edits started from Inspa") needs to say so.
 */
import { describe, expect, it } from "vitest";
import { ClaudeAgent, type QueryFn } from "./claude.js";
import type { EditTask } from "./adapter.js";

const task: EditTask = { prompt: "make it pop", context: { target: { file: "src/App.tsx", line: 7 } } };

describe("Inspa's own Claude edits load the project's hooks", () => {
  it("an edit run passes settingSources with the project", async () => {
    const seen: Record<string, unknown>[] = [];
    const query: QueryFn = ({ options }) => {
      seen.push(options);
      return (async function* () {
        yield { type: "result", subtype: "success", result: "Headline: Done\nDone." };
      })();
    };
    await new ClaudeAgent({ query }).run(task, { cwd: process.cwd() });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.settingSources).toContain("project");
  });
});
