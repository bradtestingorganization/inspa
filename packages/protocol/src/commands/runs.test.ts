import { describe, expect, it } from "vitest";
import { EditStreamLineSchema, findCommand, NeedsApprovalSchema } from "../index.js";

describe("runs commands (#142, Ask first)", () => {
  const cmd = (method: "GET" | "POST", path: string) => {
    const c = findCommand(method, path);
    if (!c) throw new Error(`no command for ${method} ${path}`);
    return c;
  };
  const id = "6f1c2a9e-0b7d-4c55-9a1e-2f3b4c5d6e7f";

  it("describe the held list, approve and reject", () => {
    expect(cmd("GET", "/api/runs/held").name).toBe("runs.held");
    expect(cmd("POST", "/api/runs/approve").name).toBe("runs.approve");
    expect(cmd("POST", "/api/runs/reject").name).toBe("runs.reject");
    expect(cmd("POST", "/api/runs/approve").request.safeParse({ id }).success).toBe(true);
    expect(cmd("POST", "/api/runs/approve").request.safeParse({ id: "../x" }).success).toBe(false);
    expect(cmd("POST", "/api/runs/approve").response.safeParse({ ok: true, id, files: ["src/a.tsx"], step: 3 }).success).toBe(true);
    expect(cmd("POST", "/api/runs/reject").response.safeParse({ ok: true, id }).success).toBe(true);
    const held = { id, at: "2026-11-28T17:00:00.000Z", prompt: "six files", reasons: ["files"], files: ["a", "b"] };
    expect(cmd("GET", "/api/runs/held").response.safeParse({ runs: [held] }).success).toBe(true);
  });

  it("the done event carries needsApproval with its reasons", () => {
    const needsApproval = { id, ref: `refs/inspa/runs/${id}`, reasons: ["files", "locked"], maxFiles: 5, locked: ["src/App.tsx:7"] };
    expect(NeedsApprovalSchema.safeParse(needsApproval).success).toBe(true);
    expect(NeedsApprovalSchema.safeParse({ ...needsApproval, reasons: [] }).success).toBe(false);
    expect(NeedsApprovalSchema.safeParse({ ...needsApproval, reasons: ["size"] }).success).toBe(false);
    // Visual only (#239): a change to behaviour holds a run too.
    expect(NeedsApprovalSchema.safeParse({ ...needsApproval, reasons: ["behaviour"] }).success).toBe(true);
    const done = { type: "done", jobId: id, files: ["a"], summary: "held", durationMs: 3, history: 0, needsApproval };
    expect(EditStreamLineSchema.safeParse(done).success).toBe(true);
  });
});
