import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type EditRequest, type InspaApi, type TailwindEditRequest } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION, type SelectMessage } from "./protocol.js";
import { registerTokenFallbacks, tokenReference } from "./tokens.js";

afterEach(() => {
  cleanup();
  localStorage.clear();
  registerTokenFallbacks([]);
});

const APP = "http://localhost:5173";
const SRC = "src/Card.tsx:3:5";

// What GET /api/tokens serves for a Tailwind project (#732): the scale with file "tailwind".
const TOKENS = [
  { name: "--spacing-1", value: "4px", file: "tailwind" },
  { name: "--spacing-2", value: "8px", file: "tailwind" },
  { name: "--spacing-3", value: "12px", file: "tailwind" },
  { name: "--spacing-4", value: "16px", file: "tailwind" },
  { name: "--color-blue-600", value: "#2563eb", file: "tailwind" },
  { name: "--radius-md", value: "6px", file: "tailwind" },
];

const COMPUTED = {
  width: "120px",
  height: "32px",
  padding: "8px",
  margin: "0px",
  gap: "normal",
  display: "block",
  "font-size": "14px",
  "font-weight": "400",
  "line-height": "20px",
  color: "rgb(0, 0, 0)",
  "background-color": "rgb(255, 255, 255)",
  border: "0px none rgb(0, 0, 0)",
  "border-radius": "6px",
  "box-shadow": "none",
};

function selectMsg(over: Partial<SelectMessage> = {}): SelectMessage {
  return {
    type: "inspa:select",
    version: PROTOCOL_VERSION,
    src: SRC,
    source: { file: "src/Card.tsx", line: 3, column: 5 },
    component: "Card",
    tag: "div",
    props: {},
    rect: { x: 0, y: 0, width: 10, height: 10 },
    label: "<Card> src/Card.tsx:3",
    text: "Hi",
    ...over,
  };
}

function post(data: unknown) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data, origin: APP }));
  });
}

type Mocked = InspaApi & { edit: ReturnType<typeof vi.fn>; tailwindEdit: ReturnType<typeof vi.fn> };

function mockApi(tailwindEdit: (req: TailwindEditRequest) => Promise<unknown>): Mocked {
  return {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    getTokens: vi.fn(async () => ({ files: [], tokens: TOKENS })),
    getTailwind: vi.fn(async () => ({ version: 4 as const, file: "src/index.css" })),
    tailwindEdit: vi.fn(tailwindEdit),
    edit: vi.fn(async () => ({ ok: true, files: ["src/Card.tsx"] })),
  } as unknown as Mocked;
}

async function setup(api: Mocked, over: Partial<SelectMessage> = {}) {
  render(<App api={api} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  fireEvent.click(screen.getByRole("tab", { name: "Design" }));
  post({ type: "inspa:computed-style", version: PROTOCOL_VERSION, src: SRC, style: COMPUTED });
  post(selectMsg(over));
  const panel = screen.getByRole("complementary", { name: "Inspector" });
  await within(panel).findByRole("button", { name: "Larger padding" }); // tokens loaded
  return panel;
}

describe("Tailwind class edits (#732)", () => {
  it("Tailwind tokens are referenced with their value as the fallback", () => {
    registerTokenFallbacks(TOKENS);
    expect(tokenReference("--spacing-3")).toBe("var(--spacing-3, 12px)");
    expect(tokenReference("--space-3")).toBe("var(--space-3)");
  });

  it("Apply writes the padding step as classes through /api/tailwind-edit, no agent", async () => {
    const api = mockApi(async () => ({ files: ["src/Card.tsx"], message: "<div> p-2 → p-3 (Tailwind classes)", offSystem: [] }));
    const panel = await setup(api);
    fireEvent.click(within(panel).getByRole("button", { name: "Larger padding" }));
    expect((within(panel).getByLabelText("Padding") as HTMLInputElement).value).toBe("var(--spacing-3, 12px)");
    fireEvent.click(within(panel).getByRole("button", { name: "Apply styles" }));
    await waitFor(() => expect(api.tailwindEdit).toHaveBeenCalledTimes(1));
    expect(api.tailwindEdit.mock.calls[0]![0]).toEqual({
      items: [{ src: SRC, changes: [{ prop: "padding", value: "var(--spacing-3, 12px)", token: "--spacing-3" }] }],
    });
    await waitFor(() => expect(screen.getByRole("status").getAttribute("data-state")).toBe("done"));
    expect(screen.getByRole("status").textContent).toContain("p-2 → p-3");
    expect(api.edit).not.toHaveBeenCalled();
  });

  it("a className that isn't a plain string goes to the agent, with a note and a Tailwind instruction", async () => {
    const api = mockApi(async () => {
      throw new ApiError("The className of <div> isn't a plain string (`cn(base, x)`), so the agent will make this change.", 422, "expression");
    });
    const panel = await setup(api);
    fireEvent.click(within(panel).getByRole("button", { name: "Larger padding" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Apply styles" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    const req = api.edit.mock.calls[0]![0] as EditRequest;
    expect(req.prompt).toContain("- padding: var(--spacing-3, 12px) (token --spacing-3)");
    expect(req.prompt).toContain("This project styles with Tailwind: write these changes as Tailwind utility classes");
    expect(req.prompt).toContain("isn't a plain string");
    expect(screen.getByText(/Tailwind: The className of <div> isn't a plain string/)).toBeTruthy();
  });

  it("a component instance (instance scope) goes straight to the agent", async () => {
    const api = mockApi(async () => ({ files: [], message: "", offSystem: [] }));
    const panel = await setup(api, { usage: "src/Page.tsx:9:7" });
    fireEvent.click(within(panel).getByRole("button", { name: "Larger padding" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Apply styles" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    expect(api.tailwindEdit).not.toHaveBeenCalled();
    expect((api.edit.mock.calls[0]![0] as EditRequest).prompt).toContain("is a component instance");
  });
});
