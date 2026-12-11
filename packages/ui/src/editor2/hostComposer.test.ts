// The composer's host (#609): what the agent reads after the prompt.
import { describe, expect, it } from "vitest";
import { createPrompt, noPageYet, ownPage, pageSrc, projectContext, promptContext, srcFile } from "./hostComposer.js";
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

// SR-3 (#1140): a screen target is its page, never the line that declares its route.
describe("screen targets send the page", () => {
  const declared = { path: "/invoices", label: "Invoices", dynamic: false, source: "router" as const, file: "src/App.tsx", line: 40 };
  const frames = [
    { id: "s1", name: "Dashboard", route: "/dashboard", w: 1280, h: 800 },
    { id: "s2", name: "Invoices", route: "/invoices", w: 1280, h: 800 },
  ];
  const host = (routes: unknown[], sent: PromptDetail[], added: Array<{ error?: string }> = []) =>
    createPrompt({
      api: { getRoutes: async () => ({ router: "react-router", routes }) } as never,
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
    expect(sent[0]!.selection.src).toBe("src/pages/Invoices.tsx:7");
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
    expect(sent[0]!.selection.src).toBe("src/pages/Invoices.tsx:12:5");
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
    expect(sent[0]!.selection.src).toBe("src/billing/InvoicesPage.tsx:20:5");
    expect(sent[0]!.screen).toEqual({ route: "/invoices", page: "src/billing/InvoicesPage.tsx", own: ["src/billing/InvoicesPage.tsx"] });
  });

  it("a screen with no page of its own fails as a card that says so, and sends nothing", async () => {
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
    expect(sent).toEqual([]);
    expect(added[0]!.error).toBe(noPageYet({ name: "Invoices", route: "/invoices" }));
    expect(added[0]!.error).toMatch(/^This screen has no page of its own yet/);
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
    expect(sent[0]!.selection.src).toBe("src/pages/Customers.tsx:3");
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
    expect(sent[0]!.selection.src).toBe("src/ui/Button.tsx:3:1");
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
