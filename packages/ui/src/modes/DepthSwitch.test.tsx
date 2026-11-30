import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { createDepthStore, projectDepth } from "./depth.js";
import { DepthGate, useDepthFlags, useFileDepth } from "./DepthSwitch.js";
import { createShipsCodeStore } from "./fileDepth.js";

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

describe("the depth flags (no Simple/Pro switch: Decisions › Files, not modes)", () => {
  afterEach(cleanup);

  it("gates panels by the depth the file has: Pro shows the terminal and layers, Simple keeps layers and hides the terminal", () => {
    const store = createDepthStore(memory());
    render(
      <>
        <DepthGate flag="terminal" store={store}>
          <div data-testid="terminal">Terminal</div>
        </DepthGate>
        <DepthGate flag="layers" store={store}>
          <div data-testid="layers">Layers</div>
        </DepthGate>
        <Options store={store} />
      </>,
    );
    expect(screen.queryByRole("group", { name: "Depth" })).toBeNull();
    expect(screen.queryByTestId("terminal")).not.toBeNull();
    expect(screen.getByTestId("options").textContent).toBe("×1");
    act(() => store.setProjectDefault("simple"));
    // The project's default is a fact of the file; there is no switch to change it.
    expect(screen.queryByTestId("terminal")).toBeNull();
    // Layers stay: designers expect layers in every file (master doc › MODE-Drafts, 29 Nov; #722).
    expect(screen.queryByTestId("layers")).not.toBeNull();
    // One result by default at every depth (Decisions › Defaults, P1-9; #565).
    expect(screen.getByTestId("options").textContent).toBe("×1");
  });
});

function FileDepthOf({ store, ships }: { store: ReturnType<typeof createDepthStore>; ships: ReturnType<typeof createShipsCodeStore> }) {
  return <span data-testid="file-depth">{useFileDepth(store, ships)}</span>;
}

describe("useFileDepth (#722: depth from facts, Decisions › Files, not modes)", () => {
  afterEach(cleanup);

  it("a project with no library is a draft; a repo file is repo; I ship code makes it repo+code, only on a repo file", () => {
    const store = createDepthStore(memory());
    const ships = createShipsCodeStore(memory());
    render(<FileDepthOf store={store} ships={ships} />);
    const shown = () => screen.getByTestId("file-depth").textContent;
    act(() => store.setProjectDefault(projectDepth({ componentLibrary: false })));
    expect(shown()).toBe("draft");
    act(() => ships.set(true));
    expect(shown()).toBe("draft"); // a draft has no code: "I ship code" adds nothing
    act(() => store.setProjectDefault(projectDepth({ componentLibrary: true })));
    expect(shown()).toBe("repo+code");
    act(() => ships.set(false));
    expect(shown()).toBe("repo");
  });
});
