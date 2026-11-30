// History › one change opened › Code (C11, #880): the host reads what one step changed over
// `GET /api/session/diff?step=n` and hands the editor each changed file's hunks under a `# file` line.
import { createSessionStore } from "@inspa/editor";
import { describe, expect, it, vi } from "vitest";
import type { InspaApi } from "../api.js";
import { sessionViewCommands } from "./sessionHost.js";

describe("stepDiff (C11 › One change opened › Code)", () => {
  it("asks for that one step and joins each changed file's hunks under its name", async () => {
    const sessionDiff = vi.fn(async () => [
      { file: "src/components/StateMessage.tsx", status: "modified" as const, diff: "@@ -1 +1 @@\n-a\n+b", added: 1, removed: 1 },
      { file: "src/empty.css", status: "modified" as const, diff: "", added: 0, removed: 0 },
    ]);
    const cmds = sessionViewCommands({ sessionDiff } as unknown as InspaApi, createSessionStore());
    await expect(cmds.stepDiff!(3)).resolves.toBe("# src/components/StateMessage.tsx\n@@ -1 +1 @@\n-a\n+b");
    expect(sessionDiff).toHaveBeenCalledWith({ step: 3 });
  });

  it("is absent when the daemon has no diff route", () => {
    expect(sessionViewCommands({} as InspaApi, createSessionStore()).stepDiff).toBeUndefined();
  });
});
