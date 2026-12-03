import { createDocStore } from "@inspa/editor";
import { describe, expect, it, vi } from "vitest";
import type { InspaApi } from "../api.js";
import type { WorkspaceDoc } from "../canvasModel.js";
import { docOf } from "./EditorHost.js";
import { withFound } from "./hostConnectors.js";
import { flowsCommands, flowsOf, withFlow, withoutFlow, withoutFlowStep } from "./hostFlows.js";

const WS = {
  schemaVersion: 2,
  screens: [
    { id: "a", route: "/a", label: "A", viewport: "desktop", x: 0, y: 0, w: 1000, h: 600 },
    { id: "b", route: "/b", label: "B", viewport: "desktop", x: 1200, y: 0, w: 1000, h: 600 },
    { id: "c", route: "/c", label: "C", viewport: "desktop", x: 2400, y: 0, w: 1000, h: 600 },
  ],
  flows: [{ id: "get-paid", name: "Get paid", screens: ["b", "gone", "a"] }],
  scratch: [{ id: "d1", kind: "draft", x: 0, y: 900, w: 800, h: 500, name: "Draft", blocks: [] }],
} as unknown as WorkspaceDoc;

describe("flows, host side (FR-14)", () => {
  it("reads the layout's flows into the doc, steps for screens that are gone dropped", () => {
    expect(flowsOf(WS)).toEqual([{ id: "get-paid", name: "Get paid", steps: ["b", "a"] }]);
    expect(docOf(WS, null).flows).toEqual([{ id: "get-paid", name: "Get paid", steps: ["b", "a"] }]);
  });

  it("a flow draws no arrows: its steps B → A do not link, so no connector joins them (#872 finding 1)", () => {
    expect(docOf(WS, null).arrows).toEqual([]);
  });

  it("the canvas's arrows are only the links found in the code, a nav link from every other screen once", () => {
    const { frames } = docOf(WS, null);
    const found = [
      { kind: "link" as const, from: [], to: "/c", text: "C", source: { file: "src/Nav.tsx", line: 4 } },
      { kind: "link" as const, from: [], to: "/c", text: "C", source: { file: "src/Nav.tsx", line: 4 } },
      { kind: "redirect" as const, from: ["/a"], to: "/b", source: { file: "src/A.tsx", line: 9 } },
    ];
    expect(withFound(frames, found)).toEqual([
      // Frames come in flow order (B, A, then C), the draft left out.
      { from: "b", to: "c", kind: "link", text: "C", source: { file: "src/Nav.tsx", line: 4 } },
      { from: "a", to: "c", kind: "link", text: "C", source: { file: "src/Nav.tsx", line: 4 } },
      { from: "a", to: "b", kind: "redirect", source: { file: "src/A.tsx", line: 9 } },
    ]);
  });

  it("adds a flow as core's WorkspaceFlow, keeping only screens (a draft is not in the app yet)", () => {
    const next = withFlow(WS, { id: "onboard", name: "Onboard", steps: ["c", "d1", "a"] });
    expect(next.flows).toEqual([
      { id: "get-paid", name: "Get paid", screens: ["b", "gone", "a"] },
      { id: "onboard", name: "Onboard", screens: ["c", "a"] },
    ]);
    // The same id replaces it.
    expect(withFlow(next, { id: "onboard", name: "Onboarding", steps: ["a"] }).flows?.map((f) => f.name)).toEqual(["Get paid", "Onboarding"]);
  });

  it("newFlow mirrors at once, saves through the layout, and puts the flows back when the save fails", async () => {
    const doc = createDocStore(docOf(WS, null));
    const saved: WorkspaceDoc[] = [];
    const api = {
      getWorkspace: vi.fn(async () => ({ workspace: WS })),
      saveWorkspace: vi.fn(async (ws: WorkspaceDoc) => void saved.push(ws)),
    } as unknown as InspaApi;
    flowsCommands(api, doc).newFlow!({ id: "x", name: "X", steps: ["c", "d1", "b"] });
    expect(doc.getState().flows.at(-1)).toEqual({ id: "x", name: "X", steps: ["c", "b"] });
    await vi.waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]!.flows?.at(-1)).toEqual({ id: "x", name: "X", screens: ["c", "b"] });

    const failing = {
      getWorkspace: vi.fn(async () => ({ workspace: WS })),
      saveWorkspace: vi.fn(async () => Promise.reject(new Error("no"))),
    } as unknown as InspaApi;
    const doc2 = createDocStore(docOf(WS, null));
    flowsCommands(failing, doc2).newFlow!({ id: "y", name: "Y", steps: ["a", "b"] });
    expect(doc2.getState().flows).toHaveLength(2);
    await vi.waitFor(() => expect(doc2.getState().flows).toHaveLength(1));
  });

  it("removeFlow drops the flow at once and in the saved layout, never a screen; a failed save puts it back", async () => {
    expect(withoutFlow(WS, "get-paid").flows).toEqual([]);
    expect(withoutFlow(WS, "get-paid").screens).toEqual(WS.screens);
    const doc = createDocStore(docOf(WS, null));
    const saved: WorkspaceDoc[] = [];
    const api = {
      getWorkspace: vi.fn(async () => ({ workspace: WS })),
      saveWorkspace: vi.fn(async (ws: WorkspaceDoc) => void saved.push(ws)),
    } as unknown as InspaApi;
    flowsCommands(api, doc).removeFlow!("get-paid");
    expect(doc.getState().flows).toEqual([]);
    await vi.waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]!.flows).toEqual([]);
    const failing = {
      getWorkspace: vi.fn(async () => ({ workspace: WS })),
      saveWorkspace: vi.fn(async () => Promise.reject(new Error("no"))),
    } as unknown as InspaApi;
    const doc2 = createDocStore(docOf(WS, null));
    flowsCommands(failing, doc2).removeFlow!("get-paid");
    await vi.waitFor(() => expect(doc2.getState().flows).toHaveLength(1));
  });

  it("removeFlowStep takes one screen out of the flow, in the layout too; a failed save puts it back; saving the flow again keeps its place", async () => {
    const ws = { ...WS, flows: [{ id: "other", name: "Other", screens: ["c"] }, ...(WS.flows ?? [])] } as WorkspaceDoc;
    expect(withoutFlowStep(ws, "get-paid", "b").flows?.[1]?.screens).toEqual(["gone", "a"]);
    expect(withoutFlowStep(ws, "get-paid", "b").screens).toEqual(ws.screens);
    // Saving a flow again (Undo) keeps its place in the list.
    expect(withFlow(ws, { id: "other", name: "Other", steps: ["c"] }).flows?.map((f) => f.id)).toEqual(["other", "get-paid"]);
    const doc = createDocStore(docOf(ws, null));
    const saved: WorkspaceDoc[] = [];
    const api = {
      getWorkspace: vi.fn(async () => ({ workspace: ws })),
      saveWorkspace: vi.fn(async (w: WorkspaceDoc) => void saved.push(w)),
    } as unknown as InspaApi;
    flowsCommands(api, doc).removeFlowStep!("get-paid", "b");
    expect(doc.getState().flows[1]?.steps).toEqual(["a"]);
    expect(doc.getState().frames).toHaveLength(docOf(ws, null).frames.length);
    await vi.waitFor(() => expect(saved[0]?.flows?.[1]?.screens).toEqual(["gone", "a"]));
    const failing = {
      getWorkspace: vi.fn(async () => ({ workspace: ws })),
      saveWorkspace: vi.fn(async () => Promise.reject(new Error("no"))),
    } as unknown as InspaApi;
    const doc2 = createDocStore(docOf(ws, null));
    flowsCommands(failing, doc2).removeFlowStep!("get-paid", "b");
    await vi.waitFor(() => expect(doc2.getState().flows[1]?.steps).toEqual(["b", "a"]));
  });

  it("offers no flow command without a layout to save to", () => {
    expect(flowsCommands({} as InspaApi, createDocStore())).toEqual({});
  });
});
