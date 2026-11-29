import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  approveRunCommand,
  FollowUpRunRequestSchema,
  NeedsApprovalSchema,
  RunIdSchema,
  RunRecordSchema,
  RunSandboxFieldShape,
  RunSandboxSchema,
} from "./index.js";

describe("run sandbox (#240)", () => {
  it("knows the guest sandbox only", () => {
    expect(RunSandboxSchema.safeParse("guest").success).toBe(true);
    expect(RunSandboxSchema.safeParse("host").success).toBe(false);
    expect(RunSandboxSchema.safeParse(undefined).success).toBe(false);
  });

  it("is optional on a run record", () => {
    const Run = z.object({ id: z.string(), ...RunSandboxFieldShape });
    expect(Run.parse({ id: "r1" })).toEqual({ id: "r1" });
    expect(Run.parse({ id: "r1", sandbox: "guest" })).toEqual({ id: "r1", sandbox: "guest" });
    expect(Run.safeParse({ id: "r1", sandbox: "none" }).success).toBe(false);
  });
});

describe("run record (#13)", () => {
  it("has one run id schema, shared by the record, follow-ups and held runs", () => {
    expect(RunRecordSchema.shape.id).toBe(RunIdSchema);
    expect(RunRecordSchema.shape.parentRunId.unwrap()).toBe(RunIdSchema);
    expect(FollowUpRunRequestSchema.shape.runId).toBe(RunIdSchema);
    expect(NeedsApprovalSchema.shape.id).toBe(RunIdSchema);
    expect(approveRunCommand.request.shape.id).toBe(RunIdSchema);
    expect(RunIdSchema.safeParse("7a2d3b0f-1c8e-4d66-8b2f-3a4c5d6e7f80").success).toBe(true);
    expect(RunIdSchema.safeParse("../x").success).toBe(false);
  });
});
