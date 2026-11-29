import { describe, expect, it } from "vitest";
import {
  COMMANDS,
  DaemonEventSchema,
  EVENT_SOCKET_PATH,
  EventSocketFrameSchema,
  EventSocketQuerySchema,
  findCommand,
  RunEventSchema,
  type DaemonEvent,
} from "./index.js";

const member = { id: "m1", name: "Maya", color: "#7a3cff", cursor: null, view: null };
const step = { n: 2, kind: "prompt", prompt: "Overdue rows louder", at: "2026-11-29T00:00:00.000Z" } as const;

describe("daemon events (#12)", () => {
  const good: DaemonEvent[] = [
    { type: "step.added", sessionId: "s1", step },
    { type: "step.moved", sessionId: "s1", cur: 1, files: ["src/InvoiceTable.tsx"] },
    { type: "step.moved", sessionId: "s1", cur: 0, files: [] },
    { type: "file.changed", files: ["src/App.tsx"], by: "outside" },
    { type: "hmr.applied", files: ["src/App.tsx"], route: "/invoices", ms: 120 },
    { type: "hmr.applied" },
    { type: "presence.join", member },
    { type: "presence.update", member: { ...member, focus: { src: "src/App.tsx:4", label: "<Card>" } } },
    { type: "presence.leave", id: "m1", reason: "timeout" },
    {
      type: "options.measured",
      reason: "made",
      options: [
        { id: "louder-a", letter: "a", metrics: { onSystem: 1, contrastIssues: 0, a11yFindings: 0, bundleDeltaBytes: 77 } },
        { id: "louder-b", letter: "b" },
      ],
    },
    // #314's RunEventSchema.
    { type: "run.created", runId: "r1", at: "2026-11-29T00:00:00.000Z", prompt: "louder", author: { person: "Maya", agent: "fake" }, state: "running" },
    { type: "run.state", runId: "r1", at: "2026-11-29T00:00:01.000Z", state: "landed" },
  ];

  it.each(good.map((e) => [e.type, e] as const))("accepts %s", (_type, event) => {
    expect(DaemonEventSchema.parse(event)).toEqual(event);
  });

  it("takes run events as #314's RunEventSchema reads them", () => {
    const e = { type: "run.progress", runId: "r1", at: "2026-11-29T00:00:00.000Z", step: { n: 1, of: 3 } };
    expect(DaemonEventSchema.parse(e)).toEqual(RunEventSchema.parse(e));
  });

  it.each([
    ["an unknown type", { type: "nope" }],
    ["a run event without its run", { type: "run.state", state: "landed" }],
    ["a bare run type", { type: "run.", runId: "r1" }],
    ["a run event #314 does not describe", { type: "run.foo", runId: "r1", at: "2026-11-29T00:00:00.000Z" }],
    ["a run state that is not one", { type: "run.state", runId: "r1", at: "2026-11-29T00:00:00.000Z", state: "exploded" }],
    ["a file change with no files", { type: "file.changed", files: [], by: "inspa" }],
    ["a file change by no one", { type: "file.changed", files: ["a.ts"] }],
    ["an hmr route that is not a path", { type: "hmr.applied", route: "//evil.example" }],
    ["a step move to a negative step", { type: "step.moved", sessionId: "s1", cur: -1, files: [] }],
    ["a step without its time", { type: "step.added", sessionId: "s1", step: { n: 1, kind: "prompt" } }],
    ["a presence leave for another reason", { type: "presence.leave", id: "m1", reason: "kicked" }],
    ["options measured for no reason", { type: "options.measured", options: [] }],
    ["an on-system share above 1", { type: "options.measured", reason: "made", options: [{ id: "a", letter: "a", metrics: { onSystem: 2 } }] }],
  ])("refuses %s", (_what, event) => {
    expect(DaemonEventSchema.safeParse(event).success).toBe(false);
  });
});

describe("event socket frames (#12)", () => {
  it("reads hello and event frames", () => {
    const hello = { kind: "hello", v: 1, boot: "b-1_x", latest: 3, replay: "complete", replayed: 2 };
    expect(EventSocketFrameSchema.parse(hello)).toEqual(hello);
    const frame = { kind: "event", seq: 4, at: "2026-11-29T00:00:00.000Z", event: { type: "file.changed", files: ["a.ts"], by: "inspa" } };
    expect(EventSocketFrameSchema.parse(frame)).toEqual(frame);
  });

  it("refuses a frame of another version, seq 0 or an unknown replay", () => {
    expect(EventSocketFrameSchema.safeParse({ kind: "hello", v: 2, boot: "b", latest: 0, replay: "none", replayed: 0 }).success).toBe(false);
    expect(EventSocketFrameSchema.safeParse({ kind: "hello", v: 1, boot: "b", latest: 0, replay: "maybe", replayed: 0 }).success).toBe(false);
    expect(EventSocketFrameSchema.safeParse({ kind: "event", seq: 0, at: "x", event: { type: "hmr.applied" } }).success).toBe(false);
  });

  it("takes boot and after together, as query strings", () => {
    expect(EventSocketQuerySchema.safeParse({}).success).toBe(true);
    expect(EventSocketQuerySchema.safeParse({ boot: "b1", after: "0" }).success).toBe(true);
    expect(EventSocketQuerySchema.safeParse({ boot: "b1", after: "42" }).success).toBe(true);
    expect(EventSocketQuerySchema.safeParse({ boot: "b1" }).success).toBe(false);
    expect(EventSocketQuerySchema.safeParse({ after: "4" }).success).toBe(false);
    expect(EventSocketQuerySchema.safeParse({ boot: "b1", after: "-1" }).success).toBe(false);
    expect(EventSocketQuerySchema.safeParse({ boot: "b1", after: "01" }).success).toBe(false);
    expect(EventSocketQuerySchema.safeParse({ boot: "b/1", after: "1" }).success).toBe(false);
  });

  it("is the command at GET /api/events", () => {
    expect(findCommand("GET", EVENT_SOCKET_PATH)?.name).toBe("events.socket");
    expect(COMMANDS.filter((c) => c.group === "events").map((c) => c.name)).toEqual(["events.socket"]);
  });
});
