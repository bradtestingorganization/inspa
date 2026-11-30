// History › one change opened › Code (C11, #880): the host reads what one step changed over
// `GET /api/session/diff?step=n` and hands the editor each changed file's hunks under a `# file` line.
import { createSessionStore } from "@inspa/editor";
import { describe, expect, it, vi } from "vitest";
import { parseSkipped, type InspaApi } from "../api.js";
import { sessionViewCommands } from "./sessionHost.js";

describe("stepDiff (C11 › One change opened › Code)", () => {
  it("asks for that one step and joins each changed file's hunks under its name", async () => {
    const sessionDiff = vi.fn(async () => [
      { file: "src/components/StateMessage.tsx", status: "modified" as const, diff: "@@ -1 +1 @@\n-a\n+b", added: 1, removed: 1 },
      { file: "src/empty.css", status: "modified" as const, diff: "", added: 0, removed: 0 },
    ]);
    const cmds = sessionViewCommands({ sessionDiff } as unknown as InspaApi, createSessionStore());
    await expect(cmds.stepDiff!(3)).resolves.toBe("# src/components/StateMessage.tsx\n@@ -1 +1 @@\n-a\n+b");
    expect(sessionDiff).toHaveBeenCalledWith({ step: 3 });
  });

  it("is absent when the daemon has no diff route", () => {
    expect(sessionViewCommands({} as InspaApi, createSessionStore()).stepDiff).toBeUndefined();
  });
});

// History › a skipped behaviour change (C11, #879): `GET /api/session/history`'s skipped changes, oldest first, with
// what Run it now needs. Landed changes and malformed ones are left out.
describe("loadSkipped (C11 › a skipped behaviour change)", () => {
  it("keeps only skipped changes, with their turn, time, who, files and rerun", () => {
    const days = [
      {
        day: "2026-11-30",
        entries: [
          {
            id: "rjob-2",
            at: "2026-11-30T14:04:00.000Z",
            who: { person: "you", agent: "Claude Code" },
            changes: [
              {
                id: "kjob-2",
                title: "Sorted overdue first",
                element: { component: "InvoiceTable" },
                files: ["src/billing/InvoiceTable.tsx"],
                status: "skipped",
                rerun: { prompt: "overdue first", src: "src/billing/InvoiceTable.tsx:30:9", component: "InvoiceTable", route: "/invoices" },
              },
            ],
          },
          {
            id: "rjob-3",
            at: "2026-11-30T14:01:00.000Z",
            changes: [{ id: "kjob-3", title: "Earlier", status: "skipped", element: {}, rerun: { prompt: "p" } }],
          },
          { id: "rjob-1", at: "2026-11-30T14:02:00.000Z", changes: [{ id: "s1", title: "Tinted", status: "landed", element: {} }] },
          { id: "rjob-0", at: "not a time", changes: [{ id: "kjob-0", status: "skipped", rerun: { prompt: "x" } }] },
        ],
      },
    ];
    expect(parseSkipped(days)).toEqual([
      { id: "kjob-3", entry: "rjob-3", at: Date.parse("2026-11-30T14:01:00.000Z"), title: "Earlier", files: [], rerun: { prompt: "p" } },
      {
        id: "kjob-2",
        entry: "rjob-2",
        at: Date.parse("2026-11-30T14:04:00.000Z"),
        title: "Sorted overdue first",
        person: "you",
        agent: "Claude Code",
        component: "InvoiceTable",
        files: ["src/billing/InvoiceTable.tsx"],
        rerun: { prompt: "overdue first", src: "src/billing/InvoiceTable.tsx:30:9", component: "InvoiceTable", route: "/invoices" },
      },
    ]);
  });

  it("hands the editor the daemon's skipped changes, and is absent without the history route", async () => {
    const sessionSkipped = vi.fn(async () => []);
    await expect(sessionViewCommands({ sessionSkipped } as unknown as InspaApi, createSessionStore()).loadSkipped!()).resolves.toEqual([]);
    expect(sessionSkipped).toHaveBeenCalledOnce();
    expect(sessionViewCommands({} as InspaApi, createSessionStore()).loadSkipped).toBeUndefined();
  });
});
