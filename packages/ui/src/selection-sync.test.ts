import { describe, expect, it, vi } from "vitest";
import type { Selection } from "./protocol.js";
import { proofMessage, putSelection, selectionBody } from "./selection-sync.js";

const sel = (src: string, extra: Partial<Selection> = {}) =>
  ({ src, source: null, component: "Card", tag: "div", props: {}, rect: { x: 0, y: 0, width: 1, height: 1 }, label: "", text: "", ...extra }) as Selection;

describe("selection sync (#591)", () => {
  it("builds the PUT body from the primary selection and the rest of a multi-selection", () => {
    const a = sel("src/A.tsx:1:1");
    const b = sel("src/B.tsx:2:3", { usage: "src/Page.tsx:9:5" });
    expect(selectionBody(b, [a, b], "http://localhost:5173/x")).toEqual({
      src: "src/B.tsx:2:3",
      component: "Card",
      usage: "src/Page.tsx:9:5",
      also: ["src/A.tsx:1:1"],
      page: "http://localhost:5173/x",
    });
    expect(selectionBody(null, [])).toBeNull();
  });

  it("sends each location as the page's selection token when the page gave one (#1586)", () => {
    const tok = (location: string) => `${location}#0123456789abcdef.fedcba9876543210`;
    const a = sel("src/A.tsx:1:1", { tokens: { "src/A.tsx:1:1": tok("src/A.tsx:1:1") } });
    const b = sel("src/B.tsx:2:3", { usage: "src/Page.tsx:9:5", tokens: { "src/B.tsx:2:3": tok("src/B.tsx:2:3"), "src/Page.tsx:9:5": tok("src/Page.tsx:9:5") } });
    expect(selectionBody(b, [a, b])).toEqual({ src: tok("src/B.tsx:2:3"), component: "Card", usage: tok("src/Page.tsx:9:5"), also: [tok("src/A.tsx:1:1")] });
    // A token for another location is never sent for this one.
    expect(selectionBody(sel("src/C.tsx:1:1", { tokens: { "src/C.tsx:1:1": tok("src/D.tsx:1:1") } }))?.src).toBe("src/C.tsx:1:1");
  });

  it("sends the text each file's stamps are true of, and the page's later proof of the same selection (#1586)", () => {
    const tok = (location: string, rev: string) => `${location}#${rev}.fedcba9876543210`;
    const R1 = "1111111111111111";
    const R2 = "2222222222222222";
    const a = sel("src/A.tsx:1:1", { rev: { "src/A.tsx": R1 }, tokens: { "src/A.tsx:1:1": tok("src/A.tsx:1:1", R1) } });
    expect(selectionBody(a, [a])).toEqual({ src: tok("src/A.tsx:1:1", R1), component: "Card", also: [], revs: { "src/A.tsx": R1 } });
    // The page applied a hot update: same location, new text, new token.
    const proof = { element: { src: "src/A.tsx:1:1", rev: { "src/A.tsx": R2 }, tokens: { "src/A.tsx:1:1": tok("src/A.tsx:1:1", R2) } }, extras: [] };
    expect(selectionBody(a, [a], null, proof)).toMatchObject({ src: tok("src/A.tsx:1:1", R2), revs: { "src/A.tsx": R2 } });
    // A proof of other locations is not this selection's.
    expect(selectionBody(a, [a], null, { element: { ...proof.element, src: "src/A.tsx:9:9" }, extras: [] })).toMatchObject({ src: tok("src/A.tsx:1:1", R1) });
    expect(proofMessage({ type: "inspa:selection-proof", version: 1, ...proof })).toMatchObject({ element: { src: "src/A.tsx:1:1" } });
    for (const other of [null, "x", { type: "inspa:select", src: "a" }, { type: "inspa:selection-proof", element: {}, extras: [] }]) expect(proofMessage(other)).toBeNull();
  });

  it("PUTs JSON and swallows failures", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("offline");
    });
    putSelection(null, fetchImpl as unknown as typeof fetch);
    expect(fetchImpl).toHaveBeenCalledWith("/api/selection", expect.objectContaining({ method: "PUT", body: "null" }));
    putSelection(null, (() => {
      throw new TypeError("bad url");
    }) as unknown as typeof fetch);
    await Promise.resolve();
  });
});
