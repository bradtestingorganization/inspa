// The edit prompt's tests moved with prompt.ts to @inspa/agents (#200); this one stays with claude.ts until the adapters move.
import { describe, expect, it } from "vitest";
import { buildClaudePrompt } from "./claude.js";
import { buildEditPrompt } from "./prompt.js";

describe("edit prompt (#1081)", () => {
  it("claude.ts keeps buildClaudePrompt as an alias of buildEditPrompt", () => {
    expect(buildClaudePrompt).toBe(buildEditPrompt);
  });
});
