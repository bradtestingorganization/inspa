// @vitest-environment jsdom
// #1874: a double-click whose frame is slow to answer is not dropped without a word.
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bridge, FrameMessage } from "./bridge.js";
import { TREE_MS, useDirectEdit, type DirectEditDeps } from "./useDirectEdit.js";

function fakeBridge(postOk = true) {
  const fns = new Set<(m: FrameMessage) => void>();
  const posted: string[] = [];
  const bridge = {
    post: (m: { type: string }) => (posted.push(m.type), postOk),
    request: async () => null,
    onMessage: (fn: (m: FrameMessage) => void) => (fns.add(fn), () => void fns.delete(fn)),
    close: () => {},
  } as unknown as Bridge;
  const send = (m: unknown) => {
    for (const f of [...fns]) f(m as FrameMessage);
  };
  return { bridge, posted, send };
}

function setup(postOk = true) {
  const b = fakeBridge(postOk);
  const notify = vi.fn();
  const readText = vi.fn(async () => ({ editable: true }));
  const deps = {
    store: {} as never,
    commands: { readText, editText: vi.fn() } as never,
    bridge: () => b.bridge,
    tree: () => undefined,
    iframe: () => null,
    inside: () => null,
    notify,
  } as DirectEditDeps;
  const { result } = renderHook(() => useDirectEdit(deps));
  return { ...b, notify, readText, edit: result.current };
}

afterEach(() => vi.useRealTimers());

describe("useDirectEdit.editText waits for a slow frame (#1874)", () => {
  it("keeps listening past 4 s for the layers tree, then selects and asks", async () => {
    vi.useFakeTimers();
    const t = setup();
    t.edit.editText("f1", "ui/global-nav.tsx:28:11");
    expect(t.posted).toEqual(["inspa:hello", "inspa:get-tree"]);
    await vi.advanceTimersByTimeAsync(9000);
    expect(t.notify).not.toHaveBeenCalled();
    t.send({ type: "inspa:tree", nodes: [{ id: "n1", src: "ui/global-nav.tsx:28:11", children: [] }] });
    expect(t.posted).toContain("inspa:select-node");
    await vi.advanceTimersByTimeAsync(200);
    expect(t.posted).toContain("inspa:text-ask");
    // The decline clock starts when the frame was asked, not at the double-click.
    await vi.advanceTimersByTimeAsync(TREE_MS);
    expect(t.readText).toHaveBeenCalledTimes(1);
    expect(t.notify).toHaveBeenCalledWith("This text can't be typed in place here; use the prompt.", true, undefined);
  });

  it("says so when the tree never comes", async () => {
    vi.useFakeTimers();
    const t = setup();
    t.edit.editText("f1", "a.tsx:1:1");
    await vi.advanceTimersByTimeAsync(TREE_MS);
    expect(t.notify).toHaveBeenCalledWith("The page didn't answer in time to start editing its text; try again.", true);
  });

  it("says so when the frame has no window to ask", () => {
    const t = setup(false);
    t.edit.editText("f1", "a.tsx:1:1");
    expect(t.notify).toHaveBeenCalledWith("The page isn't ready to edit its text yet; try again in a moment.", true);
  });
});

describe("a newer double-click supersedes the waiting one (#1874)", () => {
  it("drops the first wait: one select, no stale notice", async () => {
    vi.useFakeTimers();
    const t = setup();
    t.edit.editText("f1", "a.tsx:1:1");
    t.edit.editText("f1", "a.tsx:1:1");
    t.send({ type: "inspa:tree", nodes: [{ id: "n1", src: "a.tsx:1:1", children: [] }] });
    expect(t.posted.filter((x) => x === "inspa:select-node")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(TREE_MS);
    expect(t.notify).toHaveBeenCalledTimes(1);
  });
});
