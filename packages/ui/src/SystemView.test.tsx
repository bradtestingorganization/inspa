import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CatalogComponent, CatalogDetail } from "./components.js";
import { SystemView, type SystemViewProps } from "./SystemView.js";
import { groupSystemTokens, healthText, overviewText, swatchBackground, systemContents, tokenSection } from "./systemViewModel.js";
import type { Token } from "./tokens.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const tok = (name: string, value: string, extra: Partial<Token> = {}): Token => ({ name, value, file: "src/tokens.css", ...extra });
const TOKENS: Token[] = [
  tok("--color-accent", "#2b59ff", { themes: { dark: "#7c9bff" } }),
  tok("--color-surface", "#ffffff"),
  tok("--font-size-lg", "18px"),
  tok("--font-weight-bold", "700"),
  tok("--space-2", "8px"),
  tok("--space-4", "16px"),
  tok("--radius-md", "6px"),
  tok("--shadow-sm", "0 1px 2px rgba(0, 0, 0, 0.1)"),
  tok("--ease-out", "cubic-bezier(0, 0, 0.2, 1)"),
];

const comp = (name: string, folder: string, uses: number): CatalogComponent => ({
  name,
  file: `${folder}/${name}.tsx`,
  line: 3,
  folder,
  shared: folder === "src/components",
  props: [],
  extends: [],
  uses,
});
const COMPONENTS: CatalogComponent[] = [comp("Button", "src/components", 4), comp("Card", "src/components", 1), comp("PageHeader", "src/layout", 2)];

const props = (extra: Partial<SystemViewProps> = {}): SystemViewProps => ({
  loadComponents: async () => COMPONENTS,
  loadTokens: async () => TOKENS,
  ...extra,
});

async function renderView(extra: Partial<SystemViewProps> = {}) {
  const r = render(<SystemView {...props(extra)} />);
  await act(async () => {});
  return r;
}

const sections = () => screen.getAllByTestId(/^(system-section|components-group)$/).map((s) => s.getAttribute("data-key"));
const toggleOf = (key: string) => within(document.querySelector<HTMLElement>(`[data-key="${key}"]`)!).getAllByRole("button")[0]!;

describe("System view model", () => {
  it("lists tokens by what they are: colour, type, spacing, radius, shadow, other", () => {
    expect(groupSystemTokens(TOKENS).map((g) => [g.section, g.tokens.map((t) => t.name)])).toEqual([
      ["color", ["--color-accent", "--color-surface"]],
      ["type", ["--font-size-lg", "--font-weight-bold"]],
      ["spacing", ["--space-2", "--space-4"]],
      ["radius", ["--radius-md"]],
      ["shadow", ["--shadow-sm"]],
      ["other", ["--ease-out"]],
    ]);
    // An alias that resolves to a colour is a colour; a line height is type.
    expect(tokenSection(tok("--text-default", "var(--color-accent)"), TOKENS)).toBe("color");
    expect(tokenSection(tok("--line-height-body", "1.5"), TOKENS)).toBe("type");
  });

  it("searches tokens by name or value and components by name or folder", () => {
    const c = systemContents(TOKENS, COMPONENTS, "layout");
    expect(c.tokens).toEqual([]);
    expect(c.folders.map((f) => f.folder)).toEqual(["src/layout"]);
    const t = systemContents(TOKENS, COMPONENTS, "#2b59ff");
    expect(t.tokens.map((g) => g.tokens.map((x) => x.name))).toEqual([["--color-accent"]]);
    expect(t.matches).toBe(1);
    expect(systemContents(TOKENS, COMPONENTS, "space").tokens[0]!.tokens.map((x) => x.name)).toEqual(["--space-2", "--space-4"]);
  });

  it("paints a token with a dark value as light and dark, and words the overview and the health", () => {
    expect(swatchBackground(TOKENS[0]!, TOKENS)).toBe("linear-gradient(135deg, #2b59ff 50%, #7c9bff 50%)");
    expect(swatchBackground(TOKENS[1]!, TOKENS)).toBe("#ffffff");
    expect(healthText(36)).toBe("36 off-system");
    expect(healthText(0)).toBe("On system");
    expect(healthText(null)).toBeNull();
    expect(overviewText(3, 9)).toBe("3 components · 9 tokens");
    expect(overviewText(1, 0)).toBe("1 component");
  });
});

describe("System view", () => {
  it("shows the counts, the tokens by kind and the components by folder, only the first section open", async () => {
    await renderView();
    expect(screen.getByTestId("system-overview").textContent).toContain("3 components · 9 tokens");
    expect(sections()).toEqual([
      "tokens:color",
      "tokens:type",
      "tokens:spacing",
      "tokens:radius",
      "tokens:shadow",
      "tokens:other",
      "components:src/components",
      "components:src/layout",
    ]);
    // Colour is open: named rows with a chip, light and dark split on the diagonal.
    const accent = document.querySelector<HTMLElement>('[data-token="--color-accent"]')!;
    expect(accent.title).toBe("--color-accent: #2b59ff · dark #7c9bff");
    expect(accent.textContent).toContain("--color-accent");
    expect(accent.querySelector<HTMLElement>(".ip-sys-chip")!.style.background).toContain("linear-gradient");
    // The rest are shut, so their rows are not rendered.
    expect(document.querySelector('[data-token="--space-2"]')).toBeNull();
    expect(screen.queryByText("Button")).toBeNull();
    fireEvent.click(toggleOf("tokens:spacing"));
    expect(document.querySelector('[data-token="--space-2"] [data-preview="spacing"]')).toBeTruthy();
    fireEvent.click(toggleOf("tokens:type"));
    expect(document.querySelector('[data-token="--font-size-lg"] [data-preview="font-size"]')).toBeTruthy();
    fireEvent.click(toggleOf("components:src/components"));
    const row = screen.getByText("Button").closest("button")!;
    expect(row.textContent).toContain("4 uses");
    expect(row.querySelector('[data-icon="component"]')).toBeTruthy();
    // And shut again.
    fireEvent.click(toggleOf("components:src/components"));
    expect(screen.queryByText("Button")).toBeNull();
  });

  it("searches tokens and components in one field, opening what matches, and the arrow keys walk the results", async () => {
    await renderView();
    const field = screen.getByPlaceholderText("Search tokens and components");
    fireEvent.change(field, { target: { value: "card" } });
    expect(sections()).toEqual(["components:src/components"]);
    expect(screen.getByText("Card")).toBeTruthy();
    expect(screen.queryByText("Button")).toBeNull();

    fireEvent.change(field, { target: { value: "space" } });
    expect(sections()).toEqual(["tokens:spacing"]);
    act(() => field.focus());
    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(document.activeElement).toBe(toggleOf("tokens:spacing"));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect((document.activeElement as HTMLElement).dataset.token).toBe("--space-2");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect((document.activeElement as HTMLElement).dataset.token).toBe("--space-4");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect((document.activeElement as HTMLElement).dataset.token).toBe("--space-2");

    fireEvent.change(field, { target: { value: "nothing-like-this" } });
    expect(screen.getByTestId("system-no-match").textContent).toContain("nothing-like-this");
    fireEvent.keyDown(field, { key: "Escape" });
    expect((field as HTMLInputElement).value).toBe("");
    expect(sections()).toHaveLength(8);
  });

  it("clicking a token shows its values and where it is used, and starts Use in prompt, Change this token and Select all", async () => {
    const onWhereUsed = vi.fn();
    const onPickToken = vi.fn();
    const onSelectTokenUses = vi.fn();
    const loadRefs = vi.fn(async () => ({
      refs: [
        { file: "src/tokens.css", line: 2, text: "--color-accent: #2b59ff;", definition: true },
        { file: "src/Button.css", line: 9, text: "color: var(--color-accent);" },
        { file: "src/Card.css", line: 4, text: "border-color: var(--color-accent);" },
      ],
      truncated: false,
    }));
    const onPreview = vi.fn();
    const r = await renderView({ onWhereUsed, onPickToken, onSelectTokenUses, loadRefs, onPreview, onKeep: vi.fn(async () => {}) });
    fireEvent.click(document.querySelector('[data-token="--color-accent"]')!);
    await act(async () => {});
    const detail = screen.getByTestId("system-token-detail");
    expect(onWhereUsed).toHaveBeenLastCalledWith(TOKENS[0]);
    expect(loadRefs).toHaveBeenCalledWith("--color-accent");
    expect(detail.textContent).toContain("#7c9bff");
    // Two uses in code (the definition is not one); the page answers through `usage`.
    expect(within(detail).getByTestId("system-token-uses").textContent).toBe("2 uses");
    expect(within(detail).getAllByTestId("token-ref")).toHaveLength(3);
    r.rerender(<SystemView {...props({ onWhereUsed, onPickToken, onSelectTokenUses, loadRefs, onPreview, onKeep: vi.fn(async () => {}), usage: { name: "--color-accent", count: 5, srcs: [], properties: ["color"] } })} />);
    expect(screen.getByTestId("token-usage-count").textContent).toContain("5 on this page");
    fireEvent.click(within(screen.getByTestId("system-token-detail")).getByRole("button", { name: "Select all" }));
    expect(onSelectTokenUses).toHaveBeenCalledWith(TOKENS[0]);

    fireEvent.click(screen.getByRole("button", { name: "Use in prompt" }));
    expect(onPickToken).toHaveBeenCalledWith("var(--color-accent)");
    fireEvent.click(screen.getByRole("button", { name: "Change this token" }));
    expect(screen.getByTestId("token-edit")).toBeTruthy();

    // Closing restores the preview and removes the outlines on the page.
    fireEvent.click(screen.getByRole("button", { name: "Close Where used" }));
    expect(onWhereUsed).toHaveBeenLastCalledWith(null);
    expect(onPreview).toHaveBeenCalledWith("--color-accent", null);
    expect(screen.queryByTestId("system-token-detail")).toBeNull();
  });

  it("a new token is added from its section's +", async () => {
    const onAdd = vi.fn(async () => {});
    await renderView({ onPreview: vi.fn(), onAdd });
    fireEvent.click(screen.getByRole("button", { name: "New spacing token" }));
    expect(screen.getByTestId("token-new")).toBeTruthy();
    expect((screen.getByLabelText("New token name") as HTMLInputElement).value).toBe("--space-");
  });

  it("on the canvas, clicking a component opens it, and its ⋯ menu runs the actions and copies its path", async () => {
    const onOpenComponent = vi.fn();
    const show = vi.fn();
    await renderView({ onOpenComponent, componentActions: [{ id: "canvas", label: "Show on canvas", run: show }] });
    fireEvent.click(toggleOf("components:src/layout"));
    fireEvent.click(screen.getByText("PageHeader"));
    expect(onOpenComponent).toHaveBeenCalledWith(COMPONENTS[2], "PageHeader");

    fireEvent.click(screen.getByRole("button", { name: "More for PageHeader" }));
    const menu = screen.getByRole("menu", { name: "PageHeader actions" });
    expect(within(menu).getAllByRole("menuitem").map((b) => b.textContent)).toEqual(["Show on canvas", "Copy file path"]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Show on canvas" }));
    expect(show).toHaveBeenCalledWith(COMPONENTS[2], "PageHeader");
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "More for PageHeader" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy file path" }));
    expect(screen.getByRole("status").textContent).toContain("src/layout/PageHeader.tsx:3");
  });

  it("in the editor, clicking a component opens its props and uses, and shows it on the canvas", async () => {
    const detail: CatalogDetail = { ...COMPONENTS[0]!, callSites: [] };
    const loadDetail = vi.fn(async () => detail);
    const onView = vi.fn();
    await renderView({ detail: { loadDetail, onSelectSite: vi.fn(), onView, viewing: null } });
    fireEvent.click(toggleOf("components:src/components"));
    fireEvent.click(screen.getByText("Button"));
    await act(async () => {});
    expect(loadDetail).toHaveBeenCalledWith("Button");
    expect(onView).toHaveBeenCalledWith({ name: "Button", file: "src/components/Button.tsx" });
    expect(screen.getByRole("heading", { name: "<Button>" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "← All components" }));
    expect(screen.getByText("Button")).toBeTruthy();
  });

  it("rows drag onto the canvas as a component", async () => {
    await renderView({ dragComponents: true });
    fireEvent.click(toggleOf("components:src/components"));
    const row = screen.getByText("Card").closest("button")!;
    expect(row.getAttribute("draggable")).toBe("true");
    const data = new Map<string, string>();
    fireEvent.dragStart(row, { dataTransfer: { setData: (k: string, v: string) => data.set(k, v), effectAllowed: "" } });
    expect(JSON.parse(data.get("application/x-inspa-component")!)).toEqual({ name: "Card", file: "src/components/Card.tsx" });
  });

  it("hovering a component shows one live thumbnail at a time, after a moment", async () => {
    vi.useFakeTimers();
    render(<SystemView {...props({ appUrl: "http://localhost:5174/", thumbnails: true })} />);
    await act(async () => {
      await vi.runOnlyPendingTimersAsync();
    });
    fireEvent.click(toggleOf("components:src/components"));
    const button = screen.getByText("Button").closest("li")!;
    const card = screen.getByText("Card").closest("li")!;
    fireEvent.pointerEnter(button);
    expect(screen.queryByTestId("system-thumb")).toBeNull();
    fireEvent.pointerLeave(button);
    fireEvent.pointerEnter(card);
    act(() => vi.advanceTimersByTime(300));
    const frames = screen.getByTestId("system-thumb").querySelectorAll("iframe");
    expect(frames).toHaveLength(1);
    expect(new URL(frames[0]!.src).searchParams.get("name")).toBe("Card");
    fireEvent.pointerLeave(card);
    expect(screen.queryByTestId("system-thumb")).toBeNull();
  });

  it("the health summary opens the design check; nothing is shown before a check", async () => {
    const onOpen = vi.fn();
    const r = await renderView({ health: { off: 36, onOpen } });
    const chip = screen.getByTestId("system-health");
    expect(chip.textContent).toBe("36 off-system");
    expect(chip.getAttribute("data-state")).toBe("warn");
    fireEvent.click(chip);
    expect(onOpen).toHaveBeenCalled();
    r.rerender(<SystemView {...props({ health: { off: null, onOpen } })} />);
    expect(screen.queryByTestId("system-health")).toBeNull();
  });

  it("switches to the Library and back with a segmented control", async () => {
    const onView = vi.fn();
    const r = await renderView({ library: <p>The library</p>, view: "system", onView });
    const seg = screen.getByRole("group", { name: "System view" });
    expect(within(seg).getByRole("button", { name: "System" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(seg).getByRole("button", { name: "Library" }));
    expect(onView).toHaveBeenCalledWith("library");
    r.rerender(<SystemView {...props({ library: <p>The library</p>, view: "library", onView })} />);
    expect(screen.getByText("The library")).toBeTruthy();
    expect(screen.queryByTestId("system-overview")).toBeNull();
  });

  it("a token focused from elsewhere (the Library) opens its section and is marked", async () => {
    const r = await renderView();
    r.rerender(<SystemView {...props({ tokenFocus: { name: "--radius-md", n: 1 } })} />);
    await act(async () => {});
    const row = document.querySelector<HTMLElement>('[data-token="--radius-md"]')!;
    expect(row.hasAttribute("data-focused")).toBe(true);
    expect(document.activeElement).toBe(row);
  });

  it("with the audit: uses on every row, most used first, unused behind a toggle, and health with a reviewed fix", async () => {
    const audit = {
      uses: { "--color-accent": { n: 2, files: ["src/Button.css"] }, "--color-surface": { n: 0, files: [] }, "--space-2": { n: 1, files: ["src/Card.css"] }, "--space-4": { n: 6, files: ["src/Card.css"] } },
      raw: [{ kind: "spacing" as const, value: "15px", prop: "padding", file: "src/Card.css", line: 3 }],
      rawTruncated: false,
      imports: {},
      files: 3,
    };
    const plan = { kind: "snap" as const, changes: [{ file: "src/Card.css", line: 3, before: "padding: 15px;", after: "padding: var(--space-4);" }], files: ["src/Card.css"], stale: 0, summary: "Design system: snapped 1 value to --space-4" };
    const fixSystem = vi.fn(async () => plan);
    await renderView({ loadAudit: async () => audit, fixSystem });
    await act(async () => {});
    const accent = document.querySelector<HTMLElement>('[data-token="--color-accent"]')!;
    expect(accent.textContent).toContain("2 uses");
    // --color-surface is used nowhere: behind "1 unused".
    expect(document.querySelector('[data-token="--color-surface"]')).toBeNull();
    fireEvent.click(screen.getAllByTestId("system-show-unused")[0]!);
    expect(document.querySelector('[data-token="--color-surface"]')).toBeTruthy();
    fireEvent.click(toggleOf("tokens:spacing"));
    const spacing = [...document.querySelectorAll<HTMLElement>('[data-key="tokens:spacing"] [data-token]')].map((e) => e.dataset.token);
    expect(spacing).toEqual(["--space-4", "--space-2"]);
    // Health: the hand-written 15px snaps to --space-4, reviewed first, then applied as one step.
    const health = screen.getByTestId("system-health-panel");
    const issue = within(health).getAllByTestId("system-health-issue").find((i) => i.textContent?.includes("spacing value"))!;
    await act(async () => {
      fireEvent.click(within(issue).getByRole("button", { name: /review/ }));
    });
    expect(fixSystem).toHaveBeenLastCalledWith({ kind: "snap", items: [{ file: "src/Card.css", line: 3, value: "15px", token: "--space-4" }] }, true);
    expect(within(issue).getByTestId("system-health-review").textContent).toContain("padding: var(--space-4);");
    await act(async () => {
      fireEvent.click(within(issue).getByTestId("system-health-apply"));
    });
    expect(fixSystem).toHaveBeenLastCalledWith({ kind: "snap", items: [{ file: "src/Card.css", line: 3, value: "15px", token: "--space-4" }] });
    expect(screen.getByTestId("system-health-done").textContent).toContain("Snapped 1 value to --space-4");
  });

  it("leads with what the open screen is made of, and All shows the rest", async () => {
    const audit = {
      uses: { "--color-accent": { n: 2, files: ["src/billing/Page.css"] }, "--color-surface": { n: 3, files: ["src/settings/Settings.css"] } },
      raw: [],
      rawTruncated: false,
      imports: { "src/App.tsx": ["src/billing/InvoicesPage.tsx", "src/settings/SettingsPage.tsx"], "src/billing/InvoicesPage.tsx": ["src/billing/Page.css"], "src/settings/SettingsPage.tsx": ["src/settings/Settings.css"] },
      files: 5,
    };
    const routes = [
      { path: "/invoices", label: "Invoices", dynamic: false, source: "link" as const, file: "src/App.tsx", line: 1 },
      { path: "/settings", label: "Settings", dynamic: false, source: "link" as const, file: "src/App.tsx", line: 2 },
    ];
    await renderView({ loadAudit: async () => audit, context: { route: routes[0]!, routes } });
    await act(async () => {});
    expect(screen.getByTestId("system-scope-screen").getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector('[data-token="--color-accent"]')).toBeTruthy();
    expect(document.querySelector('[data-token="--color-surface"]')).toBeNull();
    fireEvent.click(screen.getByTestId("system-scope-all"));
    expect(document.querySelector('[data-token="--color-surface"]')).toBeTruthy();
  });

  it("the hover card is a picture from the shot service when there is one", async () => {
    vi.useFakeTimers();
    render(<SystemView {...props({ appUrl: "http://localhost:5174/", thumbnails: true, shotUrl: (q) => `/api/canvas/shot?route=${encodeURIComponent(q.route)}&v=${q.v}` })} />);
    await act(async () => {
      await vi.runOnlyPendingTimersAsync();
    });
    fireEvent.click(toggleOf("components:src/components"));
    fireEvent.pointerEnter(screen.getByText("Card").closest("li")!);
    act(() => vi.advanceTimersByTime(300));
    const thumb = screen.getByTestId("system-thumb");
    expect(thumb.querySelector("iframe")).toBeNull();
    expect(thumb.querySelector("img")!.getAttribute("src")).toContain("name%3DCard");
    vi.useRealTimers();
  });
});
