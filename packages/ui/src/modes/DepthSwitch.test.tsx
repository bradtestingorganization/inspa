import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DEPTH_KEY, createDepthStore } from "./depth.js";
import { DEPTH_SWITCH_TITLE, DepthGate, DepthSwitch, useDepthFlags } from "./DepthSwitch.js";

function memory() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    map: m,
  };
}

function Options({ store }: { store: ReturnType<typeof createDepthStore> }) {
  return <span data-testid="options">×{useDepthFlags(store).defaultOptions}</span>;
}

describe("DepthSwitch", () => {
  afterEach(cleanup);

  it("shows the current depth pressed and switches on click, remembering it", () => {
    const storage = memory();
    const store = createDepthStore(storage);
    render(
      <>
        <DepthSwitch store={store} />
        <DepthGate flag="layers" store={store}>
          <div data-testid="layers">Layers</div>
        </DepthGate>
        <Options store={store} />
      </>,
    );
    const pro = screen.getByRole("button", { name: "Pro" });
    const simple = screen.getByRole("button", { name: "Simple" });
    expect(screen.getByRole("group", { name: "Depth" })).toBeTruthy();
    expect(pro.getAttribute("aria-pressed")).toBe("true");
    expect(simple.getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByTestId("layers")).not.toBeNull();
    expect(screen.getByTestId("options").textContent).toBe("×1");

    fireEvent.click(simple);
    expect(simple.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("depth-switch").getAttribute("data-depth")).toBe("simple");
    expect(screen.queryByTestId("layers")).toBeNull();
    // One result by default at every depth (Decisions › Defaults, P1-9; #565).
    expect(screen.getByTestId("options").textContent).toBe("×1");
    expect(storage.map.get(DEPTH_KEY)).toBe("simple");

    // Pressing the pressed one keeps it: the switch never goes empty.
    fireEvent.click(simple);
    expect(simple.getAttribute("aria-pressed")).toBe("true");
  });

  it("has a neutral tooltip: it claims nothing is hidden while no panel reads the flags", () => {
    render(<DepthSwitch store={createDepthStore(memory())} />);
    const title = screen.getByTestId("depth-switch").getAttribute("title");
    expect(title).toBe(DEPTH_SWITCH_TITLE);
    expect(title).not.toMatch(/hide|layers|terminal|diff|file path|token/i);
  });

  it("follows a change made elsewhere (the project default, another window)", () => {
    const store = createDepthStore(memory());
    render(<DepthSwitch store={store} />);
    act(() => store.setProjectDefault("simple"));
    expect(screen.getByRole("button", { name: "Simple" }).getAttribute("aria-pressed")).toBe("true");
  });
});
