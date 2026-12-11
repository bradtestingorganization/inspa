// The composer's host (#609): what the agent reads after the prompt.
import { describe, expect, it } from "vitest";
import { createPrompt, projectContext, promptContext } from "./hostComposer.js";
import type { PromptDetail } from "./hostRuns.js";

describe("promptContext", () => {
  it("names the screen and the mentions", () => {
    expect(promptContext({ name: "Invoices", route: "/invoices" }, [{ kind: "token", id: "color.brand", label: "color.brand" }])).toBe(
      "Screen: Invoices (/invoices)\nContext: token color.brand",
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

  // #1224: Ledgerly's hand-rolled router: `GET /api/routes` answers `router: "links"`, every route from Sidebar.tsx.
  const ledgerly = () => ({
    router: "links" as const,
    routes: ["/dashboard", "/invoices", "/customers", "/settings"].map((path, i) => ({
      path,
      label: path.slice(1),
      dynamic: false,
      source: "link" as const,
      file: "src/layout/Sidebar.tsx",
      line: 11 + i,
    })),
  });
  const host = (routes: () => unknown) => {
    const sent: PromptDetail[] = [];
    const added: Array<{ state: string; error?: string }> = [];
    const send = createPrompt({
      api: { getRoutes: async () => routes() } as never,
      doc: { getState: () => ({ frames: [{ id: "s1", name: "Invoices", route: "/invoices" }] }) } as never,
      runs: { store: { getState: () => ({ add: (r: { state: string; error?: string }) => added.push(r) }) } } as never,
      dispatch: (d) => sent.push(d),
    });
    return { send, sent, added };
  };
  const unselected = { text: "Make the overdue rows louder", target: { frameId: null, name: "" }, mentions: [] } as never;

  it("an app whose routes come only from its links (#1224) runs on the nav that links them, not to a failed card", async () => {
    const { send, sent, added } = host(ledgerly);
    await send(unselected);
    expect(added).toEqual([]);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.selection.src).toBe("src/layout/Sidebar.tsx:11");
    expect(sent[0]!.context).toContain("Project-level request");
    expect(sent[0]!.context).toContain("Start from src/layout/Sidebar.tsx:11, where the app links to its pages");
    expect(sent[0]!.context).not.toContain("where the app declares its routes");
    expect(sent[0]!.context).toContain("Routes in the app: /dashboard, /invoices, /customers, /settings");
  });

  it("a router or file route still wins over a link to it", async () => {
    const { send, sent } = host(() => ({
      router: "file-routes",
      routes: [
        { path: "/x", label: "X", dynamic: false, source: "link", file: "src/Nav.tsx", line: 3 },
        { path: "/", label: "Home", dynamic: false, source: "file", file: "src/pages/index.tsx", line: 1 },
      ],
    }));
    await send(unselected);
    expect(sent[0]!.selection.src).toBe("src/pages/index.tsx:1");
    expect(sent[0]!.context).toContain("where the app declares its routes");
    expect(sent[0]!.context).toContain("Routes in the app: /");
    expect(sent[0]!.context).not.toContain("/x");
  });

  it("with no routes at all it still says so on a failed card", async () => {
    const { send, sent, added } = host(() => ({ router: "none", routes: [] }));
    await send(unselected);
    expect(sent).toEqual([]);
    expect(added).toHaveLength(1);
    expect(added[0]!.state).toBe("failed");
    expect(added[0]!.error).toContain("Couldn't find where this app declares its routes");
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
