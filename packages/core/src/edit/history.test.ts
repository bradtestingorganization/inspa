/** Chain editing (#207): the agent prompt's history block. History steps and the ~4 KB cap moved to @inspa/agents (#200). */
import { describe, expect, it } from "vitest";
import { buildClaudePrompt, describeHistory, FakeAgent, type EditTask } from "../index.js";

const task: EditTask = {
  prompt: "a bit less",
  context: {
    target: { file: "src/Footer.tsx", line: 4, component: "Footer" },
    surroundingSource: "<footer>",
    surroundingStartLine: 4,
  },
  history: [
    {
      prompt: "bigger",
      src: "src/Header.tsx:3:5",
      component: "Header",
      files: ["src/Header.tsx"],
      summary: "Raised the title to --font-size-xl.",
      diff: '--- src/Header.tsx\n@@ -3 +3 @@\n-<h1 className="t">\n+<h1 className="t" style={{ fontSize: "var(--font-size-xl)" }}>',
    },
    { prompt: "make the header bolder", src: "src/Header.tsx:3:5", files: ["src/Header.tsx"] },
  ],
};

describe("history in the agent prompt", () => {
  it("the Claude prompt has the 'Earlier in this design session' block", () => {
    expect(buildClaudePrompt(task)).toMatchSnapshot();
  });

  it("has no history block without history", () => {
    const { history: _h, ...first } = task;
    expect(buildClaudePrompt(first)).not.toContain("Earlier in this design session");
    expect(describeHistory([])).toEqual([]);
  });

  it("the FakeAgent ignores history but echoes the count", async () => {
    const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = await mkdtemp(join(tmpdir(), "inspa-history-"));
    try {
      await writeFile(join(dir, "Footer.tsx"), "export const F = () => (\n  <footer>hi</footer>\n);\n");
      const t: EditTask = { ...task, context: { target: { file: "Footer.tsx", line: 2, column: 3 } } };
      const res = await new FakeAgent().run(t, { cwd: dir });
      expect(res.summary).toMatch(/ \(with 2 earlier steps\)$/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
