import { describe, expect, it } from "vitest";
import { directEditCommands, GUEST_COMMAND_NAMES, GuestCommandEnvelopeSchema, GuestRefusalCodeSchema, GuestSettingsSchema } from "../index.js";

/** Core `GUEST_DIRECT_EDITS` (packages/core/src/guests.ts): keep the two lists the same. */
const CORE_GUEST_DIRECT_EDITS = ["edit.insert", "edit.move", "edit.structure", "edit.text", "edit.textEdit", "edit.wrap", "edit.unwrap", "edit.link"];

describe("guest commands (#198, Guest runs on host files)", () => {
  const from = { person: "Maya Guest", role: "editor" as const };
  const enqueue = { name: "runs.enqueue", agent: "claude", input: { prompt: "tighter", selection: { src: "src/App.tsx:7:7" } } };

  it("describe an envelope: who sent it and which command", () => {
    expect(GuestCommandEnvelopeSchema.safeParse({ from, command: enqueue }).success).toBe(true);
    expect(GuestCommandEnvelopeSchema.safeParse({ from: { ...from, role: "reviewer" }, command: enqueue }).success).toBe(true);
    expect(GuestCommandEnvelopeSchema.safeParse({ from, command: { name: "edit.text", input: { src: "src/App.tsx:7", text: "Hi" } } }).success).toBe(true);
    // approve / reject parse, so the daemon answers "host only" rather than "bad request"
    expect(GuestCommandEnvelopeSchema.safeParse({ from, command: { name: "runs.approve", input: { id: "run-1" } } }).success).toBe(true);
  });

  it("refuse an unknown command, an unknown role and a name that is not one line", () => {
    for (const name of ["session.revert", "session.undo", "runs.stop", "runs.cancel", "handoff.open", "edit.Undo", "edit.anything", "runs.enqueue "]) {
      expect(GuestCommandEnvelopeSchema.safeParse({ from, command: { name, input: {} } }).success, name).toBe(false);
    }
    expect(GuestCommandEnvelopeSchema.safeParse({ from: { ...from, role: "owner" }, command: enqueue }).success).toBe(false);
    expect(GuestCommandEnvelopeSchema.safeParse({ from: { ...from, person: "" }, command: enqueue }).success).toBe(false);
    expect(GuestCommandEnvelopeSchema.safeParse({ from: { ...from, person: "   " }, command: enqueue }).success).toBe(false);
    expect(GuestCommandEnvelopeSchema.safeParse({ from: { ...from, person: "Maya\nGuest" }, command: enqueue }).success).toBe(false);
    expect(GuestCommandEnvelopeSchema.safeParse({ from: { ...from, person: "x".repeat(121) }, command: enqueue }).success).toBe(false);
    expect(GuestCommandEnvelopeSchema.safeParse({ from, command: { ...enqueue, agent: "Claude Code" } }).success).toBe(false);
    expect(GuestCommandEnvelopeSchema.safeParse({ from, command: { name: "runs.enqueue", input: "make it pop" } }).success).toBe(false);
  });

  it("describe the host's guest settings and the refusal codes", () => {
    expect(GuestSettingsSchema.safeParse({ allowRuns: true, approveEachRun: true }).success).toBe(true);
    expect(GuestSettingsSchema.safeParse({ allowRuns: true }).success).toBe(false);
    expect(GuestRefusalCodeSchema.options).toEqual(["reviewer", "runs-off", "host-only", "locked", "unknown-command", "bad-location"]);
  });

  it("allow exactly runs.enqueue / approve / reject and the direct edits; core's guest list is those edits without edit.undo", () => {
    const edits = directEditCommands.map((c) => c.name);
    expect(GUEST_COMMAND_NAMES).toEqual(["runs.enqueue", "runs.approve", "runs.reject", ...edits]);
    expect(edits.filter((n) => n !== "edit.undo")).toEqual(CORE_GUEST_DIRECT_EDITS);
    for (const name of GUEST_COMMAND_NAMES) expect(GuestCommandEnvelopeSchema.safeParse({ from, command: { name, input: {} } }).success, name).toBe(true);
  });
});
