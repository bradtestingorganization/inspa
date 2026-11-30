import { describe, expect, it } from "vitest";
import {
  directEditCommands,
  findCommand,
  GUEST_COMMAND_NAMES,
  GuestRefusalSchema,
  GuestCommandEnvelopeSchema,
  GuestRefusalCodeSchema,
  GuestRoleSchema,
  GuestRunSchema,
  GuestSettingsSchema,
} from "../index.js";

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
    // Admission's codes (core `GuestRefusal`) and core `GuestHostRefusal`'s two, bad-envelope and host-left.
    expect(GuestRefusalCodeSchema.options).toEqual([
      "reviewer",
      "contributor",
      "runs-off",
      "host-only",
      "locked",
      "unknown-command",
      "bad-location",
      "bad-envelope",
      "host-left",
    ]);
    for (const code of ["bad-envelope", "host-left", "contributor"]) {
      expect(GuestRefusalSchema.safeParse({ ok: false, code, reason: "x" }).success, code).toBe(true);
    }
  });

  it("know the three guest roles: editor, contributor and reviewer", () => {
    expect(GuestRoleSchema.options).toEqual(["editor", "contributor", "reviewer"]);
    expect(GuestCommandEnvelopeSchema.safeParse({ from: { ...from, role: "contributor" }, command: enqueue }).success).toBe(true);
    expect(GuestCommandEnvelopeSchema.safeParse({ from: { ...from, role: "viewer" }, command: enqueue }).success).toBe(false);
  });

  it("allow exactly runs.enqueue / approve / reject and the direct edits; core's guest list is those edits without edit.undo", () => {
    const edits = directEditCommands.map((c) => c.name);
    expect(GUEST_COMMAND_NAMES).toEqual(["runs.enqueue", "runs.approve", "runs.reject", ...edits]);
    expect(edits.filter((n) => n !== "edit.undo")).toEqual(CORE_GUEST_DIRECT_EDITS);
    for (const name of GUEST_COMMAND_NAMES) expect(GuestCommandEnvelopeSchema.safeParse({ from, command: { name, input: {} } }).success, name).toBe(true);
  });

  it("describe the daemon's guest routes: the command, the guest runs and the host leaving", () => {
    const command = findCommand("POST", "/api/guest/command");
    expect(command?.name).toBe("runs.guestCommand");
    expect(command?.request.safeParse({ from, command: enqueue }).success).toBe(true);
    const held = {
      id: "g-1",
      state: "waiting",
      person: "Maya Guest",
      role: "contributor",
      agent: "codex",
      prompt: "tighter",
      targets: ["src/StatusPill.tsx:7:7"],
      files: ["src/StatusPill.tsx"],
      needsApproval: "host",
      at: "2026-11-29T20:00:00Z",
    };
    expect(command?.response.safeParse({ ok: true, id: "g-1", state: "waiting", needsApproval: "host", run: held }).success).toBe(true);
    expect(GuestRefusalSchema.safeParse({ ok: false, code: "locked", reason: "locked by the host", lock: "src/App.tsx:7" }).success).toBe(true);
    expect(GuestRefusalSchema.safeParse({ ok: false, code: "nope", reason: "x" }).success).toBe(false);
    const runs = findCommand("GET", "/api/guest/runs")?.response;
    expect(runs?.safeParse({ runs: [held] }).success).toBe(true);
    // A running one: no approval, no chosen agent (the host's).
    const { agent: _agent, needsApproval: _held, ...running } = held;
    expect(runs?.safeParse({ runs: [{ ...running, state: "running", role: "editor" }] }).success).toBe(true);
    // The record says who, what and where: a run without its targets or role is not one.
    const { targets: _targets, ...noTargets } = held;
    expect(GuestRunSchema.safeParse(noTargets).success).toBe(false);
    expect(GuestRunSchema.safeParse({ ...held, role: "viewer" }).success).toBe(false);
    expect(GuestRunSchema.safeParse({ ...held, needsApproval: { reasons: [] } }).success).toBe(false);
    expect(findCommand("POST", "/api/guest/host-left")?.response.safeParse({ ok: true, stopped: ["g-1"] }).success).toBe(true);
  });
});
