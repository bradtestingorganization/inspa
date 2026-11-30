import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DEPTH_KEY, createDepthStore, projectDepth } from "./depth.js";
import { DEPTH_SWITCH_TITLE, DepthGate, DepthSwitch, useDepthFlags, useFileDepth } from "./DepthSwitch.js";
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

describe("DepthSwitch", () => {
  afterEach(cleanup);

  it("shows the current depth pressed and switches on click, remembering it", () => {
    const storage = memory();
    const store = createDepthStore(storage);
    render(
      <>
        <DepthSwitch store={store} />
        <DepthGate flag="terminal" store={store}>
          <div data-testid="terminal">Terminal</div>
        </DepthGate>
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
    expect(screen.queryByTestId("terminal")).not.toBeNull();
    expect(screen.queryByTestId("layers")).not.toBeNull();
    expect(screen.getByTestId("options").textContent).toBe("×1");

    fireEvent.click(simple);
    expect(simple.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("depth-switch").getAttribute("data-depth")).toBe("simple");
    expect(screen.queryByTestId("terminal")).toBeNull();
    // Layers stay: designers expect layers in every file (master doc › MODE-Drafts, 29 Nov; #722).
    expect(screen.queryByTestId("layers")).not.toBeNull();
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
