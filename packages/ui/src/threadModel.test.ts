/** The prompt thread reducer and helpers (#256). */
import { describe, expect, it } from "vitest";
import { parseThread } from "./threadModel.js";

describe("parseThread (#256)", () => {
  it("keeps well-formed entries", () => {
    const out = parseThread({
      session: "s1",
      entries: [
        {
          id: "t1",
          prompt: "a",
          selection: { src: "x:1:1", component: "X", rect: {} },
          status: "done",
          progress: ["p", 3],
          files: ["x"],
          step: 2,
          undone: true,
          summary: "ok",
        },
        { id: "t2", prompt: "b", selection: {}, status: "done" },
        { id: "t3", prompt: "c", selection: { src: "y" }, status: "weird" },
        "junk",
      ],
    });
    expect(out).toEqual([
      {
        id: "t1",
        prompt: "a",
        selection: { src: "x:1:1", component: "X" },
        status: "done",
        progress: ["p"],
        files: ["x"],
        step: 2,
        undone: true,
        summary: "ok",
      },
    ]);
    expect(parseThread(null)).toEqual([]);
  });
});

describe("pathLabel: the path and the time on the change itself (#1494)", () => {
  const AT = "2026-11-14T10:00:00Z";

  it("parseThread keeps a well-formed timing on an entry and drops a malformed one", () => {
    const entry = { id: "t1", prompt: "p", selection: { src: "a.tsx:1:1" }, status: "done" };
    const [ok, bad] = parseThread({
      entries: [
        { ...entry, timing: { queuedAt: AT, mode: "scoped", doneMs: 900, warm: true, junk: 1 } },
        { ...entry, id: "t2", timing: { mode: "fast" } },
      ],
    });
    expect(ok!.timing).toEqual({ queuedAt: AT, mode: "scoped", doneMs: 900, warm: true });
    expect(bad!.timing).toBeUndefined();
  });
});
