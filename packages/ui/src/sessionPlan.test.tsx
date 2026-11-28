import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Screen } from "./canvasModel.js";
import { OmnibarBar } from "./OmnibarBar.js";
import { targetChips } from "./palette/omnibar.js";
import type { LayerNode } from "./protocol.js";
import { landedText, nearestPages, pageTargets, planPages, refreshTarget, type RunPage, runningText, workingScreens } from "./sessionPlan.js";
import { type PlannedPage, SessionPlanSheet } from "./sessionPrompt.js";

afterEach(cleanup);

const screenAt = (id: string, route: string, extra: Partial<Screen> = {}): Screen => ({ id, route, viewport: "desktop", x: 0, y: 0, w: 1280, h: 800, ...extra });

let ids = 0;
const node = (src: string, component: string, tag: string, children: LayerNode[] = [], usage?: string): LayerNode => ({
  id: `n${++ids}`,
  kind: usage ? "component" : "element",
  label: component,
  component,
  tag,
  src,
  ...(usage ? { usage } : {}),
  children,
});

/** The demo's shape: a shell in App.tsx with a sidebar, and the page inside `<main>`. */
const shell = (page: LayerNode[], line = 40) => [
  node(`src/App.tsx:${line}:5`, "App", "div", [node("src/layout/Sidebar.tsx:20:5", "Sidebar", "aside", [node("src/layout/Sidebar.tsx:22:7", "Sidebar", "nav")]), node(`src/App.tsx:${line + 2}:7`, "App", "main", page)]),
];
const header = () => node("src/layout/PageHeader.tsx:8:5", "PageHeader", "header", [node("src/layout/PageHeader.tsx:9:7", "PageHeader", "h1")]);
const invoices = () => shell([node("src/billing/InvoicesPage.tsx:25:5", "InvoicesPage", "section", [header(), node("src/components/Card.tsx:6:5", "Card", "div", [], "src/billing/InvoicesPage.tsx:31:7")])]);
const customers = () => shell([header()]);

describe("planPages (#1358)", () => {
  it("is every page on the canvas once, in canvas order; screens on main are left out", () => {
    const pages = planPages([
      screenAt("a", "/invoices", { theme: "dark" }),
      screenAt("b", "/customers", { label: "Customers" }),
      screenAt("c", "/invoices?state=empty", { viewport: "phone", w: 390, h: 844 }),
      screenAt("d", "/settings", { branch: "main" }),
    ]);
    expect(pages).toEqual([
      { path: "/invoices", route: "/invoices", title: "/invoices", screens: ["a", "c"], view: { width: 1280, height: 800, theme: "dark" } },
      { path: "/customers", route: "/customers", title: "Customers", screens: ["b"], view: { width: 1280, height: 800 } },
    ]);
    expect(planPages([])).toEqual([]);
  });
});

describe("pageTargets: the file found for each screen (#1358)", () => {
  it("a page's target is its outermost layer in a file of its own, not the app's shell", () => {
    const t = pageTargets({ "/invoices": invoices(), "/customers": customers() });
    expect(t["/invoices"]).toMatchObject({ src: "src/billing/InvoicesPage.tsx:25:5", component: "InvoicesPage", file: "src/billing/InvoicesPage.tsx" });
    expect(t["/invoices"]!.scope).toBeUndefined();
  });

  it("a page with no file of its own gets the layer where the shell puts the page in", () => {
    // /customers is only the shared PageHeader: everything on it is on /invoices too.
    const t = pageTargets({ "/invoices": invoices(), "/customers": customers() });
    expect(t["/customers"]).toMatchObject({ src: "src/App.tsx:42:7", component: "App", file: "src/App.tsx" });
  });

  it("a component instance is edited at its call site, never at the shared component's definition", () => {
    const dashboard = shell([node("src/components/Card.tsx:6:5", "Card", "div", [], "src/pages/Dashboard.tsx:12:5")]);
    const t = pageTargets({ "/dashboard": dashboard, "/customers": customers() });
    expect(t["/dashboard"]).toEqual({
      src: "src/pages/Dashboard.tsx:12:5",
      component: "Card",
      usage: "src/pages/Dashboard.tsx:12:5",
      scope: "instance",
      definition: "src/components/Card.tsx:6:5",
      file: "src/pages/Dashboard.tsx",
      key: "src/pages/Dashboard.tsx>src/components/Card.tsx|Card|div",
    });
  });

  it("with nothing to compare, the first layer inside <main>, else the page's outermost layer", () => {
    expect(pageTargets({ "/invoices": invoices() })["/invoices"]).toMatchObject({ src: "src/billing/InvoicesPage.tsx:25:5" });
    expect(pageTargets({ "/a": customers(), "/b": customers() })["/a"]).toMatchObject({ file: "src/layout/PageHeader.tsx" });
    const flat = [node("src/Landing.tsx:3:3", "Landing", "div")];
    expect(pageTargets({ "/": flat })["/"]).toMatchObject({ src: "src/Landing.tsx:3:3", file: "src/Landing.tsx" });
  });

  // The founder's sample app: marketing pages in <MarketingLayout>, the signed-in pages in <AppShell> (a <Sidebar>, then
  // the page in <main>), each layout an instance from the router. A one-screen prompt on /app/team was compared with
  // / and /about: <AppShell> isn't on those, so its <Sidebar> was taken for the page and edited.
  const appShell = (page: LayerNode[]) => [
    node("src/components/layout/AppShell.tsx:12:5", "AppShell", "div", [node("src/components/layout/Sidebar.tsx:22:5", "Sidebar", "aside", [], "src/components/layout/AppShell.tsx:14:7"), node("src/components/layout/AppShell.tsx:18:7", "AppShell", "main", page)], "src/router.tsx:48:14"),
  ];
  const marketing = (page: LayerNode[]) => [
    node("src/components/layout/MarketingLayout.tsx:9:5", "MarketingLayout", "div", [node("src/components/layout/MarketingLayout.tsx:12:7", "MarketingLayout", "main", page)], "src/router.tsx:25:14"),
  ];
  const pageHeader = (at: string) => node("src/components/layout/PageHeader.tsx:20:5", "PageHeader", "div", [], at);
  const team = () => appShell([pageHeader("src/pages/app/TeamPage.tsx:14:7"), node("src/pages/app/TeamPage.tsx:20:7", "TeamPage", "section")]);
  const projects = () => appShell([pageHeader("src/pages/app/ProjectsPage.tsx:12:7")]);
  const home = () => marketing([node("src/pages/marketing/HomePage.tsx:8:5", "HomePage", "section")]);
  const about = () => marketing([node("src/pages/marketing/AboutPage.tsx:8:5", "AboutPage", "section")]);

  it("a page is compared with the pages of its own layout only: never another layout's shell", () => {
    const t = pageTargets({ "/app/team": team(), "/": home(), "/about": about() });
    expect(t["/app/team"]).toMatchObject({ src: "src/pages/app/TeamPage.tsx:14:7", component: "PageHeader", scope: "instance", file: "src/pages/app/TeamPage.tsx" });
    expect(t["/"]).toMatchObject({ src: "src/pages/marketing/HomePage.tsx:8:5", file: "src/pages/marketing/HomePage.tsx" });
    expect(t["/about"]).toMatchObject({ file: "src/pages/marketing/AboutPage.tsx" });
    // Two pages of one layout still tell their own file from the shell.
    expect(pageTargets({ "/app/team": team(), "/app/projects": projects() })["/app/team"]).toMatchObject({ file: "src/pages/app/TeamPage.tsx" });
    expect(Object.keys(t)).toEqual(["/app/team", "/", "/about"]);
  });

  it("alone, a page in a layout is its content in <main>: the first layer written in another file than the <main>", () => {
    const breadcrumbFirst = appShell([node("src/components/layout/AppShell.tsx:19:9", "AppShell", "nav"), pageHeader("src/pages/app/TeamPage.tsx:14:7")]);
    expect(pageTargets({ "/app/team": breadcrumbFirst })["/app/team"]).toMatchObject({ src: "src/pages/app/TeamPage.tsx:14:7", file: "src/pages/app/TeamPage.tsx" });
  });

  it("a target carries the page's proof of its places, for a project without the build plugin (#1754)", () => {
    const tokens = { "src/pages/app/TeamPage.tsx:14:7": `src/pages/app/TeamPage.tsx:14:7#${"a".repeat(16)}.${"b".repeat(16)}` };
    const proven = appShell([{ ...pageHeader("src/pages/app/TeamPage.tsx:14:7"), tokens }]);
    expect(pageTargets({ "/app/team": proven })["/app/team"]!.tokens).toEqual(tokens);
    expect(pageTargets({ "/app/team": team() })["/app/team"]!.tokens).toBeUndefined();
  });

  it("nearestPages: a one-screen prompt compares its page with the nearest routes first", () => {
    const pages = ["/", "/about", "/app", "/app/projects", "/app/settings", "/blog"].map((path) => ({ path }));
    expect(nearestPages(pages, "/app/team", 2).map((p) => p.path)).toEqual(["/app", "/app/projects"]);
    expect(nearestPages(pages, "/", 2).map((p) => p.path)).toEqual(["/about", "/app"]);
    expect(nearestPages(pages, "/about", 9).map((p) => p.path)).not.toContain("/about");
  });

  it("a page that didn't answer has no target, and isn't compared with", () => {
    const t = pageTargets({ "/invoices": invoices(), "/broken": undefined, "/empty": [] });
    expect(t["/broken"]).toBeUndefined();
    expect(t["/empty"]).toBeUndefined();
    expect(t["/invoices"]).toMatchObject({ file: "src/billing/InvoicesPage.tsx" });
  });

  it("refreshTarget finds the same layer again after an earlier edit moved its line", () => {
    const before = pageTargets({ "/invoices": invoices(), "/customers": customers() })["/customers"]!;
    // The first edit added three lines above <main> in App.tsx.
    const after = refreshTarget(before, shell([header()], 43));
    expect(after).toMatchObject({ src: "src/App.tsx:45:7", file: "src/App.tsx", key: before.key });
    // The page no longer has it (or didn't answer): the planned target is kept.
    expect(refreshTarget(before, [node("src/Other.tsx:1:1", "Other", "div")])).toBe(before);
    expect(refreshTarget(before, undefined)).toBe(before);
  });
});

describe("what the bar and the canvas say (#1358)", () => {
  const page = (title: string, status: RunPage["status"], extra: Partial<RunPage> = {}): RunPage => ({ path: title, title, screens: [`s-${title}`], status, ...extra });

  it("landedText says what changed, and whether it is on system", () => {
    expect(landedText([page("/a", "done", { off: 0 }), page("/b", "done", { off: 0 })])).toBe("Changed 2 screens · on system");
    expect(landedText([page("/a", "done", { off: 2 }), page("/b", "done", { off: 1 })])).toBe("Changed 2 screens · 3 off-system");
    expect(landedText([page("/a", "done", { off: 0 })])).toBe("Changed 1 screen · on system");
    // The check didn't run: it says nothing about the system.
    expect(landedText([page("/a", "done")])).toBe("Changed 1 screen");
    expect(landedText([page("/a", "done", { off: 0 }), page("/b", "failed", { note: "boom" }), page("/c", "skipped")])).toBe("Changed 1 of 3 screens · on system · 1 screen failed · 1 cancelled");
    expect(landedText([page("/a", "failed", { note: "The agent failed" })])).toBe("No screen changed · /a: The agent failed");
    expect(landedText([page("/a", "skipped")])).toBe("Cancelled before any screen changed");
  });

  it("runningText names the screen and the current step", () => {
    expect(runningText([page("/a", "done"), page("/b", "running", { note: "Changed src/B.tsx" })])).toBe("2 of 2 · /b · Changed src/B.tsx");
    expect(runningText([page("/a", "running")])).toBe("/a");
    expect(runningText([page("/a", "waiting")])).toBe("Starting…");
  });

  it("workingScreens: the step under every canvas screen of the page being edited, and no other", () => {
    const pages = [page("/a", "done"), { ...page("/b", "running", { note: "Reading B.tsx" }), screens: ["s2", "s5"] }, page("/c", "waiting")];
    expect(workingScreens(pages)).toEqual({ s2: "Reading B.tsx", s5: "Reading B.tsx" });
    expect(workingScreens(null)).toEqual({});
  });
});

describe("OmnibarBar: the resting bar (#1358)", () => {
  const session = targetChips({ session: "Invoice polish" });
  const onScreen = targetChips({ session: "Invoice polish", screen: "/invoices" });
  const handlers = () => ({ onOpen: vi.fn(), onCancel: vi.fn(), onDismiss: vi.fn(), onViewChanges: vi.fn() });

  it("at rest: the target chip, the placeholder and the ⌘K hint; a click opens the omnibar", () => {
    const h = handlers();
    const { rerender } = render(<OmnibarBar chips={session} bar={{ state: "rest" }} mac {...h} />);
    const bar = screen.getByTestId("omnibar-rest");
    expect(bar.getAttribute("data-state")).toBe("rest");
    expect(bar.getAttribute("data-level")).toBe("session");
    expect(bar.className).not.toContain("ip-spark");
    expect(screen.getByTestId("omnibar-rest-chip").textContent).toBe("Invoice polish");
    expect(screen.getByTestId("omnibar-rest-text").textContent).toBe("Describe a new screen, or a change to every screen…");
    expect(bar.querySelector("kbd")?.textContent).toBe("⌘K");
    // You type in the bar itself; its ⌘K key cap opens the full omnibar.
    expect(screen.getByRole("textbox", { name: "Ask about Invoice polish" })).toBeTruthy();
    fireEvent.click(screen.getByTestId("omnibar-rest-open"));
    expect(h.onOpen).toHaveBeenCalledTimes(1);
    // With one screen selected the target is that screen.
    rerender(<OmnibarBar chips={onScreen} bar={{ state: "rest" }} {...h} />);
    expect(screen.getByTestId("omnibar-rest").getAttribute("data-level")).toBe("screen");
    expect(screen.getByTestId("omnibar-rest-chip").textContent).toBe("/invoices");
    expect(screen.getByTestId("omnibar-rest-text").textContent).toBe("Describe a change to /invoices…");
    expect(screen.getByTestId("omnibar-rest").querySelector("kbd")?.textContent).toBe("Ctrl+K");
  });

  it("typing in the bar opens the dock's Ask tray above it; Enter asks, Shift+Enter asks for options, Esc folds it", async () => {
    const onAsk = vi.fn();
    render(
      <div className="ip-dock" data-testid="dock">
        <div className="ip-dockbar">
          <OmnibarBar chips={session} bar={{ state: "rest" }} {...handlers()} onAsk={onAsk} askBlocked={() => null} />
        </div>
      </div>,
    );
    const field = screen.getByTestId("omnibar-rest-input") as HTMLInputElement;
    act(() => field.focus());
    expect(screen.getByTestId("dock").hasAttribute("data-open")).toBe(true);
    await waitFor(() => expect(screen.getByTestId("dock-ask").hidden).toBe(false));
    fireEvent.change(field, { target: { value: "Make the header darker" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onAsk).toHaveBeenLastCalledWith({ text: "Make the header darker", level: "session", options: 1 });
    expect(field.value).toBe("");
    act(() => field.focus());
    fireEvent.change(field, { target: { value: "Try a denser table" } });
    fireEvent.keyDown(field, { key: "Enter", shiftKey: true });
    expect(onAsk).toHaveBeenLastCalledWith({ text: "Try a denser table", level: "session", options: 3 });
    act(() => field.focus());
    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.getByTestId("dock").hasAttribute("data-open")).toBe(false);
  });

  it("running: the comet on the bar; the live mark, the current step, the time and Cancel on the run strip above it; typing still opens the omnibar", () => {
    const h = handlers();
    render(
      <div className="ip-dock" data-testid="dock">
        <div className="ip-dockbar">
          <OmnibarBar chips={session} bar={{ state: "running", text: "1 of 2 · /invoices · Reading InvoicesPage.tsx", canCancel: true, queued: 1 }} {...h} />
        </div>
      </div>,
    );
    const bar = screen.getByTestId("omnibar-rest");
    expect(bar.className).toContain("ip-spark");
    expect(screen.getByTestId("omnibar-rest-text").textContent).toBe("Queue the next change…");
    // The strip is the dock's own child (above the bar), not inside the bar.
    const strip = screen.getByTestId("omnibar-rest-strip");
    expect(strip.parentElement).toBe(screen.getByTestId("dock"));
    expect(strip.querySelector(".ip-live")?.getAttribute("data-state")).toBe("busy");
    expect(screen.getByTestId("omnibar-rest-step").textContent).toBe("1 of 2 · /invoices · Reading InvoicesPage.tsx");
    expect(strip.textContent).toMatch(/\d+\.\ds/);
    expect(screen.getByRole("status").textContent).toBe("1 of 2 · /invoices · Reading InvoicesPage.tsx");
    expect(screen.getByTestId("omnibar-rest-queued").textContent).toBe("1 queued");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(h.onCancel).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("omnibar-rest-open"));
    expect(h.onOpen).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("omnibar-rest-view")).toBeNull();
  });

  it("landed: what changed, View changes, and no spark", () => {
    const h = handlers();
    const { rerender } = render(<OmnibarBar chips={session} bar={{ state: "landed", text: "Changed 2 screens · on system", ok: true, canView: true }} {...h} />);
    expect(screen.getByTestId("omnibar-rest").className).not.toContain("ip-spark");
    expect(screen.getByTestId("omnibar-rest-text").textContent).toBe("Changed 2 screens · on system");
    fireEvent.click(screen.getByRole("button", { name: "View changes" }));
    expect(h.onViewChanges).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Clear this message" }));
    expect(h.onDismiss).toHaveBeenCalledTimes(1);
    // Nothing to show (a new screen, a failure): no View changes.
    rerender(<OmnibarBar chips={session} bar={{ state: "landed", text: "No screen changed", ok: false, canView: false }} {...h} />);
    expect(screen.queryByRole("button", { name: "View changes" })).toBeNull();
  });
});

describe("SessionPlanSheet: the plan list (#1358)", () => {
  const target = (file: string) => ({ src: `${file}:1:1`, component: "X", file, key: file });
  const pages: PlannedPage[] = [
    { path: "/invoices", route: "/invoices", title: "/invoices", screens: ["a", "c"], view: { width: 1280, height: 800 }, target: target("src/billing/InvoicesPage.tsx") },
    { path: "/customers", route: "/customers", title: "Customers", screens: ["b"], view: { width: 1280, height: 800 }, target: target("src/App.tsx") },
    { path: "/settings", route: "/settings", title: "/settings", screens: ["d"], view: { width: 1280, height: 800 }, target: null, sameAs: "Customers" },
    { path: "/broken", route: "/broken", title: "/broken", screens: ["e"], view: { width: 1280, height: 800 }, target: null },
  ];

  it("lists each screen ticked, with the file found; unticking narrows what Run sends", () => {
    const onRun = vi.fn();
    render(<SessionPlanSheet prompt="make it calmer" pages={pages} scanning={false} onRun={onRun} onCancel={vi.fn()} />);
    const sheet = within(screen.getByTestId("session-plan"));
    expect(sheet.getByTestId("plan-prompt").textContent).toBe('"make it calmer"');
    const rows = sheet.getAllByTestId("plan-row");
    expect(rows.map((r) => r.getAttribute("data-state"))).toEqual(["found", "found", "same", "missing"]);
    expect(rows.map((r) => within(r).getByTestId("plan-file").textContent)).toEqual([
      "src/billing/InvoicesPage.tsx",
      "src/App.tsx",
      "The same code as Customers: it changes with it",
      "Its file wasn't found: open the screen and ask there",
    ]);
    const boxes = sheet.getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes.map((b) => [b.checked, b.disabled])).toEqual([[true, false], [true, false], [false, true], [false, true]]);
    expect(rows[0]!.textContent).toContain("2 screens");
    expect(sheet.getByTestId("plan-run").textContent).toBe("Run on 2 screens");
    fireEvent.click(boxes[0]!);
    expect(sheet.getByTestId("plan-run").textContent).toBe("Run on 1 screen");
    fireEvent.click(sheet.getByTestId("plan-run"));
    expect(onRun).toHaveBeenCalledWith(["/customers"]);
  });

  it("can't run while the files are being found, or with every screen unticked", () => {
    const onRun = vi.fn();
    const looking = pages.slice(0, 2).map(({ target: _t, ...p }) => p);
    const { rerender } = render(<SessionPlanSheet prompt="x" pages={looking} scanning onRun={onRun} onCancel={vi.fn()} />);
    expect((screen.getByTestId("plan-run") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("plan-run").textContent).toBe("Finding the files…");
    expect(screen.getAllByTestId("plan-file").map((f) => f.textContent)).toEqual(["Looking for its file…", "Looking for its file…"]);
    rerender(<SessionPlanSheet prompt="x" pages={pages.slice(0, 1)} scanning={false} onRun={onRun} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole("checkbox"));
    expect((screen.getByTestId("plan-run") as HTMLButtonElement).disabled).toBe(true);
    expect(onRun).not.toHaveBeenCalled();
  });

  it("Make a new screen instead is offered when the agent can write one; Cancel closes; a queued plan says so", () => {
    const onNewScreen = vi.fn();
    const onCancel = vi.fn();
    const { rerender } = render(<SessionPlanSheet prompt="Billing overview" pages={[]} scanning={false} canNewScreen onRun={vi.fn()} onNewScreen={onNewScreen} onCancel={onCancel} />);
    expect(screen.getByTestId("session-plan").textContent).toContain("No screens to change yet");
    fireEvent.click(screen.getByRole("button", { name: "Make a new screen instead" }));
    expect(onNewScreen).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    rerender(<SessionPlanSheet prompt="x" pages={pages.slice(0, 2)} scanning={false} queued onRun={vi.fn()} onCancel={onCancel} />);
    expect(screen.queryByRole("button", { name: "Make a new screen instead" })).toBeNull();
    expect(screen.getByTestId("plan-run").textContent).toBe("Queue for 2 screens");
  });
});
