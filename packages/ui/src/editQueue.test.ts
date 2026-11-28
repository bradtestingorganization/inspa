import { describe, expect, it } from "vitest";
import { enqueue, MAX_QUEUED, moveQueued, removeQueued, selectionFiles, takeNext, waitReason, type QueuedEdit } from "./editQueue.js";

const item = (id: string, src = "src/a.tsx:3:5", prompt = `prompt ${id}`): QueuedEdit => ({ id, prompt, selection: { src } });

describe("edit queue (#733)", () => {
  it("enqueues in order and takes from the front", () => {
    let q = enqueue([], item("q1"));
    q = enqueue(q, item("q2"));
    expect(q.map((e) => e.id)).toEqual(["q1", "q2"]);
    const t = takeNext(q)!;
    expect(t.next.id).toBe("q1");
    expect(t.rest.map((e) => e.id)).toEqual(["q2"]);
    expect(takeNext([])).toBeNull();
  });

  it("keeps the selection context and images with the prompt", () => {
    const q = enqueue([], { ...item("q1", "src/b.tsx:9:1"), images: [{ mediaType: "image/png", name: "mock.png", src: "data:image/png;base64,AA" }] });
    expect(q[0]).toMatchObject({ prompt: "prompt q1", selection: { src: "src/b.tsx:9:1" }, images: [{ name: "mock.png" }] });
  });

  it("stops growing at MAX_QUEUED", () => {
    let q: QueuedEdit[] = [];
    for (let i = 0; i < MAX_QUEUED + 3; i++) q = enqueue(q, item(`q${i}`));
    expect(q).toHaveLength(MAX_QUEUED);
  });

  it("removes by id (unchanged for an unknown id)", () => {
    const q = [item("q1"), item("q2"), item("q3")];
    expect(removeQueued(q, "q2").map((e) => e.id)).toEqual(["q1", "q3"]);
    expect(removeQueued(q, "nope")).toBe(q);
  });

  it("moves up and down, not past either end", () => {
    const q = [item("q1"), item("q2"), item("q3")];
    expect(moveQueued(q, "q3", -1).map((e) => e.id)).toEqual(["q1", "q3", "q2"]);
    expect(moveQueued(q, "q1", 1).map((e) => e.id)).toEqual(["q2", "q1", "q3"]);
    expect(moveQueued(q, "q1", -1)).toBe(q);
    expect(moveQueued(q, "q3", 1)).toBe(q);
    expect(moveQueued(q, "nope", 1)).toBe(q);
  });

  it("names the files a selection points at", () => {
    expect(selectionFiles({ src: "src/a.tsx:3:5", also: [{ src: "src/b.tsx:1:1" }, { src: "src/a.tsx:9:2" }] })).toEqual([
      "src/a.tsx",
      "src/b.tsx",
    ]);
    expect(selectionFiles({ src: "src/a.tsx:3:5", definition: "src/Button.tsx:4:1" })).toEqual(["src/a.tsx", "src/Button.tsx"]);
  });

  it("says a queued edit on the same file waits for the earlier one to land", () => {
    const q = [item("q1", "src/b.tsx:2:1"), item("q2", "src/a.tsx:8:1"), item("q3", "src/c.tsx:1:1")];
    const running = { src: "src/a.tsx:3:5" };
    expect(waitReason(q, "q1", running)).toBe("Runs when the current edit ends");
    expect(waitReason(q, "q2", running)).toBe("Runs after the earlier edit to src/a.tsx lands");
    expect(waitReason(q, "q3", running)).toBe("Runs after #2");
    expect(waitReason([item("q1", "src/b.tsx:1:1"), item("q2", "src/b.tsx:5:1")], "q2", null)).toBe(
      "Runs after the earlier edit to src/b.tsx lands",
    );
    expect(waitReason(q, "nope", running)).toBe("");
  });
});
