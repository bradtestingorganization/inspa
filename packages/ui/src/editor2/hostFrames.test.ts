// The new editor's frames, host side (#486, master doc › E04 Frames, FR-1, FR-2): the layout change one frame
// command makes (`withFrame`), and the write path: the frame moves at once, is saved through `saveWorkspace`, and goes
// back where it was when the read or the save fails (docs/polish.md: optimistic edits roll back visibly).
import { act, renderHook, waitFor } from "@testing-library/react";
import { createDocStore, DEFAULT_VIEWPORTS, type DocStore } from "@inspa/editor";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi } from "../api.js";
import type { WorkspaceDoc } from "../canvasModel.js";
import { docOf } from "./EditorHost.js";
import { factsOf, useHostFrames, withFrame } from "./hostFrames.js";

const WS: WorkspaceDoc = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
  ],
  scratch: [{ id: "d1", kind: "draft", name: "Empty state idea", x: 0, y: 1000, w: 1280, h: 800 }],
};

afterEach(() => vi.restoreAllMocks());

describe("withFrame", () => {
  it("moves a screen and keeps the rest of the layout", () => {
    const next = withFrame(WS, "s2", { x: 1500, y: 40 })!;
    expect(next.screens[1]).toEqual({ ...WS.screens[1], x: 1500, y: 40 });
    expect(next.screens[0]).toBe(WS.screens[0]);
    expect(next.scratch).toBe(WS.scratch);
  });

  it("renames a screen's canvas label, never its route", () => {
    const next = withFrame(WS, "s1", { name: "Overview" })!;
    expect(next.screens[0]).toMatchObject({ label: "Overview", route: "/dashboard" });
    expect(next.screens[0]).not.toHaveProperty("name");
  });

  it("gives a resized screen its preset's viewport class, or custom", () => {
    expect(withFrame(WS, "s1", { w: 768, h: 1024 })!.screens[0]).toMatchObject({ w: 768, h: 1024, viewport: "tablet" });
    expect(withFrame(WS, "s1", { w: 1024, h: 800 })!.screens[0]).toMatchObject({ w: 1024, h: 800, viewport: "custom" });
    expect(withFrame(WS, "s1", { w: 1280, h: 800 })!.screens[0]).toMatchObject({ viewport: "desktop" });
  });

  it("moves, resizes and renames a scratch draft", () => {
    const next = withFrame(WS, "d1", { x: 10, y: 1100, w: 834, name: "Empty state" })!;
    expect(next.scratch![0]).toEqual({ id: "d1", kind: "draft", name: "Empty state", x: 10, y: 1100, w: 834, h: 800 });
    expect(next.screens).toBe(WS.screens);
  });

  it("finds nothing to change for an unknown frame", () => {
    expect(withFrame(WS, "nope", { x: 1 })).toBeNull();
  });

  it("reads a route frame per screen and a draft per scratch draft", () => {
    const facts = factsOf(WS);
    expect(Object.keys(facts)).toEqual(["s1", "s2", "d1"]);
    expect(facts.s1).toMatchObject({ kind: "route", viewport: 1280, theme: "system" });
    expect(facts.d1).toMatchObject({ kind: "draft", viewport: 1280 });
  });
});

function setup(api: Partial<InspaApi>) {
  const doc: DocStore = createDocStore(docOf(WS, "http://localhost:5173"));
  const viewports = vi.fn(async () => DEFAULT_VIEWPORTS);
  const { result } = renderHook(() => useHostFrames(api as InspaApi, doc, viewports));
  const at = (id: string) => doc.getState().frames.find((f) => f.id === id)!;
  return { doc, result, at };
}

describe("useHostFrames facts", () => {
  it("follows the pages a first open lays out after its first read", async () => {
    let ws: WorkspaceDoc = { ...WS, screens: WS.screens.slice(0, 1), scratch: [] };
    const getWorkspace = vi.fn(async () => ({ workspace: ws }) as Awaited<ReturnType<NonNullable<InspaApi["getWorkspace"]>>>);
    const doc: DocStore = createDocStore(docOf(ws, "http://localhost:5173"));
    const { result } = renderHook(() => useHostFrames({ getWorkspace } as Partial<InspaApi> as InspaApi, doc, async () => DEFAULT_VIEWPORTS));
    const facts = () => Object.keys(result.current.store!.getState().frames);
    await waitFor(() => expect(facts()).toEqual(["s1"]));
    ws = WS;
    act(() => doc.getState().mirror(docOf(ws, "http://localhost:5173")));
    await waitFor(() => expect(facts().sort()).toEqual(["d1", "s1", "s2"]));
    expect(getWorkspace).toHaveBeenCalledTimes(2);
  });
});

describe("useHostFrames writes", () => {
  it("moves the frame at once and saves the layout with it", async () => {
    const saveWorkspace = vi.fn(async (d: WorkspaceDoc) => d);
    const { result, at } = setup({ getWorkspace: vi.fn(async () => ({ workspace: WS })), saveWorkspace });
    act(() => result.current.commands!.move!("s2", 1500, 40));
    expect(at("s2")).toMatchObject({ x: 1500, y: 40 });
    await waitFor(() => expect(saveWorkspace).toHaveBeenCalledTimes(1));
    expect(saveWorkspace.mock.calls[0]![0].screens[1]).toMatchObject({ id: "s2", x: 1500, y: 40 });
    expect(at("s2")).toMatchObject({ x: 1500, y: 40 });
  });

  it("puts the frame back and saves nothing when the layout can't be read", async () => {
    const getWorkspace = vi.fn(() => Promise.reject(new Error("offline")));
    const saveWorkspace = vi.fn(async (d: WorkspaceDoc) => d);
    const { result, at } = setup({ getWorkspace, saveWorkspace });
    const before = at("s2");
    act(() => result.current.commands!.move!("s2", 1500, 40));
    expect(at("s2")).toMatchObject({ x: 1500, y: 40 });
    await waitFor(() => expect(at("s2")).toEqual(before));
    expect(saveWorkspace).not.toHaveBeenCalled();
  });

  it("puts the frame and its facts back when the save fails", async () => {
    const saveWorkspace = vi.fn(() => Promise.reject(new Error("disk full")));
    const { result, at } = setup({ getWorkspace: vi.fn(async () => ({ workspace: WS })), saveWorkspace });
    await waitFor(() => expect(result.current.store.getState().frames.s1).toBeDefined());
    const before = at("s1");
    const facts = result.current.store.getState().frames;
    act(() => result.current.commands!.resize!("s1", 834, 800));
    expect(at("s1")).toMatchObject({ w: 834 });
    await waitFor(() => expect(saveWorkspace).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(at("s1")).toEqual(before));
    expect(result.current.store.getState().frames).toEqual(facts);
  });

  it("puts back only the frame whose save failed, not a move made meanwhile on another frame", async () => {
    let fail: (e: Error) => void = () => undefined;
    const saveWorkspace = vi
      .fn<(d: WorkspaceDoc) => Promise<WorkspaceDoc>>()
      .mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)))
      .mockImplementation(async (d) => d);
    const { result, at } = setup({ getWorkspace: vi.fn(async () => ({ workspace: WS })), saveWorkspace });
    const before = at("s1");
    act(() => result.current.commands!.move!("s1", 300, 300));
    await waitFor(() => expect(saveWorkspace).toHaveBeenCalledTimes(1));
    act(() => result.current.commands!.move!("s2", 1500, 40));
    // The second save waits for the first (saves go one after another).
    expect(saveWorkspace).toHaveBeenCalledTimes(1);
    expect(at("s2")).toMatchObject({ x: 1500, y: 40 });
    await act(async () => fail(new Error("disk full")));
    await waitFor(() => expect(saveWorkspace).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(at("s1")).toEqual(before));
    expect(at("s2")).toMatchObject({ x: 1500, y: 40 });
  });

  it("saves moves made at once one after another, so every one lands (Arrange by flow)", async () => {
    let saved: WorkspaceDoc = WS;
    const getWorkspace = vi.fn(async () => ({ workspace: saved }));
    const saveWorkspace = vi.fn(async (d: WorkspaceDoc) => (saved = d));
    const { result } = setup({ getWorkspace, saveWorkspace });
    act(() => {
      result.current.commands!.move!("s1", 10, 20);
      result.current.commands!.move!("s2", 30, 40);
    });
    await waitFor(() => expect(saveWorkspace).toHaveBeenCalledTimes(2));
    const byId = Object.fromEntries(saved.screens.map((s) => [s.id, [s.x, s.y]]));
    expect(byId.s1).toEqual([10, 20]);
    expect(byId.s2).toEqual([30, 40]);
  });

  it("each frame takes its own anchored notes when an arrange swaps two frames' places (FR-16)", async () => {
    const withNotes: WorkspaceDoc = {
      ...WS,
      scratch: [
        ...WS.scratch!,
        { id: "n1", kind: "note", x: 40, y: 40, w: 240, h: 120, text: "On Dashboard" },
        { id: "n2", kind: "note", x: 1480, y: 40, w: 240, h: 120, text: "On Invoices" },
      ],
    };
    let saved: WorkspaceDoc = withNotes;
    const getWorkspace = vi.fn(async () => ({ workspace: saved }));
    const saveWorkspace = vi.fn(async (d: WorkspaceDoc) => (saved = d));
    const doc: DocStore = createDocStore(docOf(withNotes, "http://localhost:5173"));
    expect(doc.getState().notes.map((n) => [n.id, n.anchor?.frame])).toEqual([
      ["n1", "s1"],
      ["n2", "s2"],
    ]);
    const { result } = renderHook(() => useHostFrames({ getWorkspace, saveWorkspace } as unknown as InspaApi, doc, async () => DEFAULT_VIEWPORTS));
    act(() => {
      // s1 lands on s2's old place first, so s2 then moves with n1 under its old place too: only n2 is s2's.
      result.current.commands!.move!("s1", 1440, 0);
      result.current.commands!.move!("s2", 0, 0);
    });
    await waitFor(() => expect(saveWorkspace).toHaveBeenCalledTimes(2));
    const at = (id: string) => saved.scratch!.find((d) => d.id === id)!;
    expect([at("n1").x, at("n1").y]).toEqual([1480, 40]);
    expect([at("n2").x, at("n2").y]).toEqual([40, 40]);
  });

  it("offers no commands when the host can't read and write the layout", () => {
    const { result } = setup({});
    expect(result.current.commands).toEqual({});
  });
});

// SR-3 (#1140): Keep /customers rewrites the screen's route in the layout.
describe("withFrame route", () => {
  it("changes a screen's route and nothing else", () => {
    const next = withFrame(WS, "s1", { route: "/customers" })!;
    const s1 = next.screens.find((s) => s.id === "s1")!;
    expect(s1.route).toBe("/customers");
    expect(s1.label).toBe(WS.screens.find((s) => s.id === "s1")!.label);
  });
});
