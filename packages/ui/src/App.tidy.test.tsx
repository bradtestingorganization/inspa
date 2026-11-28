import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditRequest, EditResult, InspaApi } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION, type LayerNode, type SelectMessage } from "./protocol.js";
import { openPanel } from "./test/panels.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const LIST = "src/billing/InvoicesPage.tsx:20:7";
const CARDS = ["src/billing/InvoicesPage.tsx:21:9", "src/billing/InvoicesPage.tsx:22:9", "src/billing/InvoicesPage.tsx:23:9"];
const MARGINS = ["0px", "12px 0px 0px", "16px 0px 0px"];

function card(i: number) {
  return {
    src: CARDS[i]!,
    source: { file: "src/billing/InvoicesPage.tsx", line: 21 + i, column: 9 },
    component: "InvoicesPage",
    tag: "div",
    props: {},
    rect: { x: 0, y: [0, 112, 228][i]!, width: 200, height: 100 },
    label: `<InvoicesPage> src/billing/InvoicesPage.tsx:${21 + i}`,
    text: `Card ${i}`,
    nodeId: `n${i}`,
  };
}

function post(data: unknown) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data, origin: APP }));
  });
}

const leaf = (i: number): LayerNode => ({ id: `n${i}`, kind: "element", label: `div "Card ${i}"`, component: "InvoicesPage", tag: "div", src: CARDS[i]!, children: [] });
const TREE: LayerNode[] = [
  { id: "list", kind: "element", label: "section", component: "InvoicesPage", tag: "section", src: LIST, children: [leaf(0), leaf(1), leaf(2)] },
];

function mockApi() {
  return {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    getTokens: vi.fn(async () => ({
      files: ["src/tokens.css"],
      tokens: [
        { name: "--space-2", value: "8px", file: "src/tokens.css" },
        { name: "--space-3", value: "12px", file: "src/tokens.css" },
        { name: "--space-4", value: "16px", file: "src/tokens.css" },
      ],
    })),
    edit: vi.fn(async (_req: EditRequest): Promise<EditResult> => ({ ok: true, files: ["src/billing/InvoicesPage.tsx"] })),
  } satisfies InspaApi;
}

async function selectCards() {
  const api = mockApi();
  render(<App api={api} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  openPanel("Inspector");
  post({ type: "inspa:tree", version: PROTOCOL_VERSION, nodes: TREE, selected: null });
  for (const i of [0, 1, 2])
    post({ type: "inspa:computed-style", version: PROTOCOL_VERSION, src: CARDS[i], style: { margin: MARGINS[i], display: "block", "parent-display": "block", "parent-flex-direction": "row" } });
  const all = [card(0), card(1), card(2)];
  const msg: SelectMessage = { type: "inspa:select", version: PROTOCOL_VERSION, ...all[2]!, multi: all };
  post(msg);
  return api;
}

describe("Tidy up in the app (#492)", () => {
  it("shows the spacings and applies a gap on the parent and no margins between, as one edit", async () => {
    const api = await selectCards();
    const section = await screen.findByTestId("tidy-up");
    expect(screen.getByTestId("tidy-spacings").textContent).toBe("12, 16 px");
    await waitFor(() => expect(screen.getByTestId("tidy-gap-token").textContent).toContain("space-3"));
    fireEvent.click(screen.getByTestId("tidy-gap-token"));
    fireEvent.click(screen.getByRole("button", { name: "--space-4" }));
    fireEvent.click(within(section).getByRole("button", { name: "Tidy up" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    const req = api.edit.mock.calls[0]![0] as unknown as { prompt: string; selection: { src: string; also?: Array<{ src: string }> } };
    expect(req.prompt).toMatch(/^Tidy up: even out the spacing between 3 siblings \(12, 16 px\)/);
    expect(req.prompt).toContain("<InvoicesPage> at src/billing/InvoicesPage.tsx:20:\n- display: flex\n- flex-direction: column\n- gap: var(--space-4)");
    expect(req.prompt).toContain(`- margin: 0px`);
    expect(req.selection.src).toBe(LIST);
    expect(req.selection.also?.map((a) => a.src)).toEqual([CARDS[1], CARDS[2]]);
  });

  it("is a palette command (Alt+Shift+T) that tidies with the nearest token", async () => {
    const api = await selectCards();
    await screen.findByTestId("tidy-up");
    await waitFor(() => expect(screen.getByTestId("tidy-gap-token").textContent).toContain("space-3"));
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "T", altKey: true, shiftKey: true, bubbles: true }));
    });
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    expect((api.edit.mock.calls[0]![0] as unknown as { prompt: string }).prompt).toContain("gap: var(--space-3)");
  });
});
