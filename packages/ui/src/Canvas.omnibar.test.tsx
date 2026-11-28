// The canvas home's side of Omnibar 2 to 4 (#1358, #1359, #1360, #1381): what Canvas draws and
// forwards for the resting bar, screens being edited, tickets, `#`, recipes and the wheel's keys.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Canvas, type CanvasProps } from "./Canvas.js";
import type { WorkspaceDoc } from "./canvasModel.js";
import type { Command } from "./commands.js";
import { ViewScope } from "./stores/viewStore.js";
import { WHEEL_HOLD_MS } from "./Wheel.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const DOC: WorkspaceDoc = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/customers", viewport: "desktop", x: 1400, y: 0, w: 1280, h: 800 },
  ],
};

function Board(props: Partial<CanvasProps>) {
  const [doc, setDoc] = useState(DOC);
  return (
    <ViewScope init={{ camera: { x: 0, y: 0, zoom: 0.5 } }}>
      <Canvas appUrl="http://localhost:5173/" doc={doc} onChange={setDoc} routes={[]} onOpen={() => undefined} sessionName="Invoice polish" {...props} />
    </ViewScope>
  );
}
const screenEl = (route: string) => screen.getAllByTestId("canvas-screen").find((s) => s.dataset.route === route)!;
/** The omnibar's field (the canvas tools have comboboxes of their own). */
const omniInput = () => within(screen.getByRole("dialog", { name: "Command palette" })).getByRole("combobox");
const omniRows = () => within(screen.getByRole("dialog", { name: "Command palette" })).getAllByRole("option");
const select = (route: string) => fireEvent(screenEl(route), new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 10, clientY: 10 }));

describe("the canvas home and the omnibar (#1358)", () => {
  it("the resting bar gets the omnibar's chips (the session, or the one selected screen) and opens it", () => {
    render(
      <Board
        onAsk={vi.fn()}
        restingBar={({ chips, open }) => (
          <button type="button" data-testid="bar" onClick={open}>
            {chips.map((c) => `${c.level}:${c.label}`).join(" / ")}
          </button>
        )}
      />,
    );
    expect(screen.getByTestId("bar").textContent).toBe("session:Invoice polish");
    select("/customers");
    expect(screen.getByTestId("bar").textContent).toBe("session:Invoice polish / screen:/customers");
    fireEvent.click(screen.getByTestId("bar"));
    const omnibar = within(screen.getByRole("dialog", { name: "Command palette" }));
    expect(omnibar.getByRole("combobox").getAttribute("placeholder")).toBe("Describe a change to /customers…");
  });

  it("a screen being edited shows the live mark and the current step under its title, and never the spark", () => {
    const { container } = render(<Board working={{ s2: "Reading src/App.tsx" }} />);
    const working = within(screenEl("/customers")).getByTestId("canvas-screen-working");
    expect(working.getAttribute("role")).toBe("status");
    expect(working.textContent).toBe("Reading src/App.tsx");
    expect(working.querySelector(".ip-live")?.getAttribute("data-state")).toBe("busy");
    expect(within(screenEl("/invoices")).queryByTestId("canvas-screen-working")).toBeNull();
    // #1364: the spark is not drawn on the user's app.
    expect(container.querySelector(".ip-screen .ip-spark, .ip-screen.ip-spark")).toBeNull();
  });

  it("asking is passed on with its level and screen; recipes are listed under Recent and fill the input (#1381)", () => {
    const onAsk = vi.fn();
    const recipes: Command[] = [{ id: "recipe-Critique", title: "Recipe: Critique this screen", section: "recent", fill: "Critique this screen.", run: vi.fn() }];
    render(<Board onAsk={onAsk} moreCommands={recipes} />);
    select("/invoices");
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const omnibar = within(screen.getByRole("dialog", { name: "Command palette" }));
    expect(omnibar.getByTestId("omnibar-section-recent").textContent).toBe("Recent");
    fireEvent.click(omnibar.getByRole("option", { name: /Recipe: Critique this screen/ }));
    const input = omnibar.getByRole("combobox") as HTMLInputElement;
    expect(input.value).toBe("Critique this screen.");
    fireEvent.keyDown(input, { key: "Tab" });
    expect(onAsk).toHaveBeenCalledWith({ text: "Critique this screen.", level: "screen", options: 1 }, expect.objectContaining({ id: "s1" }));
  });
});

describe("tickets and the wheel on the canvas home (#1359, #1360)", () => {
  it("draws the caller's chips on a screen's title and after the session's name", () => {
    render(<Board screenExtra={(s) => (s.route === "/invoices" ? <span data-testid="chip">#431 Rows too tall</span> : null)} crumbExtra={<span data-testid="session-chip">#7 Empty state</span>} />);
    expect(within(screenEl("/invoices")).getByTestId("chip").textContent).toBe("#431 Rows too tall");
    expect(within(screenEl("/customers")).queryByTestId("chip")).toBeNull();
    expect(screen.getByTestId("session-chip")).toBeTruthy();
  });

  it("T drafts a ticket for the selected screen, or for the session; not while typing or with the omnibar open", () => {
    const onCreateTicket = vi.fn();
    render(<Board onCreateTicket={onCreateTicket} />);
    fireEvent.keyDown(window, { key: "t" });
    expect(onCreateTicket).toHaveBeenLastCalledWith({ text: "", level: "session" }, null);
    select("/customers");
    fireEvent.keyDown(window, { key: "t" });
    expect(onCreateTicket).toHaveBeenLastCalledWith({ text: "", level: "screen" }, expect.objectContaining({ id: "s2" }));
    expect(onCreateTicket).toHaveBeenCalledTimes(2);
    // ⌘T is the browser's, and T in the omnibar's field is a letter.
    fireEvent.keyDown(window, { key: "t", metaKey: true });
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    fireEvent.keyDown(omniInput(), { key: "t" });
    fireEvent.keyDown(window, { key: "t" });
    expect(onCreateTicket).toHaveBeenCalledTimes(2);
  });

  it("the omnibar's ticket row and # are wired through", async () => {
    const onCreateTicket = vi.fn();
    const start = vi.fn();
    render(<Board onCreateTicket={onCreateTicket} issues={{ load: async () => [{ number: 7, title: "Empty state", url: "https://x/issues/7" }], start }} />);
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const input = omniInput();
    fireEvent.change(input, { target: { value: "#" } });
    await act(async () => {});
    fireEvent.keyDown(input, { key: "Enter" });
    expect(start).toHaveBeenCalledWith({ number: 7, title: "Empty state", url: "https://x/issues/7" });
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    fireEvent.change(omniInput(), { target: { value: "Nav is cramped" } });
    fireEvent.click(omniRows()[1]!);
    expect(onCreateTicket).toHaveBeenCalledWith({ text: "Nav is cramped", level: "session" }, null);
  });

  it("holding Q puts the wheel's layer up; it is hidden from assistive technology and has nothing to tab to", () => {
    vi.useFakeTimers();
    render(<Board onAsk={vi.fn()} />);
    expect(screen.queryByTestId("wheel-layer")).toBeNull();
    fireEvent.keyDown(window, { key: "q" });
    const layer = screen.getByTestId("wheel-layer");
    expect(layer.getAttribute("aria-hidden")).toBe("true");
    act(() => void vi.advanceTimersByTime(WHEEL_HOLD_MS));
    expect(layer.querySelector("button, a, input, [tabindex]")).toBeNull();
    fireEvent.keyUp(window, { key: "q" });
    expect(screen.queryByTestId("wheel-layer")).toBeNull();
    // Not from a field: Q in the omnibar is a letter.
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    fireEvent.keyDown(omniInput(), { key: "q" });
    expect(screen.queryByTestId("wheel-layer")).toBeNull();
  });
});
