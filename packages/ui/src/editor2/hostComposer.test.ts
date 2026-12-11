// The composer's host (#609): what the agent reads after the prompt.
import { describe, expect, it } from "vitest";
import { createPrompt, promptContext } from "./hostComposer.js";
import type { PromptDetail } from "./hostRuns.js";

describe("promptContext", () => {
  it("names the screen and the mentions", () => {
    expect(promptContext({ name: "Invoices", route: "/invoices" }, [{ kind: "token", id: "color.brand", label: "color.brand" }])).toBe(
      "Screen: Invoices (/invoices)\nContext: token color.brand",
    );
  });
});

describe("a prompt with no screen to change is an open run (#1134)", () => {
  const deps = (frames: unknown[], added: unknown[] = [], routes: unknown[] = []) => ({
    api: { getRoutes: async () => ({ router: "react-router", routes }) } as never,
    doc: { getState: () => ({ frames }) } as never,
    runs: { store: { getState: () => ({ add: (r: unknown) => added.push(r) }) } } as never,
  });

  it("with nothing selected it sends target open with the canvas's screens, no selection and no failed card", async () => {
    const sent: PromptDetail[] = [];
    const added: unknown[] = [];
    const frames = [
      { id: "s1", name: "Dashboard", route: "/dashboard" },
      { id: "s2", name: "Invoices", route: "/invoices" },
      { id: "d1", name: "Idea", route: "", draft: true },
      { id: "option-a", name: "A", route: "/invoices" },
    ];
    const send = createPrompt({ ...deps(frames, added), dispatch: (d) => sent.push(d) });
    await send({ text: "make the invoices table header bold", target: { frameId: null, name: "" }, mentions: [] } as never);
    expect(added).toEqual([]);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.selection).toBeUndefined();
    expect(sent[0]!.target).toEqual({ kind: "open", visible: ["/dashboard", "/invoices"] });
    expect(sent[0]!.route).toBeUndefined();
    // The screens ride in the target, never as words the agent would read as the screen meant.
    expect(sent[0]!.context).toBeUndefined();
  });

  it("is never refused for want of a routes file (a plain single-page app)", async () => {
    const sent: PromptDetail[] = [];
    const added: unknown[] = [];
    const send = createPrompt({ ...deps([], added, []), dispatch: (d) => sent.push(d) });
    await send({ text: "add a footer", target: { frameId: null, name: "" }, mentions: [{ kind: "token", id: "color.brand", label: "" }] } as never);
    expect(added).toEqual([]);
    expect(sent[0]!.target).toEqual({ kind: "open" });
    expect(sent[0]!.context).toBe("Context: token color.brand");
  });

  it("a draft with no route is an open run too, naming the draft", async () => {
    const sent: PromptDetail[] = [];
    const send = createPrompt({ ...deps([{ id: "d1", name: "Idea", route: "", draft: true }]), dispatch: (d) => sent.push(d) });
    await send({ text: "build this", target: { frameId: "d1", name: "Idea" }, mentions: [] } as never);
    expect(sent[0]!.target?.kind).toBe("open");
    expect(sent[0]!.context).toContain("Selected: Idea (a draft with no code yet)");
  });

  it("a focused screen with nothing else selected still sends to that screen, not open", async () => {
    const sent: PromptDetail[] = [];
    const routes = [{ path: "/invoices", label: "Invoices", dynamic: false, source: "router", file: "src/pages/Invoices.tsx", line: 1 }];
    const send = createPrompt({ ...deps([{ id: "s2", name: "Invoices", route: "/invoices" }], [], routes), dispatch: (d) => sent.push(d) });
    await send({ text: "calmer", target: { frameId: "s2", name: "Invoices" }, mentions: [] } as never);
    expect(sent[0]!.target).toBeUndefined();
    expect(sent[0]!.selection?.src).toBe("src/pages/Invoices.tsx:1");
    expect(sent[0]!.route).toBe("/invoices");
  });
});
