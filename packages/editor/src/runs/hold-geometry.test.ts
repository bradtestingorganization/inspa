import { describe, expect, it } from "vitest";
import { holdsNow } from "./hold-geometry.js";
import type { Run } from "./store.js";

const SRC = "src/T.tsx:4:11";
const run = (id: string, state: Run["state"], extra: Partial<Run> = {}): Run => ({ id, prompt: id, state, by: "you", at: 1, src: SRC, ...extra });

describe("RN-4 canvas hold", () => {
  it("holds while a run runs or lands, never while it is queued, ended or waiting on you", () => {
    expect(holdsNow(run("a", "running"))).toBe(true);
    expect(holdsNow(run("a", "landing"))).toBe(true);
    for (const s of ["queued", "waiting", "landed", "failed", "stopped", "conflict"] as const) expect(holdsNow(run("a", s))).toBe(false);
    expect(holdsNow(run("a", "running", { needs: { kind: "approval" } as Run["needs"] }))).toBe(false);
  });
});
