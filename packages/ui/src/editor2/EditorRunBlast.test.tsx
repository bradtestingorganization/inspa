// The blast radius of an agent's run (P0-8 on the approval card), in a real Editor under jsdom: three live screens
// report the srcs on their page (`inspa:page-srcs`); StatusPill renders on two of them. A held step that changes
// StatusPill.tsx shows "Changes 2 screens" with those two screens' snapshot tiles; one whose file renders on one screen
// only shows no strip, and no strip names a file.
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
  // jsdom has no Web Animations.
  const proto = Element.prototype as unknown as Record<string, unknown>;
  if (!proto.getAnimations) proto.getAnimations = () => [];
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const send = (win: Window, data: unknown) => window.dispatchEvent(new MessageEvent("message", { data, origin: ORIGIN, source: win }));

const heldRun = (files: string[]): Run => ({
  id: "r1",
  prompt: "make the pill warmer",
  state: "running",
  by: "solo",
  agent: "fake",
  at: 1,
  needs: { kind: "approval", id: "r1", reasons: ["behaviour"], files },
});

async function mount(runs: Run[], reporting: readonly string[] = ["inv", "over", "cust"]) {
  const snapshots = createFakeSnapshotSource();
  const view = createViewStore({ reducedMotion: true, placed: true, camera: { x: 0, y: 0, zoom: 1 } });
  const doc = createDocStore({ frames: FRAMES, loaded: true });
  const session = createSessionStore({ app: { state: "running", url: ORIGIN } });
  const store = createRunsStore({ runs });
  const wins: Record<string, Window> = {};
  render(
    <Editor session={session} doc={doc} view={view} snapshots={snapshots} runs={{ store, commands: { cancel: vi.fn(), approve: vi.fn(), skip: vi.fn() } }} />,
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
  return { view, wins };
}

const titles = (el: HTMLElement) =>
  within(el)
    .getAllByTestId("run-blast-screen")
    .map((t) => t.getAttribute("title"));

describe("a run's blast radius (#918, P0-8)", () => {
  it("a held step shows the two screens StatusPill is on, with snapshots and no file names", async () => {
    const { view } = await mount([heldRun(["src/components/StatusPill.tsx"])]);
    const card = await screen.findByTestId("run-approval");
    const strip = within(card).getByTestId("run-blast");
    expect(titles(strip)).toEqual(["Invoices", "Overdue"]);
    expect(within(strip).getAllByTestId("run-blast-thumb")).toHaveLength(2);
    expect(within(card).getByTestId("run-blast-changes").textContent).toBe("Changes 2 screens");
    expect(strip.textContent).not.toMatch(/\.tsx|src\//);
    // A tile flies the camera there and selects nothing: the card stays.
    const before = view.getState().camera;
    fireEvent.click(within(strip).getAllByTestId("run-blast-screen")[1]!);
    expect(view.getState().selected).toBeFalsy();
    expect(view.getState().camera).not.toEqual(before);
    expect(screen.getByTestId("run-approval")).toBeTruthy();
  });

  it("a file on one screen only shows no strip; a second screen's report brings it", async () => {
    const { wins } = await mount([heldRun(["src/billing/InvoiceTable.tsx"])]);
    const card = await screen.findByTestId("run-approval");
    expect(within(card).queryByTestId("run-blast")).toBeNull();
    // The Customers screen now renders the table too (its page reported again).
    await act(async () => send(wins.cust!, { type: "inspa:page-srcs", version: 1, url: `${ORIGIN}/customers`, srcs: [HEADER, TABLE] }));
    expect(titles(within(card).getByTestId("run-blast"))).toEqual(["Invoices", "Customers"]);
  });
});
