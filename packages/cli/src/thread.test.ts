import { describe, expect, it } from "vitest";
import type { Session } from "@inspa/core";
import { MAX_PROGRESS, progressLine, Thread } from "./thread.js";

const session = (id: string, ats: string[], cur = ats.length) =>
  ({ id, cur, checkpoints: [{ at: "start" }, ...ats.map((at) => ({ at }))] }) as unknown as Session;

describe("Thread (#256)", () => {
  it("records progress and results; cancelled is `stopped`", () => {
    const t = new Thread();
    const a = t.start({ prompt: "bigger", selection: { src: "a.tsx:1:1" }, session: "s1" });
    const b = t.start({ prompt: "smaller", selection: { src: "a.tsx:1:1" }, session: "s1" });
    expect([a.id, b.id]).toEqual(["t1", "t2"]);
    t.progress(a.id, "Starting your agent…");
    t.finish(a.id, { type: "done", summary: "ok", files: ["a.tsx"], durationMs: 5 });
    t.finish(b.id, { type: "error", message: "Cancelled from the Inspa UI", reason: "cancelled" });
    const [ea, eb] = t.list(session("s1", []));
    expect(ea).toMatchObject({ status: "done", summary: "ok", files: ["a.tsx"], progress: ["Starting your agent…"], durationMs: 5 });
    expect(eb).toMatchObject({ status: "stopped", reason: "cancelled" });
    t.finish(b.id, { type: "error", message: "boom", reason: "agent-failed" });
    expect(t.list(session("s1", []))[1]!.status).toBe("error");
  });

  it("caps progress lines", () => {
    const t = new Thread();
    const a = t.start({ prompt: "p", selection: { src: "a" } });
    for (let i = 0; i < MAX_PROGRESS + 10; i++) t.progress(a.id, `line ${i}`);
    const [e] = t.list(undefined);
    expect(e!.progress).toHaveLength(MAX_PROGRESS);
    expect(e!.progress[0]).toBe("line 10");
  });

  it("lists only the current session's entries and resolves steps by checkpoint time (survives drops)", () => {
    const t = new Thread();
    const old = t.start({ prompt: "old", selection: { src: "a" }, session: "s0" });
    const a = t.start({ prompt: "a", selection: { src: "a" }, session: "s1" });
    const b = t.start({ prompt: "b", selection: { src: "a" }, session: "s1" });
    t.setStep(old.id, "x");
    t.setStep(a.id, "at-a");
    t.setStep(b.id, "at-b");
    expect(t.list(session("s1", ["at-a", "at-b"])).map((e) => [e.id, e.step])).toEqual([
      ["t2", 1],
      ["t3", 2],
    ]);
    // Step 1 dropped: b is now step 1; a has no step.
    expect(t.list(session("s1", ["at-b"])).map((e) => [e.id, e.step ?? null])).toEqual([
      ["t2", null],
      ["t3", 1],
    ]);
    // Undone: still listed with its step, marked undone.
    expect(t.list(session("s1", ["at-a", "at-b"], 1))[1]).toMatchObject({ step: 2, undone: true });
    expect(t.list(undefined)).toEqual([]);
  });

  it("links a rerun to the entry it replaces", () => {
    const t = new Thread();
    const a = t.start({ prompt: "a", selection: { src: "a" } });
    const b = t.start({ prompt: "a2", selection: { src: "a" }, replaces: a.id });
    const c = t.start({ prompt: "c", selection: { src: "a" }, replaces: "nope" });
    const [ea, eb, ec] = t.list(undefined);
    expect(ea!.replacedBy).toBe(b.id);
    expect(eb!.replaces).toBe(a.id);
    expect(ec!.replaces).toBeUndefined();
    expect(c.id).toBe("t3");
  });

  it("progressLine mirrors the UI's describeEvent", () => {
    expect(progressLine({ type: "started" })).toBe("Starting your agent…");
    expect(progressLine({ type: "context", summary: "<X> a.tsx:1" })).toBe("Context: <X> a.tsx:1");
    expect(progressLine({ type: "agent-output", event: { message: "hi" } })).toBe("hi");
    expect(progressLine({ type: "files-changed", files: ["a", "b"] })).toBe("Changed a, b");
    expect(progressLine({ type: "done" })).toBeNull();
  });

  it("progressLine names the file of each call of a parallel multi-select (#1367)", () => {
    const group = { index: 1, file: "src/ui/Button.tsx" };
    expect(progressLine({ type: "agent-output", event: { message: "Edited src/ui/Button.tsx" }, group })).toBe("Button.tsx: Edited src/ui/Button.tsx");
    expect(progressLine({ type: "group", file: "src/ui/Button.tsx", state: "queued" })).toBeNull();
    expect(progressLine({ type: "group", file: "src/ui/Button.tsx", state: "running" })).toBe("Button.tsx: started");
    expect(progressLine({ type: "group", file: "src/ui/Button.tsx", state: "done", message: "FakeAgent set …" })).toBe("Button.tsx: done");
    expect(progressLine({ type: "group", file: "src/ui/Button.tsx", state: "failed", message: "It needs Card.tsx." })).toBe(
      "Button.tsx: failed. It needs Card.tsx.",
    );
  });
});

describe("Thread reference images (#269)", () => {
  const png = (data: string) => ({ mediaType: "image/png" as const, data });
  it("keeps an entry's images in memory, lists them without bytes and resolves refs", () => {
    const t = new Thread();
    const a = t.start({ prompt: "like this", selection: { src: "a.tsx:1:1" }, images: [{ ...png("AAAA"), name: "mock.png" }, png("BBBB")] });
    expect(a.images).toEqual([
      { mediaType: "image/png", name: "mock.png", ref: "t1/0", size: 4 },
      { mediaType: "image/png", ref: "t1/1", size: 4 },
    ]);
    const [e] = t.list(undefined);
    expect(e!.images![0]).toEqual({ mediaType: "image/png", name: "mock.png", ref: "t1/0", url: "/api/session/thread/image?entry=t1&i=0" });
    expect(JSON.stringify(e)).not.toContain("AAAA");
    expect(t.image("t1/1")?.data).toBe("BBBB");
    expect(t.image("t1/2")).toBeUndefined();
    expect(t.image("../x")).toBeUndefined();
  });

  it("drops the oldest entries' image bytes past the memory cap (the entry keeps its metadata)", () => {
    const t = new Thread(undefined, 10);
    t.start({ prompt: "one", selection: { src: "a.tsx:1:1" }, images: [png("AAAAAAAA")] });
    t.start({ prompt: "two", selection: { src: "a.tsx:1:1" }, images: [png("BBBBBBBB")] });
    expect(t.image("t1/0")).toBeUndefined();
    expect(t.image("t2/0")?.data).toBe("BBBBBBBB");
    const [one] = t.list(undefined);
    expect(one!.images).toEqual([{ mediaType: "image/png", ref: "t1/0" }]);
  });
});
