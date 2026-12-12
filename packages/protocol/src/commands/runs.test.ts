import { describe, expect, it } from "vitest";
import { EditStreamLineSchema, findCommand, NeedsApprovalSchema, RunLeashSchema } from "../index.js";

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

  it("describe the question and card answers (#443, RN-6, RN-7, RN-10)", () => {
    expect(cmd("POST", "/api/runs/answer").name).toBe("runs.answer");
    expect(cmd("POST", "/api/runs/resolve").name).toBe("runs.resolve");
    const answer = cmd("POST", "/api/runs/answer").request;
    expect(answer.safeParse({ runId: id, questionId: "q1", answer: "Every tab" }).success).toBe(true);
    expect(answer.safeParse({ runId: id, questionId: "q1", answer: "  " }).success).toBe(false);
    expect(answer.safeParse({ runId: id, questionId: "q1" }).success).toBe(false);
    const resolve = cmd("POST", "/api/runs/resolve").request;
    for (const choice of ["keep-ours", "keep-theirs", "combine", "send-back"])
      expect(resolve.safeParse({ kind: "merge", runId: id, choice }).success).toBe(true);
    for (const choice of ["fix", "undo-step", "retry-from-last-good"]) expect(resolve.safeParse({ kind: "failure", runId: id, choice }).success).toBe(true);
    expect(resolve.safeParse({ kind: "merge", runId: id, choice: "fix" }).success).toBe(false);
    expect(resolve.safeParse({ kind: "failure", runId: id, choice: "keep-ours" }).success).toBe(false);
    expect(cmd("POST", "/api/runs/resolve").response.safeParse({ ok: true, runId: id }).success).toBe(true);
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

describe("a run's leash (#1009, E10 › CM-3e)", () => {
  it("is a mode or the controls' shape, on edit.run and variants.create", () => {
    for (const ok of ["ask", "visual", "auto", {}, { visualOnly: false }, { approval: { maxFiles: 0 } }, { visualOnly: true, approval: { maxFiles: 1000 } }])
      expect(RunLeashSchema.safeParse(ok).success, JSON.stringify(ok)).toBe(true);
    for (const bad of [
      "yolo",
      1,
      { visualOnly: "no" },
      { approval: { maxFiles: -1 } },
      { approval: { maxFiles: 1001 } },
      { scope: "screen" },
      { approval: { newDependencies: false } },
    ])
      expect(RunLeashSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    const edit = findCommand("POST", "/api/edit")!.request;
    const options = findCommand("POST", "/api/variants")!.request;
    const selection = { src: "src/App.tsx:7:7" };
    expect(edit.safeParse({ selection, prompt: "go", mode: "auto" }).success).toBe(true);
    expect(edit.safeParse({ selection, prompt: "go", mode: "yolo" }).success).toBe(false);
    expect(options.safeParse({ selection, prompt: "go", mode: { visualOnly: false } }).success).toBe(true);
    expect(options.safeParse({ selection, prompt: "go", mode: "yolo" }).success).toBe(false);
  });
});
