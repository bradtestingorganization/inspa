// The composer's host (#609): what the agent reads after the prompt.
import { describe, expect, it } from "vitest";
import { createPrompt, ownPage, pageSrc, promptContext, srcFile } from "./hostComposer.js";
import type { PromptDetail } from "./hostRuns.js";

describe("promptContext", () => {
  it("names the screen and the mentions", () => {
    expect(promptContext({ name: "Invoices", route: "/invoices" }, [{ kind: "token", id: "color.brand", label: "color.brand" }])).toBe(
      "Screen: Invoices (/invoices)\nContext: token color.brand",
    );
  });

  it("names saved context as something to read", () => {
    expect(promptContext({ name: "Invoices", route: "/invoices" }, [{ kind: "context", id: "Kickoff call", label: "Kickoff call" }])).toContain(
      'Context: the saved context "Kickoff call" (read it)',
    );
  });
});

describe("a prompt with no screen to change is an open run (#1134)", () => {
  const deps = (frames: unknown[], added: unknown[] = [], routes: unknown[] = []) => ({
    api: { getRoutes: async () => ({ router: "react-router", routes: await routes }) } as never,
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

  // #1224 (folded into #1134): Ledgerly's hand-rolled router: `GET /api/routes` answers `router: "links"`, every route
  // from Sidebar.tsx. With nothing selected the prompt is an open run, so no routes file is needed to start one.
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
  const unselected = { text: "Make the overdue rows louder", target: { frameId: null, name: "" }, mentions: [] } as never;

  it("an app whose routes come only from its links (#1224) sends an open run, not a nav anchor or a failed card", async () => {
    const sent: PromptDetail[] = [];
    const added: unknown[] = [];
    const send = createPrompt({ ...deps([{ id: "s1", name: "Invoices", route: "/invoices" }], added, ledgerly().routes), dispatch: (d) => sent.push(d) });
    await send(unselected);
    expect(added).toEqual([]);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.selection).toBeUndefined();
    expect(sent[0]!.target).toEqual({ kind: "open", visible: ["/invoices"] });
  });

  it("with no routes at all it still runs (the daemon scopes the open run to the app's entry)", async () => {
    const sent: PromptDetail[] = [];
    const added: unknown[] = [];
    const send = createPrompt({ ...deps([], added, []), dispatch: (d) => sent.push(d) });
    await send(unselected);
    expect(added).toEqual([]);
    expect(sent[0]!.target).toEqual({ kind: "open" });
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

  it("the marks drawn over the screens ride with an open run (CM-6, #1515)", async () => {
    const sent: PromptDetail[] = [];
    const send = createPrompt({ ...deps([{ id: "s1", name: "Invoices", route: "/invoices" }]), dispatch: (d) => sent.push(d) });
    const marks = [{ n: 1, kind: "box" as const, rect: { x: 10, y: 20, width: 40, height: 20 } }];
    await send({ text: "bolder", target: { frameId: null, name: "" }, mentions: [], marks } as never);
    expect(sent[0]!.target?.kind).toBe("open");
    expect(sent[0]!.marks).toEqual(marks);
    await send(unselected);
    expect(sent[1]).not.toHaveProperty("marks");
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
    // SR-3 (#1140): the screen's page from discovery is the anchor.
    const routes = [
      {
        path: "/invoices",
        label: "Invoices",
        dynamic: false,
        source: "router",
        file: "src/App.tsx",
        line: 40,
        page: { file: "src/pages/Invoices.tsx", line: 1 },
      },
    ];
    const send = createPrompt({ ...deps([{ id: "s2", name: "Invoices", route: "/invoices" }], [], routes), dispatch: (d) => sent.push(d) });
    await send({ text: "calmer", target: { frameId: "s2", name: "Invoices" }, mentions: [] } as never);
    expect(sent[0]!.target).toBeUndefined();
    expect(sent[0]!.selection?.src).toBe("src/pages/Invoices.tsx:1");
    expect(sent[0]!.route).toBe("/invoices");
  });
});

// SR-3 (#1140): a screen target is its page, never the line that declares its route.
describe("screen targets send the page", () => {
  const declared = { path: "/invoices", label: "Invoices", dynamic: false, source: "router" as const, file: "src/App.tsx", line: 40 };
  const frames = [
    { id: "s1", name: "Dashboard", route: "/dashboard", w: 1280, h: 800 },
    { id: "s2", name: "Invoices", route: "/invoices", w: 1280, h: 800 },
  ];
  const host = (routes: unknown[] | Promise<unknown[]>, sent: PromptDetail[], added: Array<{ error?: string }> = []) =>
    createPrompt({
      api: { getRoutes: async () => ({ router: "react-router", routes: await routes }) } as never,
      doc: { getState: () => ({ frames }) } as never,
      runs: { store: { getState: () => ({ add: (r: { error?: string }) => added.push(r) }) } } as never,
      dispatch: (d) => sent.push(d),
    });

  it("pageSrc reads discovery's page, and nothing for a route with none", () => {
    expect(pageSrc([{ ...declared, page: { file: "src/pages/Invoices.tsx", line: 3 } }], "/invoices")).toBe("src/pages/Invoices.tsx:3");
    expect(pageSrc([declared], "/invoices")).toBeNull();
    expect(srcFile("src/a.tsx:12:5")).toBe("src/a.tsx");
    expect(srcFile("src/a.tsx:12#t")).toBe("src/a.tsx");
  });

  it("a route with a page sends the page file and the screen, not the route's declaration", async () => {
    const sent: PromptDetail[] = [];
    await host(
      [{ ...declared, page: { file: "src/pages/Invoices.tsx", line: 7 } }],
      sent,
    )({
      text: "Overdue rows louder",
      target: { frameId: "s2", name: "Invoices" },
      mentions: [],
    } as never);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.selection?.src).toBe("src/pages/Invoices.tsx:7");
    expect(sent[0]!.screen).toEqual({ route: "/invoices", page: "src/pages/Invoices.tsx" });
    expect(sent[0]!.route).toBe("/invoices");
  });

  it("with the frame's page srcs, the page's first drawn element is the anchor (a JSX location, not the declaration)", async () => {
    const sent: PromptDetail[] = [];
    await host(
      [{ ...declared, page: { file: "src/pages/Invoices.tsx", line: 7 } }],
      sent,
    )({
      text: "Overdue rows louder",
      target: { frameId: "s2", name: "Invoices" },
      mentions: [],
      pageSrcs: { s2: ["src/App.tsx:41:5", "src/pages/Invoices.tsx:12:5", "src/pages/Invoices.tsx:14:7"] },
    } as never);
    expect(sent[0]!.selection?.src).toBe("src/pages/Invoices.tsx:12:5");
    expect(sent[0]!.screen).toEqual({ route: "/invoices", page: "src/pages/Invoices.tsx" });
  });

  it("a links-only route falls back to the screen's own files, past the shell every screen draws", () => {
    const srcs = {
      s1: ["src/App.tsx:41:5", "src/layout/Sidebar.tsx:9:3", "src/dashboard/DashboardPage.tsx:12:5", "src/ui/Card.tsx:4:3"],
      s2: ["src/App.tsx:41:5", "src/layout/Sidebar.tsx:9:3", "src/billing/InvoicesPage.tsx:20:5", "src/billing/InvoiceTable.tsx:8:5"],
    };
    expect(ownPage(srcs, "s2", ["s1", "s2"])).toEqual({
      src: "src/billing/InvoicesPage.tsx:20:5",
      own: ["src/billing/InvoicesPage.tsx", "src/billing/InvoiceTable.tsx"],
    });
    // A component only this screen uses can come first in the document; the file named for the screen is its page.
    const button = {
      s1: srcs.s1,
      s2: ["src/App.tsx:41:5", "src/components/Button.tsx:10:10", "src/billing/InvoiceTable.tsx:8:5", "src/billing/InvoicesPage.tsx:57:9"],
    };
    expect(ownPage(button, "s2", ["s1", "s2"], [], { name: "Invoices", route: "/invoices" })?.src).toBe("src/billing/InvoicesPage.tsx:57:9");
    expect(ownPage(button, "s2", ["s1", "s2"], [], { name: "Billing", route: "/billing" })?.src).toBe("src/billing/InvoicesPage.tsx:57:9");
    // One screen alone: the files that declare routes are the shell.
    const links = [{ path: "/invoices", label: "Invoices", dynamic: false, source: "link" as const, file: "src/layout/Sidebar.tsx", line: 9 }];
    expect(ownPage({ s2: ["src/layout/Sidebar.tsx:9:3", "src/billing/InvoicesPage.tsx:20:5"] }, "s2", ["s2"], links)?.src).toBe(
      "src/billing/InvoicesPage.tsx:20:5",
    );
    // A placeholder that draws only the shell has no page yet.
    expect(ownPage({ s1: srcs.s1.slice(0, 2), s2: srcs.s2 }, "s1", ["s1", "s2"])).toBeNull();
    expect(ownPage({}, "s1", ["s1"])).toBeNull();
  });

  it("the fallback is sent with its own files as the screen's hint", async () => {
    const sent: PromptDetail[] = [];
    await host(
      [{ ...declared, source: "link", file: "src/layout/Sidebar.tsx" }],
      sent,
    )({
      text: "Calmer header",
      target: { frameId: "s2", name: "Invoices" },
      mentions: [],
      pageSrcs: { s1: ["src/App.tsx:41:5", "src/dashboard/DashboardPage.tsx:12:5"], s2: ["src/App.tsx:41:5", "src/billing/InvoicesPage.tsx:20:5"] },
    } as never);
    expect(sent[0]!.selection?.src).toBe("src/billing/InvoicesPage.tsx:20:5");
    expect(sent[0]!.screen).toEqual({ route: "/invoices", page: "src/billing/InvoicesPage.tsx", own: ["src/billing/InvoicesPage.tsx"] });
  });

  // The frames report what they draw a moment after they draw: a prompt sent (or a queued one going) before then reads
  // the srcs as they are when it leaves, not its empty snapshot. Without the wait, Dashboard's prompt took the shell
  // (App.tsx) as its own files, or failed as "no page yet" (e2e editor-composer-core under load).
  it("a prompt sent before the frames reported waits for their srcs, then subtracts the shell", async () => {
    const sent: PromptDetail[] = [];
    const late = { s1: ["src/App.tsx:41:5", "src/dashboard/DashboardPage.tsx:12:5"], s2: ["src/App.tsx:41:5", "src/billing/InvoicesPage.tsx:20:5"] };
    let now: Record<string, string[]> = {};
    setTimeout(() => (now = { s2: late.s2 }), 60);
    setTimeout(() => (now = late), 160);
    await host(
      [{ ...declared, source: "link", file: "src/layout/Sidebar.tsx" }],
      sent,
    )({
      text: "Calmer header",
      target: { frameId: "s2", name: "Invoices" },
      mentions: [],
      pageSrcs: {},
      pageSrcsNow: () => now,
    } as never);
    const at = sent[0]!.aim ? await sent[0]!.aim : sent[0]!;
    expect(at.selection?.src).toBe("src/billing/InvoicesPage.tsx:20:5");
    expect(at.screen).toEqual({ route: "/invoices", page: "src/billing/InvoicesPage.tsx", own: ["src/billing/InvoicesPage.tsx"] });
  });

  it("a message about a page shows at once when the server is slow to list the pages, and finds the page after", async () => {
    const sent: PromptDetail[] = [];
    let answer = (_: unknown[]) => {};
    const list = new Promise<unknown[]>((r) => (answer = r));
    await host(
      list,
      sent,
    )({
      text: "Overdue rows louder",
      target: { frameId: "s2", name: "Invoices" },
      mentions: [],
      pageSrcs: { s2: ["src/App.tsx:41:5", "src/pages/Invoices.tsx:12:5"] },
    } as never);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ prompt: "Overdue rows louder", target: { kind: "open", focus: "/invoices" } });
    expect(sent[0]!.selection).toBeUndefined();
    answer([{ ...declared, page: { file: "src/pages/Invoices.tsx", line: 3 } }]);
    expect(await sent[0]!.aim).toMatchObject({
      selection: { src: "src/pages/Invoices.tsx:12:5" },
      screen: { route: "/invoices", page: "src/pages/Invoices.tsx" },
    });
  });

  it("a prompt on a screen whose page discovery found waits only for that frame's srcs, to anchor on its JSX", async () => {
    const sent: PromptDetail[] = [];
    let now: Record<string, string[]> = {};
    setTimeout(() => (now = { s2: ["src/App.tsx:41:5", "src/pages/Invoices.tsx:12:5"] }), 60);
    const t0 = Date.now();
    await host(
      [{ ...declared, page: { file: "src/pages/Invoices.tsx", line: 3 } }],
      sent,
    )({
      text: "Overdue rows louder",
      target: { frameId: "s2", name: "Invoices" },
      mentions: [],
      pageSrcs: {},
      pageSrcsNow: () => now,
    } as never);
    // s1 never reports: discovery named the page, so the other screens' srcs aren't needed.
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(sent[0]!.selection?.src).toBe("src/pages/Invoices.tsx:12:5");
  });

  it("a screen with no page of its own still goes to the agent, which is told the page and finds the place", async () => {
    const sent: PromptDetail[] = [];
    const added: Array<{ error?: string }> = [];
    await host(
      [declared],
      sent,
      added,
    )({
      text: "Calmer header",
      target: { frameId: "s2", name: "Invoices" },
      mentions: [],
      pageSrcs: { s1: ["src/App.tsx:41:5"], s2: ["src/App.tsx:41:5"] },
    } as never);
    expect(added).toEqual([]);
    expect(sent[0]).toMatchObject({ prompt: "Calmer header", target: { kind: "open", focus: "/invoices" }, context: "Screen: Invoices (/invoices)" });
  });

  it("asks discovery again for a declared route with no page, so a page made since is the prompt's anchor", async () => {
    const sent: PromptDetail[] = [];
    let calls = 0;
    const send = createPrompt({
      api: {
        getRoutes: async () => ({
          router: "react-router",
          routes: ++calls === 1 ? [declared] : [{ ...declared, page: { file: "src/pages/Invoices.tsx", line: 3 } }],
        }),
      } as never,
      doc: { getState: () => ({ frames }) } as never,
      runs: { store: { getState: () => ({ add: () => undefined }) } } as never,
      dispatch: (d) => sent.push(d),
    });
    await send({ text: "Calmer header", target: { frameId: "s2", name: "Invoices" }, mentions: [], pageSrcs: {} } as never);
    expect(calls).toBe(2);
    expect(sent[0]!.screen?.page).toBe("src/pages/Invoices.tsx");
  });

  it("a frame that landed on another page (Interact) sends that page's route", async () => {
    const sent: PromptDetail[] = [];
    const customers = { path: "/customers", label: "Customers", dynamic: false, source: "router" as const, file: "src/App.tsx", line: 44 };
    await host(
      [declared, { ...customers, page: { file: "src/pages/Customers.tsx", line: 3 } }],
      sent,
    )({
      text: "Calmer",
      target: { frameId: "s2", name: "Invoices" },
      mentions: [],
      landed: "/customers",
    } as never);
    expect(sent[0]!.route).toBe("/customers");
    expect(sent[0]!.selection?.src).toBe("src/pages/Customers.tsx:3");
    expect(sent[0]!.screen).toEqual({ route: "/customers", page: "src/pages/Customers.tsx" });
    expect(sent[0]!.context).toContain("Screen: Invoices (/customers)");
  });

  it("an element inside a screen keeps its own src and sends no screen scope", async () => {
    const sent: PromptDetail[] = [];
    await host(
      [{ ...declared, page: { file: "src/pages/Invoices.tsx", line: 7 } }],
      sent,
    )({
      text: "bigger",
      target: {
        frameId: "s2",
        name: "Button",
        element: { src: "src/ui/Button.tsx:3:1", name: "Button", isComponent: true, box: { x: 4, y: 4, width: 20, height: 20 } },
      },
      mentions: [],
    } as never);
    expect(sent[0]!.selection?.src).toBe("src/ui/Button.tsx:3:1");
    expect(sent[0]!.screen).toBeUndefined();
  });
});

describe("parseRoutes keeps SR-1's page", () => {
  it("keeps a page with a file, and drops a malformed one", async () => {
    const { parseRoutes } = await import("../api/canvas.js");
    const r = parseRoutes({
      router: "react-router",
      routes: [
        { path: "/a", source: "router", file: "src/App.tsx", line: 4, page: { file: "src/pages/A.tsx", line: 2, component: "A" } },
        { path: "/b", source: "router", file: "src/App.tsx", line: 5, page: { line: 2 } },
      ],
    });
    expect(r.routes[0]!.page).toEqual({ file: "src/pages/A.tsx", line: 2, component: "A" });
    expect(r.routes[1]!.page).toBeUndefined();
  });
});
