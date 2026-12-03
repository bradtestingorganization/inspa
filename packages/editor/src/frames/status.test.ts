import { describe, expect, it } from "vitest";
import type { FrameStatusFact } from "./facts.js";
import { SKELETON_MS, showSkeleton } from "../lod.js";
import { buildBannerText, FIX_TRIED_LINE, FIXING_LINE, snapshotAge, sourceLabel, statusAnnouncement, statusCard, statusChip } from "./status.js";

const CRASH: FrameStatusFact = {
  kind: "crashed",
  message: "TypeError: items is undefined",
  stack: "at InvoiceTable (InvoiceTable.tsx:42:7)",
  source: { file: "src/components/InvoiceTable.tsx", line: 42 },
};
const NOW = Date.parse("2026-11-29T12:00:00Z");

describe("frame status card (FR-8)", () => {
  it("shows nothing over a live or loading frame", () => {
    expect(statusCard({ kind: "live" })).toBeNull();
    expect(statusCard({ kind: "loading" })).toBeNull();
  });
  it("crashed in Pro: the title, the message, then file:line, with Fix it and Open file", () => {
    const card = statusCard(CRASH, "repo");
    expect(card?.title).toBe("This screen crashed");
    expect(card?.detail).toEqual(["TypeError: items is undefined", "InvoiceTable.tsx:42"]);
    expect(card?.actions.map((a) => [a.slot, a.label])).toEqual([
      ["fixError", "Fix it"],
      ["askToFix", "Ask to fix"],
      ["openFile", "Open file"],
    ]);
  });
  it("crashed without a source has no file line and no Open file", () => {
    const card = statusCard({ kind: "crashed", message: "Error: boom" });
    expect(card?.detail).toEqual(["Error: boom"]);
    expect(card?.actions.map((a) => a.slot)).toEqual(["fixError", "askToFix"]);
  });
  it("crashed in Simple: plain sentences, no file path, no stack, Try to fix it", () => {
    const card = statusCard(CRASH, "draft");
    expect(card?.detail).toBeUndefined();
    const text = JSON.stringify(card);
    expect(text).not.toContain("InvoiceTable");
    expect(text).not.toContain("TypeError");
    expect(card?.actions).toEqual([
      { slot: "fixError", label: "Try to fix it", primary: true },
      { slot: "askToFix", label: "Ask to fix" },
    ]);
  });
  it("sign-in says what to do and offers Sign in in this frame", () => {
    const card = statusCard({ kind: "sign-in", from: "/settings", to: "/login" });
    expect(card?.title).toBe("This page needs a sign-in");
    expect(card?.body).toBe("Sign in once here; inspa keeps the session for this project only.");
    expect(card?.actions[0]).toMatchObject({ slot: "signIn", label: "Sign in in this frame" });
  });
  it("snapshot names why in Pro and says Paused in Simple", () => {
    expect(statusCard({ kind: "snapshot", reason: "app-stopped" })?.title).toBe("App stopped");
    expect(statusCard({ kind: "snapshot", reason: "relay-lost" })?.title).toBe("Relay lost");
    expect(statusCard({ kind: "snapshot", reason: "relay-lost" }, "draft")?.title).toBe("Paused");
  });
});

describe("frame status chip", () => {
  it("crashed is a danger chip", () => {
    expect(statusChip(CRASH)).toEqual({ label: "Error", tone: "err" });
    expect(statusChip(CRASH, "draft")).toEqual({ label: "Problem", tone: "err" });
  });
  it("snapshot carries its age", () => {
    const at = new Date(NOW - 2 * 3600_000).toISOString();
    expect(statusChip({ kind: "snapshot", reason: "app-stopped", at }, "repo", NOW)?.label).toBe("Snapshot · 2 h");
    expect(statusChip({ kind: "snapshot", reason: "app-stopped" }, "repo", NOW)?.label).toBe("Snapshot");
  });
  it("live and loading have no chip", () => {
    expect(statusChip({ kind: "live" })).toBeNull();
    expect(statusChip({ kind: "loading" })).toBeNull();
  });
});

describe("snapshot age labels", () => {
  it("minutes, hours and days", () => {
    expect(snapshotAge(NOW - 20_000, NOW)).toBe("now");
    expect(snapshotAge(NOW - 5 * 60_000, NOW)).toBe("5 min");
    expect(snapshotAge(NOW - 59 * 60_000, NOW)).toBe("59 min");
    expect(snapshotAge(NOW - 60 * 60_000, NOW)).toBe("1 h");
    expect(snapshotAge(NOW - 23 * 3600_000, NOW)).toBe("23 h");
    expect(snapshotAge(NOW - 3 * 86_400_000, NOW)).toBe("3 d");
  });
  it("reads ISO times, and a future time is now", () => {
    expect(snapshotAge("2026-11-29T10:00:00Z", NOW)).toBe("2 h");
    expect(snapshotAge(NOW + 60_000, NOW)).toBe("now");
    expect(snapshotAge("not a date", NOW)).toBe("");
  });
});

describe("loading delay (the rule FrameBody uses, SH-3)", () => {
  it("shows nothing before 300 ms, then the skeleton", () => {
    expect(SKELETON_MS).toBe(300);
    expect(showSkeleton(0, false, false)).toBe(false);
    expect(showSkeleton(100, false, false)).toBe(false);
    expect(showSkeleton(299, false, false)).toBe(false);
    expect(showSkeleton(300, false, false)).toBe(true);
  });
});

describe("status announcements (SY-2)", () => {
  it("announces a crash once", () => {
    expect(statusAnnouncement("Invoices", CRASH, "live")).toBe("Invoices crashed");
    expect(statusAnnouncement("Invoices", CRASH, "crashed")).toBeNull();
    expect(statusAnnouncement("Invoices", CRASH, "live", "draft")).toBe("Invoices ran into a problem");
  });
  it("announces coming back, but not the first load", () => {
    expect(statusAnnouncement("Invoices", { kind: "live" }, "crashed")).toBe("Invoices is back");
    expect(statusAnnouncement("Invoices", { kind: "live" }, "loading")).toBeNull();
    expect(statusAnnouncement("Invoices", { kind: "loading" }, "live")).toBeNull();
  });
});

describe("source label and build banner", () => {
  it("prints the base name and line", () => {
    expect(sourceLabel({ file: "src/components/InvoiceTable.tsx", line: 42 })).toBe("InvoiceTable.tsx:42");
    expect(sourceLabel({ file: "App.tsx", line: 1 })).toBe("App.tsx:1");
  });
  it("the Simple banner has no build words", () => {
    expect(buildBannerText("repo")).toContain("build is broken");
    expect(buildBannerText("draft")).not.toMatch(/build|compile/i);
  });
});

describe("a draft file's one fix by itself (FR-8 Simple)", () => {
  it("while the agent tries: a plain sentence, no button and no stack", () => {
    const card = statusCard(CRASH, "draft", "trying");
    expect(card).toEqual({ kind: "crashed", title: "This screen ran into a problem", body: FIXING_LINE, actions: [] });
    expect(statusChip(CRASH, "draft", NOW, "trying")).toEqual({ label: "Working…", tone: "off" });
  });
  it("once it tried: says so in plain words and hands Try to fix it to the designer", () => {
    const card = statusCard(CRASH, "draft", "tried");
    expect(card?.body).toBe(FIX_TRIED_LINE);
    expect(card?.detail).toBeUndefined();
    expect(card?.actions).toEqual([
      { slot: "fixError", label: "Try to fix it", primary: true },
      { slot: "askToFix", label: "Ask to fix" },
    ]);
    expect(statusChip(CRASH, "draft", NOW, "tried")).toEqual({ label: "Problem", tone: "err" });
  });
  it("a repo file (Pro) keeps its own card whatever the mark", () => {
    expect(statusCard(CRASH, "repo", "trying")).toEqual(statusCard(CRASH, "repo"));
    expect(statusChip(CRASH, "repo", NOW, "trying")).toEqual({ label: "Error", tone: "err" });
  });
});
