import { describe, expect, it } from "vitest";
import {
  DaemonEventSchema,
  FRAME_ERROR_MESSAGE_MAX,
  FrameErrorMessageSchema,
  FrameStatusSchema,
  OverlayToUiMessageSchema,
  ProjectBuildChangedEventSchema,
  ProjectBuildStatusSchema,
  type FrameStatus,
} from "./index.js";

const source = { file: "src/billing/InvoiceTable.tsx", line: 42, column: 7 };

describe("frame status (FR-8, #442)", () => {
  const good: FrameStatus[] = [
    { kind: "live" },
    { kind: "loading" },
    {
      kind: "crashed",
      message: "TypeError: items is undefined",
      source,
      stack: "TypeError: items is undefined\n    at InvoiceTable (http://localhost:5173/src/billing/InvoiceTable.tsx:40:11)",
    },
    { kind: "crashed", message: "Error: boom" },
    { kind: "sign-in", from: "/settings", to: "/login" },
    { kind: "sign-in", from: "/settings", to: "/auth/sign-in?next=%2Fsettings" },
    { kind: "sign-in", from: "/settings", to: "/oauth/authorize?client_id=ledgerly", provider: "https://accounts.example.com" },
    { kind: "sign-in", from: "/", to: "/login", provider: "http://localhost:4000" },
    { kind: "snapshot", reason: "app-stopped", takenAt: "2026-11-29T01:00:00.000Z" },
    { kind: "snapshot", reason: "relay-lost", takenAt: "2026-11-29T01:00:00Z" },
    { kind: "snapshot", reason: "app-stopped" },
  ];

  it.each(good.map((s, i) => [`${s.kind} #${i}`, s] as const))("parses %s", (_name, status) => {
    expect(FrameStatusSchema.parse(status)).toEqual(status);
  });

  it.each([
    ["crashed without a message", { kind: "crashed" }],
    ["crashed with an empty message", { kind: "crashed", message: "" }],
    ["crashed with a message past the cap", { kind: "crashed", message: "x".repeat(FRAME_ERROR_MESSAGE_MAX + 1) }],
    ["crashed at line 0", { kind: "crashed", message: "Error", source: { file: "src/A.tsx", line: 0 } }],
    ["crashed in no file", { kind: "crashed", message: "Error", source: { file: "", line: 1 } }],
    ["sign-in without where it went", { kind: "sign-in", from: "/settings" }],
    ["sign-in to another origin", { kind: "sign-in", from: "/settings", to: "//evil.example/login" }],
    ["sign-in to a full URL", { kind: "sign-in", from: "/settings", to: "https://evil.example/login" }],
    ["a provider with a path", { kind: "sign-in", from: "/settings", to: "/login", provider: "https://accounts.example.com/oauth" }],
    ["a provider with a trailing slash", { kind: "sign-in", from: "/settings", to: "/login", provider: "https://accounts.example.com/" }],
    ["a provider with credentials", { kind: "sign-in", from: "/settings", to: "/login", provider: `https://${["u", "p"].join(":")}@accounts.example.com` }],
    ["a provider on another scheme", { kind: "sign-in", from: "/settings", to: "/login", provider: "javascript:alert(1)" }],
    ["a provider that is a route", { kind: "sign-in", from: "/settings", to: "/login", provider: "/accounts" }],
    ["snapshot for another reason", { kind: "snapshot", reason: "tired", takenAt: "2026-11-29T01:00:00.000Z" }],
    ["snapshot taken at no time", { kind: "snapshot", reason: "app-stopped", takenAt: "yesterday" }],
    ["an unknown kind", { kind: "broken" }],
  ])("refuses %s", (_what, status) => {
    expect(FrameStatusSchema.safeParse(status).success).toBe(false);
  });
});

describe("project build status (FR-8, #442)", () => {
  it("is fine, or broken with the error and where", () => {
    expect(ProjectBuildStatusSchema.parse({ ok: true })).toEqual({ ok: true });
    const broken = { ok: false, message: 'Transform failed with 1 error: Expected ";"', source: { file: "src/App.tsx", line: 12, column: 4 } };
    expect(ProjectBuildStatusSchema.parse(broken)).toEqual(broken);
    expect(ProjectBuildStatusSchema.parse({ ok: false, message: "Failed to compile" })).toEqual({ ok: false, message: "Failed to compile" });
  });

  it("refuses a broken build with no message", () => {
    expect(ProjectBuildStatusSchema.safeParse({ ok: false }).success).toBe(false);
    expect(ProjectBuildStatusSchema.safeParse({ ok: false, message: "" }).success).toBe(false);
  });
});

describe("frame status events on the event socket (FR-8, #442)", () => {
  it.each([
    [
      "a crashed frame",
      { type: "frames.status.changed", frameId: "f-invoices", status: { kind: "crashed", message: "TypeError: items is undefined", source } },
    ],
    ["a sign-in", { type: "frames.status.changed", frameId: "f-settings", status: { kind: "sign-in", from: "/settings", to: "/login" } }],
    [
      "a snapshot",
      { type: "frames.status.changed", frameId: "f-customers", status: { kind: "snapshot", reason: "app-stopped", takenAt: "2026-11-29T01:00:00.000Z" } },
    ],
    ["a live frame again", { type: "frames.status.changed", frameId: "f-customers", status: { kind: "live" } }],
    ["a broken build", { type: "project.build.changed", ok: false, message: 'Expected ";"', source: { file: "src/App.tsx", line: 12 } }],
    ["a fixed build", { type: "project.build.changed", ok: true }],
  ])("accepts %s", (_what, event) => {
    expect(DaemonEventSchema.parse(event)).toEqual(event);
  });

  it.each([
    ["a status change for no frame", { type: "frames.status.changed", status: { kind: "live" } }],
    ["a status change with a bad status", { type: "frames.status.changed", frameId: "f1", status: { kind: "crashed" } }],
    ["a status change for an empty frame id", { type: "frames.status.changed", frameId: "", status: { kind: "live" } }],
    ["a broken build with no message", { type: "project.build.changed", ok: false }],
  ])("refuses %s", (_what, event) => {
    expect(DaemonEventSchema.safeParse(event).success).toBe(false);
  });

  it("is one project event, not a frame's", () => {
    // A broken build carries no frameId: the editor dims every frame and shows one banner (SF-6).
    const parsed = ProjectBuildChangedEventSchema.parse({ type: "project.build.changed", ok: false, message: "Failed to compile", frameId: "f1" });
    expect(parsed).not.toHaveProperty("frameId");
  });
});

describe("inspa:frame-error (FR-8, #442)", () => {
  const msg = {
    type: "inspa:frame-error",
    version: 1,
    message: "TypeError: items is undefined",
    stack: "TypeError: items is undefined\n    at onClick (http://localhost:5173/src/A.tsx:3:9)",
    source: { file: "src/A.tsx", line: 3, column: 9 },
    via: "error",
  };

  it("is an overlay → editor message", () => {
    expect(OverlayToUiMessageSchema.parse(msg)).toEqual(msg);
    expect(FrameErrorMessageSchema.parse({ ...msg, stack: "", source: undefined })).toEqual({ ...msg, stack: "", source: undefined });
  });

  it("refuses one without a message or stack", () => {
    expect(OverlayToUiMessageSchema.safeParse({ ...msg, message: "" }).success).toBe(false);
    const { stack: _stack, ...noStack } = msg;
    expect(OverlayToUiMessageSchema.safeParse(noStack).success).toBe(false);
  });
});
