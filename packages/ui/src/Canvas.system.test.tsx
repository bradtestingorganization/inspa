import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Canvas } from "./Canvas.js";
import type { CanvasLibrary } from "./CanvasComponentNode.js";
import { defaultDoc, type WorkspaceDoc } from "./canvasModel.js";
import type { CatalogComponent } from "./components.js";
import type { OmnibarChip } from "./palette/omnibar.js";
import { ViewScope } from "./stores/viewStore.js";
import type { SystemTokensApi } from "./SystemCanvas.js";
import type { Token } from "./tokens.js";

const TOKENS: Token[] = [
  { name: "--color-brand", value: "#3355ff", file: "src/tokens.css", themes: { dark: "#88aaff" } },
  { name: "--space-2", value: "8px", file: "src/tokens.css" },
  { name: "--font-size-lg", value: "20px", file: "src/tokens.css" },
];
const BUTTON: CatalogComponent = {
  name: "Button",
  file: "src/components/Button.tsx",
  line: 4,
  folder: "src/components",
  shared: true,
  props: [{ name: "variant", type: "'a' | 'b'", optional: true, values: ["a", "b"] }],
  extends: [],
  uses: 3,
};

function Harness({ initial, onSave, system, library, chips }: { initial?: WorkspaceDoc; onSave?: (d: WorkspaceDoc) => void; system?: SystemTokensApi; library?: CanvasLibrary; chips?: (c: readonly OmnibarChip[], ask?: (text: string) => void) => void }) {
  const [doc, setDoc] = useState(initial ?? defaultDoc());
  return (
    <ViewScope init={{ camera: { x: 0, y: 0, zoom: 0.5 } }}>
      <Canvas
        appUrl="http://localhost:5173/"
        doc={doc}
        onChange={(d) => {
          setDoc(d);
          onSave?.(d);
        }}
        routes={[]}
        onOpen={vi.fn()}
        {...(system ? { system } : {})}
        {...(library ? { library } : {})}
        restingBar={({ chips: c, ask }) => {
          chips?.(c, ask ? (text) => ask({ text, level: "element", options: 1 }) : undefined);
          return null;
        }}
      />
    </ViewScope>
  );
}

afterEach(cleanup);

const api = (extra: Partial<SystemTokensApi> = {}): SystemTokensApi => ({
  loadTokens: vi.fn(async () => TOKENS),
  loadRefs: vi.fn(async (name: string) => ({ refs: [{ file: "src/tokens.css", line: 2, text: `${name}: x`, definition: true }, { file: "src/App.css", line: 9, text: `var(${name})` }], truncated: false })),
  setTokenValue: vi.fn(async () => undefined),
  ...extra,
});

describe("the Design system canvas page", () => {
  it("switches from the top bar, keeps the screens mounted, and saves the page in the workspace", async () => {
    const onSave = vi.fn();
    render(<Harness onSave={onSave} system={api()} />);
    const pages = screen.getByTestId("canvas-pages");
    expect(within(pages).getByRole("button", { name: "Screens" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByTestId("system-canvas")).toBeNull();
    fireEvent.click(within(pages).getByRole("button", { name: "Design system" }));
    expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ page: "system" }));
    expect(await screen.findByTestId("system-canvas")).toBeTruthy();
    // The screens canvas is still there (hidden by the page), so its live frames never reload.
    expect(screen.getByTestId("canvas-space")).toBeTruthy();
    expect(screen.getByTestId("canvas-space").closest("[data-page]")?.getAttribute("data-page")).toBe("system");
    fireEvent.click(within(pages).getByRole("button", { name: "Screens" }));
    expect(onSave.mock.lastCall![0]).not.toHaveProperty("page");
    expect((screen.getByTestId("system-canvas") as HTMLElement).hidden).toBe(true);
  });

  it("opens on the Design system page when the workspace says so, with token boards and component sheets", async () => {
    const library: CanvasLibrary = { list: [BUTTON], harness: true, loadDetail: vi.fn(async () => ({ ...BUTTON, callSites: [] })), onOpen: vi.fn() };
    render(<Harness initial={{ ...defaultDoc(), page: "system" }} system={api()} library={library} />);
    await waitFor(() => expect(screen.getAllByTestId("system-board").length).toBe(3));
    expect(screen.getAllByTestId("system-board").map((b) => b.getAttribute("data-kind"))).toEqual(["color", "type", "spacing"]);
    expect(screen.getByTestId("system-family").getAttribute("data-family")).toBe("brand");
    expect(screen.getByTestId("system-sheet").getAttribute("data-name")).toBe("Button");
    // Two variant rows × Default and Hover.
    expect(screen.getAllByTestId("system-cell")).toHaveLength(4);
    expect(screen.getByTestId("system-overview").textContent).toContain("3 tokens on 3 boards · 1 component in 1 folder");
  });

  it("edits a token in place: preview, Keep through the token API, and the omnibar targets it", async () => {
    const sys = api();
    let lastChips: readonly OmnibarChip[] = [];
    render(<Harness initial={{ ...defaultDoc(), page: "system" }} system={sys} chips={(c) => (lastChips = c)} />);
    const spacing = await screen.findByRole("button", { name: /--space-2/ });
    fireEvent.click(spacing);
    const editor = await screen.findByTestId("token-node-editor");
    expect(editor.getAttribute("data-editor")).toBe("length");
    expect(lastChips.map((c) => c.label)).toEqual(["Canvas", "--space-2"]);
    fireEvent.change(within(editor).getByRole("slider", { name: "--space-2 bar" }), { target: { value: "12" } });
    expect((within(editor).getByLabelText("Value of --space-2") as HTMLInputElement).value).toBe("12px");
    await act(async () => {
      fireEvent.click(within(editor).getByTestId("token-node-keep"));
    });
    expect(sys.setTokenValue).toHaveBeenCalledWith("--space-2", "12px");
    await waitFor(() => expect(screen.queryByTestId("token-node-editor")).toBeNull());
    // The panel shows where it's used.
    await waitFor(() => expect(screen.getByTestId("system-token-uses").textContent).toContain("src/App.css:9"));
  });

  it("shows both modes of a colour in the Ink picker and keeps the base value while the app shows its default theme", async () => {
    const sys = api();
    render(<Harness initial={{ ...defaultDoc(), page: "system" }} system={sys} />);
    fireEvent.click(await screen.findByRole("button", { name: /--color-brand/ }));
    const editor = await screen.findByTestId("token-node-editor");
    expect(within(editor).getByTestId("token-node-modes").textContent).toContain("#88aaff");
    expect(within(editor).getByTestId("colour-picker")).toBeTruthy();
    fireEvent.change(within(editor).getByLabelText("Value of --color-brand"), { target: { value: "#ff0000" } });
    await act(async () => {
      fireEvent.click(within(editor).getByTestId("token-node-keep"));
    });
    expect(sys.setTokenValue).toHaveBeenCalledWith("--color-brand", "#ff0000");
  });

  it("asks the agent for a change to the selected component, from the panel or the omnibar", async () => {
    const onAsk = vi.fn(async () => ({ ok: true, message: "Rounder" }));
    const library: CanvasLibrary = { list: [BUTTON], harness: true, loadDetail: vi.fn(async () => ({ ...BUTTON, callSites: [] })), onOpen: vi.fn() };
    let ask: ((t: string) => void) | undefined;
    let chips: readonly OmnibarChip[] = [];
    render(
      <Harness
        initial={{ ...defaultDoc(), page: "system" }}
        system={api({ onAsk })}
        library={library}
        chips={(c, a) => {
          chips = c;
          ask = a;
        }}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Select <Button>" }));
    expect(chips.map((c) => c.label)).toEqual(["Canvas", "<Button>"]);
    fireEvent.click(screen.getByTestId("system-open"));
    expect(library.onOpen).toHaveBeenCalledWith({ name: "Button", file: "src/components/Button.tsx" });
    const box = screen.getByTestId("system-ask");
    fireEvent.change(within(box).getByRole("textbox"), { target: { value: "make it rounder" } });
    await act(async () => {
      fireEvent.submit(box);
    });
    expect(onAsk).toHaveBeenCalledWith({ kind: "component", component: BUTTON }, "make it rounder");
    await waitFor(() => expect(screen.getByTestId("system-run").textContent).toContain("Changed <Button> · Rounder"));
    await act(async () => ask?.("bigger"));
    expect(onAsk).toHaveBeenLastCalledWith({ kind: "component", component: BUTTON }, "bigger");
  });
});
