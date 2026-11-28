// Options stay in the editor (#521): "give me 3 options" from a canvas screen keeps the designer in
// that screen's editor with the board; the canvas only shows an "N options" chip; a pending run
// survives closing and reopening the editor.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi } from "./api.js";
import { defaultDoc } from "./canvasModel.js";
import { Home, optionCount } from "./Home.js";
import { PROTOCOL_VERSION, type SelectMessage } from "./protocol.js";
import type { VariantInfo, VariantsClient } from "./variantsApi.js";

afterEach(cleanup);

const APP = "http://localhost:5173";

const selectMsg: SelectMessage = {
  type: "inspa:select",
  version: PROTOCOL_VERSION,
  src: "src/components/StatusPill.tsx:12:5",
  source: { file: "src/components/StatusPill.tsx", line: 12, column: 5 },
  component: "StatusPill",
  tag: "span",
  props: { status: "paid" },
  rect: { x: 0, y: 0, width: 10, height: 10 },
  label: "<StatusPill> src/components/StatusPill.tsx:12",
  text: "Paid",
};

function variantsFor(slug: string, n: number): VariantInfo[] {
  return Array.from({ length: n }, (_, i) => {
    const l = String.fromCharCode(97 + i);
    return { id: `${slug}-${l}`, letter: l, branch: `inspa/${slug}-${l}`, url: `http://localhost:${5180 + i}/` };
  });
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((ok) => (resolve = ok));
  return { promise, resolve };
}

const api = (): InspaApi => ({
  getConfig: vi.fn(async () => ({ appUrl: APP })),
  edit: vi.fn(),
  getWorkspace: vi.fn(async () => ({ workspace: defaultDoc() })),
  saveWorkspace: vi.fn(async (d) => d),
});

async function openScreenAndAskForOptions(client: VariantsClient) {
  render(<Home api={api()} variantsClient={client} search="" />);
  const screens = await screen.findAllByTestId("canvas-screen");
  fireEvent.doubleClick(screens[0]!);
  await screen.findByTitle("Your app");
  await act(async () => {});
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data: selectMsg, origin: APP }));
  });
  fireEvent.change(screen.getByLabelText("Describe the change"), { target: { value: "Dense pill, give me 3 options" } });
  fireEvent.click(screen.getByRole("button", { name: "Create 3" }));
}

describe("options stay in the editor (#521)", () => {
  it("counts a screen's options for the canvas chip", () => {
    expect(optionCount(undefined)).toBe(0);
    expect(optionCount({ kind: "none" })).toBe(0);
    expect(optionCount({ kind: "pending", branches: ["a", "b", "c"] })).toBe(3);
    expect(optionCount({ kind: "ready", variants: variantsFor("x", 2), prompt: "x", highlight: null })).toBe(2);
  });

  it("in focus, options are frames above the screen (no board over the editor); a pending run survives closing and reopening the editor", async () => {
    const pending = deferred<VariantInfo[]>();
    const client: VariantsClient = {
      create: vi.fn(() => pending.promise),
      list: vi.fn(async () => []),
      handoff: vi.fn(),
    };
    await openScreenAndAskForOptions(client);

    // Still in the editor, on the live screen: the options generate as frames above it on the canvas.
    await waitFor(() => expect(screen.getAllByTestId("canvas-option")).toHaveLength(3));
    expect(screen.queryByTestId("board-view")).toBeNull();
    expect(screen.getAllByTestId("canvas-option").map((o) => o.dataset.state)).toEqual(["generating", "generating", "generating"]);
    expect(screen.getAllByTestId("canvas-option").every((o) => o.hasAttribute("data-focused"))).toBe(true);
    // Ink v8: the canvas stays under the editor (no longer the canvas home view), with its bars hidden.
    expect(screen.queryByTestId("canvas-home")).toBeNull();
    expect(screen.getByTestId("canvas-under-editor").hasAttribute("data-hosted")).toBe(true);
    expect(client.create).toHaveBeenCalledTimes(1);
    // The board is still one toggle away (compare, full screen).
    expect(screen.getByTestId("board-toggle").textContent).toBe("Options (3)");

    // Back to the canvas while the options are still generating: a chip, and the frames above the screen.
    fireEvent.click(screen.getByRole("button", { name: /back to the canvas/ }));
    expect(await screen.findByTestId("canvas-home")).toBeTruthy();
    expect(screen.queryByTestId("focus-editor")).toBeNull();
    expect(screen.getAllByTestId("canvas-screen")).toHaveLength(1);
    expect(screen.queryByTestId("canvas-variant")).toBeNull();
    expect(screen.getByTestId("canvas-options-chip").textContent).toBe("3 options");

    // The run finishes while the editor is closed.
    await act(async () => pending.resolve(variantsFor("dense-pill", 3)));
    expect(screen.getByTestId("canvas-options-chip").textContent).toBe("3 options");
    expect(screen.getAllByTestId("canvas-screen")).toHaveLength(1);
    await waitFor(() => expect(screen.getAllByTestId("canvas-option").map((o) => o.dataset.state)).toEqual(["ready", "ready", "ready"]));

    // The chip opens the editor on the screen, its ready options above it.
    fireEvent.click(screen.getByTestId("canvas-options-chip"));
    await waitFor(() => expect(screen.queryByTestId("canvas-home")).toBeNull());
    expect(screen.queryByTestId("board-view")).toBeNull();
    expect(screen.getByTestId("canvas-under-editor").hasAttribute("data-hosted")).toBe(true);
    expect(screen.getAllByTestId("canvas-option-pick").map((b) => b.textContent)).toEqual(["Pick A", "Pick B", "Pick C"]);
    expect(client.create).toHaveBeenCalledTimes(1);
  });
});

describe("first run (#1374)", () => {
  const routes = ["/dashboard", "/invoices", "/invoices/:id", "/settings"].map((path) => ({ path, label: path, dynamic: path.includes(":"), source: "router" as const, file: "src/App.tsx", line: 1 }));
  const withRoutes = (over: Partial<InspaApi>): InspaApi => ({ ...api(), getRoutes: vi.fn(async () => ({ router: "react-router" as const, routes })), ...over });

  it("a project with no saved canvas is laid out from its routes, saved, and says so; the changed page gets a dot", async () => {
    const steps = [
      { n: 1, kind: "prompt", route: "/invoices", at: "2026-11-11T00:00:00Z" },
      { n: 2, kind: "prompt", route: "/settings", at: "2026-11-11T00:00:01Z" },
    ];
    const a = withRoutes({
      getWorkspace: vi.fn(async () => ({ workspace: defaultDoc(), fresh: true as const })),
      getSession: vi.fn(async () => ({ id: "s", name: "Session", cur: 1, steps })),
    });
    render(<Home api={a} search="" />);
    await waitFor(() => expect(screen.getAllByTestId("canvas-screen").map((s) => s.dataset.route)).toEqual(["/dashboard", "/invoices", "/settings"]));
    expect(screen.getAllByTestId("canvas-section").map((s) => s.dataset.name)).toEqual(["Dashboard", "Invoices", "Settings"]);
    expect(screen.getByTestId("canvas-first-run").textContent).toContain("Laid out 3 screens in 3 sections from your routes.");
    expect(screen.getAllByTestId("outline-needs-example").map((r) => r.dataset.route)).toEqual(["/invoices/:id"]);
    await waitFor(() => expect(a.saveWorkspace).toHaveBeenCalledWith(expect.objectContaining({ screens: expect.arrayContaining([expect.objectContaining({ route: "/settings" })]) })));
    // Only the steps the files are at count: /invoices changed, /settings (undone) did not.
    await waitFor(() => expect(screen.getAllByTestId("outline-changed")).toHaveLength(1));
    expect(screen.getByTestId("outline-changed").closest("[data-testid=outline-screen]")!.getAttribute("data-route")).toBe("/invoices");
    // Undo: back to the one screen, and that is saved, so the next start is not a first run.
    fireEvent.click(screen.getByRole("button", { name: "Undo the layout" }));
    expect(screen.getAllByTestId("canvas-screen").map((s) => s.dataset.route)).toEqual(["/"]);
    await waitFor(() => expect(a.saveWorkspace).toHaveBeenLastCalledWith(defaultDoc()));
  });

  it("saves go out one at a time, the latest last: a slow save can never land after a newer one", async () => {
    const first = deferred<void>();
    const sent: number[] = [];
    const a = withRoutes({
      getWorkspace: vi.fn(async () => ({ workspace: defaultDoc(), fresh: true as const })),
      saveWorkspace: vi.fn(async (d) => {
        sent.push(d.screens.length);
        if (sent.length === 1) await first.promise;
        return d;
      }),
    });
    render(<Home api={a} search="" />);
    // The layout's save is in flight (slow)...
    await waitFor(() => expect(sent).toEqual([3]));
    // ...when the designer undoes it and then brings it back: neither is sent while the first is out.
    fireEvent.click(screen.getByRole("button", { name: "Undo the layout" }));
    await act(async () => new Promise((r) => setTimeout(r, 200)));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await act(async () => new Promise((r) => setTimeout(r, 200)));
    expect(sent).toEqual([3]);
    // Once it lands, only the latest layout goes out.
    await act(async () => first.resolve());
    await waitFor(() => expect(sent).toEqual([3, 3]));
    expect(a.saveWorkspace).toHaveBeenLastCalledWith(expect.objectContaining({ screens: expect.arrayContaining([expect.objectContaining({ route: "/settings" })]) }));
  });

  it("a saved canvas is never laid out again, and an app with no routes keeps the default screen", async () => {
    const saved = withRoutes({});
    const first = render(<Home api={saved} search="" />);
    await screen.findAllByTestId("canvas-screen");
    await act(async () => {});
    expect(screen.getAllByTestId("canvas-screen").map((s) => s.dataset.route)).toEqual(["/"]);
    expect(screen.queryByTestId("canvas-first-run")).toBeNull();
    expect(saved.saveWorkspace).not.toHaveBeenCalled();
    // The pages are an offer, never added on their own.
    expect(screen.getByTestId("outline-add-more").textContent).toBe("Add 3 more");
    first.unmount();

    const bare: InspaApi = { ...api(), getWorkspace: vi.fn(async () => ({ workspace: defaultDoc(), fresh: true as const })) };
    render(<Home api={bare} search="" />);
    await screen.findAllByTestId("canvas-screen");
    await act(async () => {});
    expect(screen.getAllByTestId("canvas-screen").map((s) => s.dataset.route)).toEqual(["/"]);
    expect(screen.queryByTestId("canvas-first-run")).toBeNull();
    expect(bare.saveWorkspace).not.toHaveBeenCalled();
  });
});
