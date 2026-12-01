// The composer's host (#609): what the agent reads after the prompt, CM-6's sketch marks as words.
import { describe, expect, it } from "vitest";
import type { SketchMark } from "@inspa/editor";
import { createPrompt, markLine, projectContext, promptContext } from "./hostComposer.js";
import type { PromptDetail } from "./hostRuns.js";

const ring: SketchMark = {
  id: "m1",
  kind: "ring",
  frameId: "s2",
  points: [{ x: 1, y: 1 }],
  target: { src: "src/StatusPill.tsx:12:5", nth: 0, name: "StatusPill" },
};
const word: SketchMark = { id: "m2", kind: "word", frameId: "s2", points: [{ x: 3, y: 4 }], target: null, text: "louder" };

describe("promptContext", () => {
  it("names the screen and the mentions", () => {
    expect(promptContext({ name: "Invoices", route: "/invoices" }, [{ kind: "token", id: "color.brand", label: "color.brand" }])).toBe(
      "Screen: Invoices (/invoices)\nContext: token color.brand",
    );
  });

  it("adds one line per sketch mark: what it is, what it is on and where that is written (CM-6)", () => {
    expect(markLine(ring)).toBe("Sketch: a ring on StatusPill (src/StatusPill.tsx:12:5)");
    expect(markLine(word)).toBe('Sketch: the word "louder"');
    expect(promptContext({ name: "Invoices", route: "/invoices" }, [], [ring, word])).toBe(
      'Screen: Invoices (/invoices)\nSketch: a ring on StatusPill (src/StatusPill.tsx:12:5)\nSketch: the word "louder"',
    );
  });
});

describe("a prompt with no screen to change is a project-level run", () => {
  it("projectContext tells the agent the canvas, the routes and where the app declares them", () => {
    const text = projectContext(
      [
        { name: "Dashboard", route: "/dashboard" },
        { name: "Idea", route: "", draft: true },
      ],
      [
        { path: "/dashboard", source: "router" },
        { path: "/invoices", source: "router" },
        { path: "/x", source: "link" },
      ],
      undefined,
      [],
      [],
      "src/App.tsx:40",
    );
    expect(text).toContain("Project-level request");
    expect(text).toContain("Start from src/App.tsx:40");
    expect(text).toContain("Screens on the canvas: Dashboard (/dashboard)");
    expect(text).toContain("Routes in the app: /dashboard, /invoices");
    expect(text).not.toContain("/x");
  });

  it("with nothing selected it goes down the run pipeline on the routes file, not to a failed card", async () => {
    const sent: PromptDetail[] = [];
    const added: unknown[] = [];
    const send = createPrompt({
      api: {
        getRoutes: async () => ({
          router: "react-router",
          routes: [{ path: "/dashboard", label: "Dashboard", dynamic: false, source: "router", file: "src/App.tsx", line: 40 }],
        }),
      } as never,
      doc: { getState: () => ({ frames: [{ id: "s1", name: "Dashboard", route: "/dashboard" }] }) } as never,
      runs: { store: { getState: () => ({ add: (r: unknown) => added.push(r) }) } } as never,
      dispatch: (d) => sent.push(d),
    });
    await send({ text: "make a new page for inventory", target: { frameId: null, name: "" }, mentions: [] } as never);
    expect(added).toEqual([]);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.selection.src).toBe("src/App.tsx:40");
    expect(sent[0]!.context).toContain("Project-level request");
    expect(sent[0]!.route).toBeUndefined();
  });

  it("a draft with no route is the same request, naming the draft", async () => {
    const sent: PromptDetail[] = [];
    const send = createPrompt({
      api: {
        getRoutes: async () => ({
          router: "react-router",
          routes: [{ path: "/", label: "Home", dynamic: false, source: "router", file: "src/App.tsx", line: 1 }],
        }),
      } as never,
      doc: { getState: () => ({ frames: [{ id: "d1", name: "Idea", route: "", draft: true }] }) } as never,
      runs: { store: { getState: () => ({ add: () => undefined }) } } as never,
      dispatch: (d) => sent.push(d),
    });
    await send({ text: "build this", target: { frameId: "d1", name: "Idea" }, mentions: [] } as never);
    expect(sent[0]!.context).toContain("Selected: Idea (a draft with no code yet)");
  });
});
