import { act, cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BlastRadius, PlanBlastRadius } from "./BlastRadiusStrip.js";
import { EditPlanSheet } from "./EditPlanSheet.js";
import type { Screen } from "./canvasModel.js";
import { useCanvasScreenSrcs } from "./canvasScreenSrcs.js";
import { PROTOCOL_VERSION, type EditSelection } from "./protocol.js";
import { createScreenSrcsStore, ScreenSrcsScope, type ScreenSrcsStore } from "./stores/screenSrcs.js";

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

const HEADER = "src/layout/PageHeader.tsx";
const PILL = "src/components/StatusPill.tsx";

/** Four screens: PageHeader on all of them, StatusPill on Invoices only. */
function seeded(): ScreenSrcsStore {
  const store = createScreenSrcsStore();
  const s = store.getState();
  s.setScreens([
    { id: "s1", title: "Invoices", shot: "http://x/api/canvas/shot?route=%2Finvoices&v=s-0" },
    { id: "s2", title: "Dashboard", shot: null },
    { id: "s3", title: "Customers", shot: null },
    { id: "s4", title: "Settings", shot: null },
  ]);
  s.setSrcs("s1", [`${HEADER}:12:5`, `${PILL}:16:10`]);
  s.setSrcs("s2", [`${HEADER}:12:5`]);
  s.setSrcs("s3", [`${HEADER}:12:5`]);
  s.setSrcs("s4", [`${HEADER}:12:5`]);
  s.setCurrent("s1");
  return store;
}

const header = (scope: "instance" | "component"): EditSelection =>
  scope === "component"
    ? ({ src: `${HEADER}:12:5`, usage: "src/billing/InvoicesPage.tsx:27:7", scope, tag: "header", component: "PageHeader", label: "", source: null } as EditSelection)
    : ({ src: "src/billing/InvoicesPage.tsx:27:7", usage: "src/billing/InvoicesPage.tsx:27:7", scope, definition: `${HEADER}:12:5`, tag: "header", component: "PageHeader", label: "", source: null } as EditSelection);

const pill: EditSelection = { src: `${PILL}:16:10`, usage: "src/billing/InvoiceTable.tsx:32:15", scope: "component", tag: "span", component: "StatusPill", label: "", source: null } as EditSelection;

const inScope = (store: ScreenSrcsStore, ui: ReactNode) => render(<ScreenSrcsScope store={store}>{ui}</ScreenSrcsScope>);

describe("BlastRadius (#233)", () => {
  it("a shared component at Component scope: Changes 4 screens, a thumbnail and a plain name each", () => {
    inScope(seeded(), <BlastRadius target={header("component")} />);
    const strip = screen.getByTestId("blast-radius");
    expect(within(strip).getByRole("heading").textContent).toBe("Changes 4 screens");
    const items = within(strip).getAllByTestId("blast-screen");
    expect(items.map((i) => i.getAttribute("data-screen"))).toEqual(["s1", "s2", "s3", "s4"]);
    expect(items.map((i) => i.querySelector("figcaption")?.textContent)).toEqual(["Invoices", "Dashboard", "Customers", "Settings"]);
    // The screen's shot (CanvasShot) where the canvas has one; never a file path.
    expect(items[0]!.querySelector("img")?.getAttribute("src")).toContain("/api/canvas/shot");
    expect(items[1]!.querySelector("img")).toBeNull();
    expect(strip.textContent).not.toMatch(/\.tsx|src\//);
  });

  it("clicking a thumbnail focuses that screen; the current one does nothing", () => {
    const store = seeded();
    const focus = vi.fn();
    store.getState().setFocus(focus);
    inScope(store, <BlastRadius target={header("component")} />);
    fireEvent.click(screen.getByRole("button", { name: "Focus Settings" }));
    expect(focus).toHaveBeenCalledWith("s4");
    fireEvent.click(screen.getByRole("button", { name: "Invoices (this screen)" }));
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it("hidden when only the current screen is affected, with no selection, or outside the canvas", () => {
    const store = seeded();
    const { rerender } = inScope(store, <BlastRadius target={pill} />);
    expect(screen.queryByTestId("blast-radius")).toBeNull();
    // The instance's call site is on Invoices only.
    rerender(<ScreenSrcsScope store={store}><BlastRadius target={header("instance")} /></ScreenSrcsScope>);
    expect(screen.queryByTestId("blast-radius")).toBeNull();
    rerender(<ScreenSrcsScope store={store}><BlastRadius target={null} /></ScreenSrcsScope>);
    expect(screen.queryByTestId("blast-radius")).toBeNull();
    cleanup();
    render(<BlastRadius target={header("component")} />);
    expect(screen.queryByTestId("blast-radius")).toBeNull();
  });

  it("follows a screen's new page (a hot reload): the strip updates", () => {
    const store = seeded();
    inScope(store, <BlastRadius target={pill} />);
    expect(screen.queryByTestId("blast-radius")).toBeNull();
    act(() => store.getState().setSrcs("s3", [`${HEADER}:12:5`, `${PILL}:16:10`]));
    expect(screen.getByTestId("blast-radius").getAttribute("data-count")).toBe("2");
  });
});

describe("PlanBlastRadius (#233 part 2: the agent's plan)", () => {
  const plan = (files: string[]) => ({ steps: ["Give it a new background"], files, components: [], tokens: [], questions: [] });

  it("in the plan sheet: the screens any of its files render on, view only, with nothing to click", () => {
    const store = seeded();
    const focus = vi.fn();
    store.getState().setFocus(focus);
    inScope(
      store,
      <EditPlanSheet prompt="make it premium" plan={plan(["src/billing/InvoiceTable.tsx", HEADER])} n={1} maxOptions={3} onRun={() => {}} onCancel={() => {}} />,
    );
    const strip = within(screen.getByTestId("edit-plan")).getByTestId("plan-blast-radius");
    expect(within(strip).getByRole("heading").textContent).toBe("Changes 4 screens");
    const items = within(strip).getAllByTestId("blast-screen");
    expect(items.map((i) => i.querySelector("figcaption")?.textContent)).toEqual(["Invoices", "Dashboard", "Customers", "Settings"]);
    expect(items[0]!.hasAttribute("data-current")).toBe(true);
    // Focusing another screen would open a new editor there and drop this plan: no buttons in the strip.
    expect(within(strip).queryAllByRole("button")).toEqual([]);
    expect(strip.textContent).not.toMatch(/\.tsx|src\//);
    // The plan's own controls are still there.
    expect(screen.getByTestId("edit-plan-run")).toBeTruthy();
  });

  it("hidden when the plan's files render only on the screen being edited, or outside the canvas", () => {
    const store = seeded();
    inScope(store, <PlanBlastRadius files={["src/billing/InvoiceTable.tsx", PILL]} />);
    expect(screen.queryByTestId("plan-blast-radius")).toBeNull();
    cleanup();
    render(<EditPlanSheet prompt="x" plan={plan([HEADER])} n={1} maxOptions={1} onRun={() => {}} onCancel={() => {}} />);
    expect(screen.getByTestId("edit-plan")).toBeTruthy();
    expect(screen.queryByTestId("plan-blast-radius")).toBeNull();
  });

  it("on a big canvas: two rows of thumbnails, the rest named on one line (Run plan stays in reach)", () => {
    const store = seeded();
    const s = store.getState();
    s.setScreens([...s.screens, { id: "s5", title: "Reports", shot: null }, { id: "s6", title: "Team", shot: null }]);
    s.setSrcs("s5", [`${HEADER}:12:5`]);
    s.setSrcs("s6", [`${HEADER}:12:5`]);
    inScope(store, <PlanBlastRadius files={[HEADER]} />);
    const strip = screen.getByTestId("plan-blast-radius");
    expect(within(strip).getByRole("heading").textContent).toBe("Changes 6 screens");
    expect(within(strip).getAllByTestId("blast-screen")).toHaveLength(4);
    expect(within(strip).getByTestId("blast-more").textContent).toBe("And 2 more: Reports, Team");
    // The Design panel's strip (a scrolling panel) shows them all.
    cleanup();
    inScope(store, <BlastRadius target={header("component")} />);
    expect(screen.getAllByTestId("blast-screen")).toHaveLength(6);
    expect(screen.queryByTestId("blast-more")).toBeNull();
  });

  it("follows the screens' pages while the plan is open", () => {
    const store = seeded();
    inScope(store, <PlanBlastRadius files={[PILL]} />);
    expect(screen.queryByTestId("plan-blast-radius")).toBeNull();
    act(() => store.getState().setSrcs("s2", [`${PILL}:16:10`]));
    expect(screen.getByTestId("plan-blast-radius").getAttribute("data-count")).toBe("2");
  });
});

describe("useCanvasScreenSrcs (#233)", () => {
  const scr = (id: string, route: string): Screen => ({ id, route, viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }) as Screen;

  function frameFor(id: string, frames: Map<string, HTMLIFrameElement>) {
    const el = document.createElement("iframe");
    document.body.appendChild(el);
    frames.set(id, el);
    return el.contentWindow!;
  }

  it("asks every screen but the focused one for its page, keeps each report, names the screens and focuses one", () => {
    const store = createScreenSrcsStore();
    const frames = new Map<string, HTMLIFrameElement>();
    const w1 = frameFor("s1", frames);
    const w2 = frameFor("s2", frames);
    const post1 = vi.spyOn(w1, "postMessage").mockImplementation(() => {});
    const post2 = vi.spyOn(w2, "postMessage").mockImplementation(() => {});
    const focus = vi.fn();
    const screens = [scr("s1", "/invoices"), scr("s2", "/dashboard")];
    renderHook(
      () =>
        useCanvasScreenSrcs({
          screens,
          frames: { current: frames },
          hostedId: "s1",
          title: (s) => s.route,
          shot: (s) => `shot:${s.id}`,
          focus,
        }),
      { wrapper: ({ children }) => <ScreenSrcsScope store={store}>{children}</ScreenSrcsScope> },
    );
    expect(store.getState().screens).toEqual([
      { id: "s1", title: "/invoices", shot: "shot:s1" },
      { id: "s2", title: "/dashboard", shot: "shot:s2" },
    ]);
    expect(store.getState().current).toBe("s1");

    const ready = { type: "inspa:ready", version: PROTOCOL_VERSION, url: "http://app/" };
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: ready, source: w1 }));
      window.dispatchEvent(new MessageEvent("message", { data: ready, source: w2 }));
    });
    // The focused screen's frame is the editor's: its notes are the editor's to send.
    expect(post1).not.toHaveBeenCalled();
    expect(post2).toHaveBeenCalledWith({ type: "inspa:note-markers", version: PROTOCOL_VERSION, notes: [] }, "*");

    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:page-srcs", version: PROTOCOL_VERSION, url: "", srcs: [`${HEADER}:12:5`, 3] }, source: w2 }));
      window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:page-srcs", version: PROTOCOL_VERSION, url: "", srcs: ["x:1:1"] }, source: window }));
    });
    expect(store.getState().srcs).toEqual({ s2: [`${HEADER}:12:5`] });

    act(() => store.getState().focus?.("s2"));
    expect(focus).toHaveBeenCalledWith(screens[1]);
  });
});
