import { describe, expect, it } from "vitest";
import { z } from "zod";
import { RunSandboxFieldShape, RunSandboxSchema } from "./index.js";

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
