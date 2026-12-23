import { beforeEach, describe, expect, it, vi } from "vitest";
import { frameMenuItems } from "../frames/menuItems.js";
import { createViewStore } from "../view.js";
import { commentsPrompt } from "./CommentsTab.js";
import { commentTargetOf } from "./target.js";

const el = { frameId: "f", src: "src/a.tsx:3:5", nth: 2, name: "Pill", isComponent: true, box: { x: 0, y: 0, width: 1, height: 1 } };

describe("the comments toggle", () => {
  beforeEach(() => {
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
  });

  it("is on by default, and hiding them is kept across a reload", () => {
    createViewStore().getState().setShowComments(false);
    expect(createViewStore().getState().showComments).toBe(false);
    createViewStore().getState().setTool("comment");
    expect(createViewStore().getState().showComments).toBe(true);
  });

  it("another tool closes the new-comment box", () => {
    const v = createViewStore();
    v.getState().setTool("comment");
    v.getState().openComment({ src: "frame:f", name: "Home" });
    expect(v.getState().commentTarget?.src).toBe("frame:f");
    v.getState().setTool("edit");
    expect(v.getState().commentTarget).toBeNull();
  });
});

describe("what a comment is anchored to", () => {
  it("an element by source and nth, a drawn layer by id, a frame by id", () => {
    expect(commentTargetOf({ els: [el] })).toEqual({ src: "src/a.tsx:3:5", nth: 2, name: "Pill", isComponent: true, frameId: "f" });
    expect(commentTargetOf({ layers: [{ id: "L1", kind: "rect" }] })).toEqual({ src: "layer:L1", name: "rect" });
    expect(commentTargetOf({ frame: { id: "f", name: "Home" } })).toEqual({ src: "frame:f", name: "Home", frameId: "f" });
    expect(commentTargetOf({})).toBeNull();
  });
});

describe("the frame menu's Comment", () => {
  const ctx = { simple: false, explore: false, live: true };
  it("shows only when the person can comment, and is live", () => {
    expect(frameMenuItems({}, ctx).some((i) => i.id === "comment")).toBe(false);
    const row = frameMenuItems({}, { ...ctx, comment: true }).find((i) => i.id === "comment");
    expect(row?.disabled).toBe(false);
  });
});

describe("comments sent to the chat", () => {
  it("one on a whole page names the page and its address, no place in the code", () => {
    const n = { id: "1", n: 1, src: "frame:s2", component: "Invoices", route: "/invoices", text: "Too busy" };
    expect(commentsPrompt([n], () => "Invoices")).toBe("Comment on Invoices (/invoices): Too busy");
  });
  it("say what each is on, where it is in the code, and the replies", () => {
    const a = { id: "1", n: 1, src: "src/a.tsx:3:5", component: "Button", text: "Too loud", replies: [{ id: "r", author: "Sam", text: "Agreed", at: "" }] };
    const where = (n: { component?: string }) => `Invoices, ${n.component}`;
    expect(commentsPrompt([a], where)).toBe("Comment on Invoices, Button (src/a.tsx:3:5): Too loud\n   Sam: Agreed");
    expect(commentsPrompt([a, { ...a, id: "2", n: 2, text: "Smaller", replies: [] }], where)).toBe(
      "Comments:\n1. Invoices, Button (src/a.tsx:3:5): Too loud\n   Sam: Agreed\n2. Invoices, Button (src/a.tsx:3:5): Smaller",
    );
  });
});
