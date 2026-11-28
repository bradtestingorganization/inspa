import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Token } from "./tokens.js";
import { TokensPanel } from "./TokensPanel.js";

afterEach(cleanup);

const TOKENS: Token[] = [
  { name: "--color-accent", value: "#2b59ff", file: "src/tokens.css" },
  { name: "--space-2", value: "8px", file: "src/tokens.css" },
  { name: "--radius-md", value: "8px", file: "src/tokens.css" },
  { name: "--font-sans", value: "Geist, sans-serif", file: "src/tokens.css" },
];

describe("TokensPanel", () => {
  it("lists tokens grouped by kind, with a swatch for colors", async () => {
    render(<TokensPanel load={async () => ({ tokens: TOKENS })} onPick={vi.fn()} />);
    await screen.findByText("--color-accent");
    expect(screen.getAllByRole("heading").map((h) => h.textContent)).toEqual(["Color 1", "Spacing 1", "Radius 1", "Other 1"]);
    const swatches = screen.getAllByTestId("swatch");
    expect(swatches).toHaveLength(1);
    expect(swatches[0]!.style.background).toBe("rgb(43, 89, 255)");
    expect(screen.getByText("Geist, sans-serif")).toBeTruthy();
  });

  it("calls onPick with var(--name) when a token is clicked", async () => {
    const onPick = vi.fn();
    render(<TokensPanel load={async () => ({ tokens: TOKENS })} onPick={onPick} />);
    fireEvent.click(await screen.findByText("--color-accent"));
    expect(onPick).toHaveBeenCalledWith("var(--color-accent)");
  });

  it("shows an empty state with a hint about tokens.css / config", async () => {
    render(<TokensPanel load={async () => ({ tokens: [] })} onPick={vi.fn()} />);
    const empty = await screen.findByTestId("tokens-empty");
    expect(empty.textContent).toContain("tokens.css");
    expect(empty.textContent).toContain("inspa.config.json");
  });

  it("shows the load error", async () => {
    render(<TokensPanel load={() => Promise.reject(new Error("boom"))} onPick={vi.fn()} />);
    expect((await screen.findByRole("alert")).textContent).toContain("boom");
  });

  describe("Where used (#356)", () => {
    const refs = async () => ({
      refs: [
        { file: "src/components/Button.css", line: 15, text: "background: var(--color-accent);" },
        { file: "src/tokens.css", line: 17, text: "--color-accent: #2b59ff;", definition: true },
      ],
      truncated: false,
    });

    it("asks for the token's uses, shows the count and the files, and Select all selects them", async () => {
      const onWhereUsed = vi.fn();
      const onSelectAll = vi.fn();
      const props = { load: async () => ({ tokens: TOKENS }), onPick: vi.fn(), onWhereUsed, onSelectAll, loadRefs: vi.fn(refs) };
      const { rerender } = render(<TokensPanel {...props} usage={null} />);
      fireEvent.click(await screen.findByRole("button", { name: "Where used: --color-accent" }));
      expect(onWhereUsed).toHaveBeenLastCalledWith(TOKENS[0]);
      expect(props.loadRefs).toHaveBeenCalledWith("--color-accent");
      const region = screen.getByRole("region", { name: "Where --color-accent is used" });
      expect(region.textContent).toContain("Looking on this page");
      expect((screen.getByRole("button", { name: "Select all" }) as HTMLButtonElement).disabled).toBe(true);
      rerender(<TokensPanel {...props} usage={{ name: "--color-accent", count: 12, srcs: [], properties: ["background-color"] }} />);
      expect(screen.getByTestId("token-usage-count").textContent).toBe("12 on this page as background-color");
      const rows = await screen.findAllByTestId("token-ref");
      expect(rows.map((r) => r.querySelector(".ip-token-ref-loc")!.textContent)).toEqual(["src/components/Button.css:15", "src/tokens.css:17"]);
      expect(rows[1]!.textContent).toContain("defined");
      fireEvent.click(screen.getByRole("button", { name: "Select all" }));
      expect(onSelectAll).toHaveBeenCalledWith(TOKENS[0]);
      fireEvent.click(rows[0]!);
      expect(screen.getByRole("status").textContent).toBe("Copied src/components/Button.css:15");
    });

    it("a second click, the close button, or leaving the tab stops it", async () => {
      const onWhereUsed = vi.fn();
      const { unmount } = render(<TokensPanel load={async () => ({ tokens: TOKENS })} onPick={vi.fn()} onWhereUsed={onWhereUsed} />);
      const where = await screen.findByRole("button", { name: "Where used: --space-2" });
      fireEvent.click(where);
      fireEvent.click(where);
      expect(onWhereUsed).toHaveBeenLastCalledWith(null);
      expect(screen.queryByTestId("token-usage")).toBeNull();
      fireEvent.click(where);
      fireEvent.click(screen.getByRole("button", { name: "Close Where used" }));
      expect(onWhereUsed).toHaveBeenLastCalledWith(null);
      fireEvent.click(where);
      onWhereUsed.mockClear();
      await act(async () => unmount());
      expect(onWhereUsed).toHaveBeenCalledWith(null);
    });

    it("an unused token says so and can't Select all", async () => {
      render(
        <TokensPanel
          load={async () => ({ tokens: TOKENS })}
          onPick={vi.fn()}
          onWhereUsed={vi.fn()}
          onSelectAll={vi.fn()}
          usage={{ name: "--radius-md", count: 0, srcs: [], properties: [] }}
        />,
      );
      fireEvent.click(await screen.findByRole("button", { name: "Where used: --radius-md" }));
      expect(screen.getByTestId("token-usage-count").textContent).toBe("Not used on this page");
      expect((screen.getByRole("button", { name: "Select all" }) as HTMLButtonElement).disabled).toBe(true);
    });

    it("has no Where used without the handler", async () => {
      render(<TokensPanel load={async () => ({ tokens: TOKENS })} onPick={vi.fn()} />);
      await screen.findByText("--color-accent");
      expect(screen.queryByRole("button", { name: /Where used/ })).toBeNull();
    });
  });
});

describe("TokensPanel Edit (#423)", () => {
  const ALL: Token[] = [...TOKENS, { name: "--brand", value: "#123456", file: "src/theme.ts" }];
  const setup = (onKeep = vi.fn(async () => {})) => {
    const onPreview = vi.fn();
    const load = vi.fn(async () => ({ tokens: ALL }));
    render(<TokensPanel load={load} onPick={vi.fn()} onPreview={onPreview} onKeep={onKeep} />);
    return { onPreview, onKeep, load };
  };

  it("has no Edit without onPreview/onKeep, and none for non-length 'other' tokens", async () => {
    render(<TokensPanel load={async () => ({ tokens: TOKENS })} onPick={vi.fn()} />);
    await screen.findByText("--color-accent");
    expect(screen.queryByRole("button", { name: /^Edit / })).toBeNull();
    cleanup();
    setup();
    await screen.findByText("--color-accent");
    expect(screen.getAllByRole("button", { name: /^Edit / }).map((b) => b.getAttribute("aria-label"))).toEqual([
      "Edit --color-accent",
      "Edit --brand",
      "Edit --space-2",
      "Edit --radius-md",
    ]);
  });

  it("colour: previews live on every change, Keep writes the value, Cancel restores", async () => {
    const { onPreview, onKeep, load } = setup();
    fireEvent.click(await screen.findByRole("button", { name: "Edit --color-accent" }));
    const hex = screen.getByLabelText("--color-accent value") as HTMLInputElement;
    expect(hex.value).toBe("#2b59ff");
    expect((screen.getByLabelText("--color-accent colour") as HTMLInputElement).value).toBe("#2b59ff");
    const keep = screen.getByRole("button", { name: "Keep" }) as HTMLButtonElement;
    expect(keep.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("--color-accent colour"), { target: { value: "#ff3366" } });
    expect(onPreview).toHaveBeenLastCalledWith("--color-accent", "#ff3366");
    expect(hex.value).toBe("#ff3366");
    fireEvent.change(hex, { target: { value: "rgb(1 2 3)" } });
    expect(onPreview).toHaveBeenLastCalledWith("--color-accent", "rgb(1 2 3)");
    await act(async () => fireEvent.click(keep));
    expect(onKeep).toHaveBeenCalledWith(ALL[0], "rgb(1 2 3)");
    expect(onPreview).toHaveBeenLastCalledWith("--color-accent", null);
    expect(screen.queryByTestId("token-edit")).toBeNull();
    expect(load).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole("button", { name: "Edit --color-accent" }));
    fireEvent.change(screen.getByLabelText("--color-accent value"), { target: { value: "#000" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onPreview).toHaveBeenLastCalledWith("--color-accent", null);
    expect(screen.queryByTestId("token-edit")).toBeNull();
  });

  it("length: number + unit field", async () => {
    const { onPreview, onKeep } = setup();
    fireEvent.click(await screen.findByRole("button", { name: "Edit --space-2" }));
    const num = screen.getByLabelText("--space-2 number") as HTMLInputElement;
    expect(num.value).toBe("8");
    expect((screen.getByLabelText("--space-2 unit") as HTMLSelectElement).value).toBe("px");
    fireEvent.change(num, { target: { value: "12" } });
    expect(onPreview).toHaveBeenLastCalledWith("--space-2", "12px");
    fireEvent.change(screen.getByLabelText("--space-2 unit"), { target: { value: "rem" } });
    expect(onPreview).toHaveBeenLastCalledWith("--space-2", "12rem");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Keep" })));
    expect(onKeep).toHaveBeenCalledWith(ALL[1], "12rem");
  });

  it("shows why Keep failed and stays open", async () => {
    setup(vi.fn(async () => Promise.reject(new Error("--x isn't declared"))));
    fireEvent.click(await screen.findByRole("button", { name: "Edit --radius-md" }));
    fireEvent.change(screen.getByLabelText("--radius-md number"), { target: { value: "10" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Keep" })));
    expect(screen.getByRole("alert").textContent).toContain("--x isn't declared");
    expect(screen.getByTestId("token-edit")).toBeTruthy();
  });

  it("disables Edit with a reason for a token outside a CSS tokens file", async () => {
    const { onPreview } = setup();
    const edit = await screen.findByRole("button", { name: "Edit --brand" });
    expect(edit.getAttribute("aria-disabled")).toBe("true");
    expect(edit.title).toContain("not a CSS tokens file");
    fireEvent.click(edit);
    expect(screen.queryByTestId("token-edit")).toBeNull();
    expect(onPreview).not.toHaveBeenCalled();
  });
});

describe("TokensPanel Rename (#454)", () => {
  const plan = (from: string, to: string, truncated = false) => ({
    from,
    to,
    files: ["src/Button.css", "src/tokens.css"],
    changes: [
      { file: "src/Button.css", line: 3, before: "color: var(--color-accent);", after: `color: var(${to});` },
      { file: "src/tokens.css", line: 2, before: "--color-accent: #2b59ff;", after: `${to}: #2b59ff;` },
    ],
    truncated,
  });
  const setup = (planRename = vi.fn(async (from: string, to: string) => plan(from, to)), onRename = vi.fn(async () => {})) => {
    const load = vi.fn(async () => ({ tokens: TOKENS }));
    render(<TokensPanel load={load} onPick={vi.fn()} planRename={planRename} onRename={onRename} />);
    return { load, planRename, onRename };
  };
  const type = async (value: string) => {
    fireEvent.change(screen.getByLabelText("New name for --color-accent"), { target: { value } });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300));
    });
  };

  it("has no Rename… without the handlers", async () => {
    render(<TokensPanel load={async () => ({ tokens: TOKENS })} onPick={vi.fn()} />);
    await screen.findByText("--color-accent");
    expect(screen.queryByRole("button", { name: "Rename --color-accent" })).toBeNull();
  });

  it("previews every file and line, then Rename renames and reloads the tokens", async () => {
    const { load, planRename, onRename } = setup();
    fireEvent.click(await screen.findByRole("button", { name: "Rename --color-accent" }));
    const rename = screen.getByRole("button", { name: "Rename" }) as HTMLButtonElement;
    expect(rename.disabled).toBe(true);
    await type("--color-brand");
    expect(planRename).toHaveBeenLastCalledWith("--color-accent", "--color-brand");
    expect(screen.getByRole("status").textContent).toBe("2 lines in 2 files will change");
    expect(screen.getAllByTestId("token-rename-change").map((li) => li.textContent)).toEqual([
      "src/Button.css:3color: var(--color-brand);",
      "src/tokens.css:2--color-brand: #2b59ff;",
    ]);
    expect(rename.disabled).toBe(false);
    await act(async () => fireEvent.click(rename));
    expect(onRename).toHaveBeenCalledWith("--color-accent", "--color-brand");
    expect(screen.queryByTestId("token-rename")).toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("rejects an invalid name without asking the server, and shows a taken name's refusal", async () => {
    const planRename = vi.fn(async () => Promise.reject(new Error("The design system already has --space-2. Pick another name.")));
    setup(planRename);
    fireEvent.click(await screen.findByRole("button", { name: "Rename --color-accent" }));
    await type("color brand");
    expect(screen.getByRole("alert").textContent).toContain("starts with --");
    expect(planRename).not.toHaveBeenCalled();
    await type("--space-2");
    expect(screen.getByRole("alert").textContent).toContain("already has --space-2");
    expect((screen.getByRole("button", { name: "Rename" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("refuses a truncated preview; Esc cancels", async () => {
    const onRename = vi.fn(async () => {});
    setup(vi.fn(async (from: string, to: string) => plan(from, to, true)), onRename);
    fireEvent.click(await screen.findByRole("button", { name: "Rename --color-accent" }));
    await type("--color-brand");
    expect(screen.getByRole("status").textContent).toContain("won't rename it partly");
    expect((screen.getByRole("button", { name: "Rename" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(screen.getByLabelText("New name for --color-accent"), { key: "Enter" });
    expect(onRename).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByLabelText("New name for --color-accent"), { key: "Escape" });
    expect(screen.queryByTestId("token-rename")).toBeNull();
  });
});

describe("TokensPanel New token (#494)", () => {
  const setup = (onAdd = vi.fn(async (_t: { name: string; value: string; kind?: string }) => {})) => {
    const onPreview = vi.fn();
    const load = vi.fn(async () => ({ tokens: TOKENS }));
    const view = render(<TokensPanel load={load} onPick={vi.fn()} onPreview={onPreview} onAdd={onAdd} />);
    return { onPreview, onAdd, load, view };
  };

  it("has no + New token without onPreview/onAdd", async () => {
    render(<TokensPanel load={async () => ({ tokens: TOKENS })} onPick={vi.fn()} onPreview={vi.fn()} />);
    await screen.findByText("--color-accent");
    expect(screen.queryByText("+ New token")).toBeNull();
  });

  it("offers one per group, starting the name with the group's naming", async () => {
    setup();
    await screen.findByText("--color-accent");
    expect(screen.getAllByText("+ New token").map((b) => b.getAttribute("aria-label"))).toEqual([
      "New color token",
      "New spacing token",
      "New radius token",
      "New other token",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "New spacing token" }));
    expect((screen.getByLabelText("New token name") as HTMLInputElement).value).toBe("--space-");
    expect(document.activeElement).toBe(screen.getByLabelText("New token name"));
  });

  it("colour: validates the name, previews live under the new name, Keep adds it and reloads", async () => {
    const { onPreview, onAdd, load } = setup();
    fireEvent.click(await screen.findByRole("button", { name: "New color token" }));
    const name = screen.getByLabelText("New token name") as HTMLInputElement;
    expect(name.value).toBe("--color-");
    const keep = screen.getByRole("button", { name: "Keep" }) as HTMLButtonElement;
    expect(keep.disabled).toBe(true);

    fireEvent.change(name, { target: { value: "--color-accent" } });
    expect(screen.getByTestId("token-new-problem").textContent).toBe("--color-accent already exists");
    fireEvent.change(name, { target: { value: "--brand-2" } });
    expect(screen.getByTestId("token-new-problem").textContent).toContain("named --color-…");
    fireEvent.change(screen.getByLabelText("New token colour"), { target: { value: "#7c3aed" } });
    expect(onPreview).not.toHaveBeenCalled();
    expect(keep.disabled).toBe(true);

    fireEvent.change(name, { target: { value: "--color-brand" } });
    expect(onPreview).toHaveBeenLastCalledWith("--color-brand", "#7c3aed");
    expect((screen.getByLabelText("New token value") as HTMLInputElement).value).toBe("#7c3aed");
    // Renaming the draft moves the preview: the old name is restored first.
    fireEvent.change(name, { target: { value: "--color-brand-2" } });
    expect(onPreview.mock.calls.slice(-2)).toEqual([
      ["--color-brand", null],
      ["--color-brand-2", "#7c3aed"],
    ]);
    expect(keep.disabled).toBe(false);

    await act(async () => fireEvent.click(keep));
    expect(onAdd).toHaveBeenCalledWith({ name: "--color-brand-2", value: "#7c3aed", kind: "color" });
    expect(onPreview).toHaveBeenLastCalledWith("--color-brand-2", null);
    expect(screen.queryByTestId("token-new")).toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("length groups take a number and unit; 'other' a free value with no placement kind", async () => {
    const { onPreview, onAdd } = setup();
    fireEvent.click(await screen.findByRole("button", { name: "New radius token" }));
    fireEvent.change(screen.getByLabelText("New token name"), { target: { value: "--radius-lg" } });
    fireEvent.change(screen.getByLabelText("New token number"), { target: { value: "12" } });
    expect(onPreview).toHaveBeenLastCalledWith("--radius-lg", "12px");
    fireEvent.change(screen.getByLabelText("New token unit"), { target: { value: "rem" } });
    expect(onPreview).toHaveBeenLastCalledWith("--radius-lg", "12rem");
    fireEvent.keyDown(screen.getByLabelText("New token name"), { key: "Enter" });
    await act(async () => {});
    expect(onAdd).toHaveBeenLastCalledWith({ name: "--radius-lg", value: "12rem", kind: "radius" });

    fireEvent.click(await screen.findByRole("button", { name: "New other token" }));
    expect((screen.getByLabelText("New token name") as HTMLInputElement).value).toBe("--");
    fireEvent.change(screen.getByLabelText("New token name"), { target: { value: "--z-modal" } });
    fireEvent.change(screen.getByLabelText("New token value"), { target: { value: "100" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Keep" })));
    expect(onAdd).toHaveBeenLastCalledWith({ name: "--z-modal", value: "100" });
  });

  it("shows why Keep failed and stays open; Esc cancels and restores the preview", async () => {
    const { onPreview } = setup(vi.fn(async () => Promise.reject(new Error("The design system already has --space-3"))));
    fireEvent.click(await screen.findByRole("button", { name: "New spacing token" }));
    fireEvent.change(screen.getByLabelText("New token name"), { target: { value: "--space-3" } });
    fireEvent.change(screen.getByLabelText("New token number"), { target: { value: "12" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Keep" })));
    expect(screen.getByRole("alert").textContent).toContain("already has --space-3");
    expect(screen.getByTestId("token-new")).toBeTruthy();
    fireEvent.keyDown(screen.getByLabelText("New token name"), { key: "Escape" });
    expect(screen.queryByTestId("token-new")).toBeNull();
    expect(onPreview).toHaveBeenLastCalledWith("--space-3", null);
  });

  it("leaving the tab mid-draft restores the preview", async () => {
    const { onPreview, view } = setup();
    fireEvent.click(await screen.findByRole("button", { name: "New spacing token" }));
    fireEvent.change(screen.getByLabelText("New token name"), { target: { value: "--space-3" } });
    fireEvent.change(screen.getByLabelText("New token number"), { target: { value: "12" } });
    expect(onPreview).toHaveBeenLastCalledWith("--space-3", "12px");
    view.unmount();
    expect(onPreview).toHaveBeenLastCalledWith("--space-3", null);
  });
});

describe("TokensPanel Edit impact (#751)", () => {
  const COLORS: Token[] = [
    { name: "--color-text", value: "#111111", file: "src/tokens.css" },
    { name: "--color-bg", value: "#ffffff", file: "src/tokens.css" },
    { name: "--space-2", value: "8px", file: "src/tokens.css" },
  ];
  const refs = vi.fn(async () => ({
    refs: [
      { file: "src/tokens.css", line: 1, text: "--color-text: #111111;", definition: true },
      { file: "src/a.css", line: 3, text: "color: var(--color-text);" },
      { file: "src/b.css", line: 7, text: "color: var(--color-text);" },
    ],
    truncated: false,
  }));
  const setup = () =>
    render(<TokensPanel load={async () => ({ tokens: COLORS })} onPick={vi.fn()} onPreview={vi.fn()} onKeep={vi.fn(async () => {})} loadRefs={refs} />);

  it("shows uses across files, the pairs that newly fail, and Keep becomes Keep anyway", async () => {
    setup();
    fireEvent.click(await screen.findByRole("button", { name: "Edit --color-text" }));
    expect(await screen.findByText("Used in 2 places across 2 files")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Keep" })).toBeTruthy();
    expect(screen.queryByTestId("token-impact-failing")).toBeNull();

    fireEvent.change(screen.getByLabelText("--color-text value"), { target: { value: "#cccccc" } });
    const failing = screen.getByTestId("token-impact-failing");
    expect(failing.textContent).toContain("--color-text on --color-bg");
    expect(failing.textContent).toMatch(/18\.\d\d → 1\.61/);
    const keep = screen.getByRole("button", { name: "Keep anyway" }) as HTMLButtonElement;
    expect(keep.disabled).toBe(false);

    fireEvent.change(screen.getByLabelText("--color-text value"), { target: { value: "#000000" } });
    expect(screen.queryByTestId("token-impact-failing")).toBeNull();
    expect(screen.getByRole("button", { name: "Keep" })).toBeTruthy();
  });

  it("a length token shows usage only", async () => {
    setup();
    fireEvent.click(await screen.findByRole("button", { name: "Edit --space-2" }));
    fireEvent.change(screen.getByLabelText("--space-2 number"), { target: { value: "16" } });
    expect(await screen.findByTestId("token-impact-usage")).toBeTruthy();
    expect(screen.queryByTestId("token-impact-failing")).toBeNull();
    expect(screen.getByRole("button", { name: "Keep" })).toBeTruthy();
  });
});
