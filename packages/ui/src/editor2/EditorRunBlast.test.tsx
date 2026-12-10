// The blast radius of an agent's run (#918, P0-8 on E11's plan and approval cards and the Run context), in a real
// Editor under jsdom: three live screens report the srcs on their page (`inspa:page-srcs`); StatusPill renders on two
// of them. A Plan first run whose plan names StatusPill.tsx shows "Changes 2 screens" with those two screens' snapshot
// tiles, on its card and in the run inspector; a held step (approval) does the same from its files. A plan whose file
// renders on one screen only shows nothing, and no strip names a file.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createDocStore, createFakeSnapshotSource, createRunsStore, createSessionStore, createViewStore, Editor, type Frame, type Run } from "@inspa/editor";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ORIGIN = "http://localhost:5173";
const frame = (id: string, name: string, route: string, x: number): Frame => ({ id, name, route, x, y: 50, w: 400, h: 300, src: `${ORIGIN}${route}` });
const FRAMES = [frame("inv", "Invoices", "/invoices", 20), frame("over", "Overdue", "/invoices/overdue", 460), frame("cust", "Customers", "/customers", 900)];
const PILL = "src/components/StatusPill.tsx:3:10";
const HEADER = "src/layout/PageHeader.tsx:5:3";
const TABLE = "src/billing/InvoiceTable.tsx:12:7";
const SRCS: Record<string, string[]> = { inv: [PILL, HEADER, TABLE], over: [PILL, HEADER], cust: [HEADER] };

beforeEach(() => {
  vi.stubGlobal("CSS", undefined);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1440);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(900);
  // jsdom has no Web Animations: the stack line's morph into its card asks for them.
  const proto = Element.prototype as unknown as Record<string, unknown>;
  if (!proto.getAnimations) proto.getAnimations = () => [];
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const send = (win: Window, data: unknown) => window.dispatchEvent(new MessageEvent("message", { data, origin: ORIGIN, source: win }));

const plan = (files: string[]): Run["plan"] => ({ steps: ["Give StatusPill a new background"], files, components: ["StatusPill"], tokens: [], questions: [] });
const planRun = (files: string[]): Run => ({ id: "r1", prompt: "make the pill warmer", state: "queued", by: "solo", agent: "fake", at: 1, plan: plan(files) });

async function mount(runs: Run[], reporting: readonly string[] = ["inv", "over", "cust"]) {
  const snapshots = createFakeSnapshotSource();
  const view = createViewStore({ reducedMotion: true, placed: true, camera: { x: 0, y: 0, zoom: 1 } });
  const doc = createDocStore({ frames: FRAMES, loaded: true });
  const session = createSessionStore({ app: { state: "running", url: ORIGIN } });
  const store = createRunsStore({ runs });
  const wins: Record<string, Window> = {};
  render(
    <Editor
      session={session}
      doc={doc}
      view={view}
      snapshots={snapshots}
      runs={{ store, commands: { runPlan: vi.fn(), cancel: vi.fn(), approve: vi.fn(), skip: vi.fn() } }}
    />,
  );
  for (const f of FRAMES) {
    const win = document.querySelector<HTMLIFrameElement>(`[data-frame="${f.id}"] iframe`)!.contentWindow!;
    wins[f.id] = win;
    vi.spyOn(win, "postMessage").mockImplementation((msg: unknown) => {
      const m = msg as { type: string; requestId: string };
      if (m.type === "inspa:get-boxes")
        queueMicrotask(() =>
          send(win, { type: "inspa:boxes", version: 1, requestId: m.requestId, scrollX: 0, scrollY: 0, width: 400, height: 300, boxes: [] }),
        );
      if (m.type === "inspa:note-markers" && reporting.includes(f.id))
        queueMicrotask(() => send(win, { type: "inspa:page-srcs", version: 1, url: f.src!, srcs: SRCS[f.id] }));
    });
    await act(async () => send(win, { type: "inspa:ready", version: 1, url: "x" }));
  }
  await act(async () => new Promise((r) => setTimeout(r, 0)));
  return { snapshots, view, store, wins };
}

const titles = (el: HTMLElement) =>
  within(el)
    .getAllByTestId("run-blast-screen")
    .map((t) => t.getAttribute("title"));

describe("a run's blast radius (#918, P0-8)", () => {
  it("Plan first: the card and the Run tab show the two screens StatusPill is on, with snapshots and no file names", async () => {
    const { view, store } = await mount([planRun(["src/components/StatusPill.tsx"])]);
    // The stack line opens into the plan card.
    fireEvent.click(await screen.findByTestId("run-line-open"));
    const card = await screen.findByTestId("run-plan");
    const strip = within(card).getByTestId("run-blast");
    expect(titles(strip)).toEqual(["Invoices", "Overdue"]);
    expect(
      within(strip)
        .getAllByTestId("run-blast-screen")
        .every((t) => t.classList.contains("hit")),
    ).toBe(true);
    expect(within(strip).getAllByTestId("run-blast-thumb")).toHaveLength(2);
    expect(within(card).getByTestId("run-blast-changes").textContent).toBe("Changes 2 screens");
    expect(strip.textContent).not.toMatch(/\.tsx|src\//);
    // A tile flies the camera there and selects nothing: the plan card stays open with its steps.
    const before = view.getState().camera;
    fireEvent.click(within(strip).getAllByTestId("run-blast-screen")[1]!);
    expect(view.getState().selected).toBeFalsy();
    expect(view.getState().camera).not.toEqual(before);
    expect(screen.getByTestId("run-plan")).toBeTruthy();

    // The Run tab (the run inspector) shows the same screens under the plan.
    act(() => store.getState().inspect("r1"));
    const insp = await screen.findByTestId("run-inspector-blast");
    expect(titles(insp)).toEqual(["Invoices", "Overdue"]);
    expect(screen.getByTestId("run-inspector-blast-changes").textContent).toBe("Changes 2 screens");
  });

  it("a held step (approval): its files' screens on the card before it is allowed", async () => {
    const held: Run = {
      id: "r2",
      prompt: "sort overdue first",
      state: "running",
      by: "solo",
      agent: "fake",
      at: 1,
      needs: { kind: "approval", id: "r2", reasons: ["behaviour"], files: ["src/components/StatusPill.tsx", "src/billing/InvoiceTable.tsx"] },
    };
    const { store } = await mount([held]);
    fireEvent.click(await screen.findByTestId("run-line-open"));
    const card = await screen.findByTestId("run-approval");
    expect(titles(within(card).getByTestId("run-blast"))).toEqual(["Invoices", "Overdue"]);
    expect(within(card).getByTestId("run-blast-changes").textContent).toBe("Changes 2 screens");
    act(() => store.getState().inspect("r2"));
    expect(titles(await screen.findByTestId("run-inspector-blast"))).toEqual(["Invoices", "Overdue"]);
  });

  it("a plan whose file renders on one screen only shows no strip; a second screen's report brings it", async () => {
    const { store, wins } = await mount([planRun(["src/billing/InvoiceTable.tsx"])]);
    fireEvent.click(await screen.findByTestId("run-line-open"));
    const card = await screen.findByTestId("run-plan");
    expect(within(card).queryByTestId("run-blast")).toBeNull();
    act(() => store.getState().inspect("r1"));
    await screen.findByTestId("run-inspector");
    expect(screen.queryByTestId("run-inspector-blast")).toBeNull();
    // The Customers screen now renders the table too (its page reported again): the plan changes two screens.
    await act(async () => send(wins.cust!, { type: "inspa:page-srcs", version: 1, url: `${ORIGIN}/customers`, srcs: [HEADER, TABLE] }));
    expect(titles(screen.getByTestId("run-inspector-blast"))).toEqual(["Invoices", "Customers"]);
  });
});
