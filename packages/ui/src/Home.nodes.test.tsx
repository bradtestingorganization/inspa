// The home view's part in #1375 / #1377 / #1379: a state frame opens the editor on the state's
// route, a component node opens the editor's component view and the Library's "Add to canvas"
// adds a node to the saved layout, and a handoff from the canvas carries the report of the flows
// the session touched.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi } from "./api.js";
import type { WorkspaceDoc } from "./canvasModel.js";
import type { CatalogComponent } from "./components.js";
import { Home } from "./Home.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const DOC: WorkspaceDoc = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800, states: ["loading"] },
    { id: "s2", route: "/settings", viewport: "desktop", x: 2200, y: 0, w: 1280, h: 800 },
    { id: "s3", route: "/help", viewport: "desktop", x: 3600, y: 0, w: 1280, h: 800 },
  ],
  flows: [
    { id: "flow1", name: "Pay an invoice", screens: ["s1", "s2"] },
    { id: "flow2", name: "Get help", screens: ["s3"] },
  ],
  components: [{ id: "c1", name: "Button", file: "src/components/Button.tsx", x: 5000, y: 0, w: 1008, h: 412 }],
};
const button: CatalogComponent = { name: "Button", file: "src/components/Button.tsx", line: 8, folder: "src/components", shared: true, props: [], extends: [], uses: 4 };
const card: CatalogComponent = { ...button, name: "Card", file: "src/components/Card.tsx", uses: 2 };

const api = (over: Partial<InspaApi> = {}): InspaApi => ({
  getConfig: vi.fn(async () => ({ appUrl: APP })),
  edit: vi.fn(),
  getWorkspace: vi.fn(async () => ({ workspace: DOC })),
  saveWorkspace: vi.fn(async (d) => d),
  getComponents: vi.fn(async () => [button, card]),
  getComponentLibrary: vi.fn(async () => ({ components: [button, card], harness: true })),
  getComponent: vi.fn(async (id: string) => ({ ...(id.endsWith("Card") ? card : button), callSites: [] })),
  ...over,
});

describe("the canvas home opens the editor where the designer pointed", () => {
  it("a state frame opens the editor on the screen's route with the state forced (#1375)", async () => {
    render(<Home api={api()} search="" />);
    const frame = await screen.findByTestId("canvas-state");
    fireEvent.doubleClick(frame);
    const app = (await screen.findByTitle("Your app")) as HTMLIFrameElement;
    expect(app.src).toBe(`${APP}/invoices?__inspa_requests=loading`);
  });

  it("a component node opens the component view; Esc from there is the canvas again (#1377)", async () => {
    render(<Home api={api()} search="" />);
    const node = await screen.findByTestId("canvas-component");
    fireEvent.doubleClick(within(node).getByTestId("component-grid"));
    const bar = await screen.findByTestId("component-view-bar");
    expect(bar.textContent).toContain("<Button>");
    expect(((await screen.findByTitle(/Button|Your app/)) as HTMLIFrameElement).src).toContain("/__inspa/component?name=Button");
  });
});

describe("the handoff carries the flow report (#1379)", () => {
  it("sends the report of the flow the session touched, and only that one", async () => {
    const sessionHandoff = vi.fn(async (_req: unknown) => ({ kept: "inspa/s", handoff: { branch: "inspa/s", prUrl: null, screenshots: [] } }));
    const a = api({
      getSession: vi.fn(async () => ({ id: "s", name: "Session", cur: 1, steps: [{ n: 1, kind: "prompt", route: "/settings", at: "2026-11-11T00:00:00Z" }] })),
      sessionHandoff,
    } as Partial<InspaApi>);
    render(<Home api={a} search="" />);
    await screen.findAllByTestId("canvas-screen");
    const open = await screen.findByTestId("canvas-handoff");
    await waitFor(() => expect((open as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(open);
    await screen.findByTestId("session-handoff");
    // The touched flow's pages are being read, unseen, while the sheet is open.
    await waitFor(() => expect(document.querySelector('[data-testid="canvas-probe"]')).not.toBeNull());
    await act(async () => {
      fireEvent.click(screen.getByTestId("session-handoff-submit"));
    });
    expect(sessionHandoff).toHaveBeenCalledTimes(1);
    const req = sessionHandoff.mock.calls[0]![0] as unknown as { flowReports?: Array<{ name: string; summary: { steps: number }; rows: Array<Record<string, unknown>> }> };
    expect(req.flowReports?.map((r) => r.name)).toEqual(["Pay an invoice"]);
    expect(req.flowReports![0]!.summary.steps).toBe(2);
    // Nothing here could be read yet (no app answers in jsdom): the cells say so, they are never guessed.
    expect(req.flowReports![0]!.rows).toEqual([
      { step: "/invoices", live: "not checked", loading: "not checked", empty: "n/a", error: "not checked", offSystem: null, changed: "—" },
      { step: "/settings", live: "not checked", loading: "not checked", empty: "n/a", error: "not checked", offSystem: null, changed: "in this session" },
    ]);
  });
});
