/** Prompt recipes (#295): chips under the prompt, "Save as recipe", and the palette. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApi, type EditRequest, type InspaApi, type Recipe } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION, type SelectMessage } from "./protocol.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const SAVE = "src/billing/InvoicesPage.tsx:33:13";
const CANCEL = "src/billing/InvoicesPage.tsx:34:13";

function info(usage: string, text: string, nodeId: string) {
  return {
    src: "src/ui/Button.tsx:5:3",
    source: { file: "src/ui/Button.tsx", line: 5, column: 3 },
    component: "Button",
    usage,
    tag: "button",
    props: {},
    rect: { x: 0, y: 0, width: 10, height: 10 },
    label: "<Button> src/ui/Button.tsx:5",
    text,
    nodeId,
  };
}
const single = (): SelectMessage => ({ type: "inspa:select", version: PROTOCOL_VERSION, ...info(SAVE, "Save", "n1") });
const multi = (): SelectMessage => {
  const a = info(SAVE, "Save", "n1");
  const b = info(CANCEL, "Cancel", "n2");
  return { type: "inspa:select", version: PROTOCOL_VERSION, ...b, multi: [a, b] };
};
function post(data: unknown) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data, origin: APP }));
  });
}

const SPACING: Recipe = { name: "8px spacing", prompt: "Tighten the spacing to the 8px scale" };
const OPTIONS: Recipe = { name: "Three takes", prompt: "Give me 3 options for a calmer look" };

function mockApi(initial: Recipe[] = [SPACING, OPTIONS]) {
  let stored = [...initial];
  return {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    edit: vi.fn(async (_req: EditRequest) => ({ ok: true, message: "ok", files: [] as string[] })),
    getRecipes: vi.fn(async () => stored),
    saveRecipe: vi.fn(async (r: Recipe) => (stored = [...stored, r])),
  } satisfies InspaApi;
}

async function setup(api = mockApi()) {
  render(<App api={api} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  return api;
}
const input = () => screen.getByLabelText("Describe the change") as HTMLInputElement;
const recipes = () => within(screen.getByTestId("recipes"));

describe("prompt recipes", () => {
  it("fills the prompt from a recipe, editable, and sends it for a single selection", async () => {
    const api = await setup();
    post(single());
    fireEvent.click(recipes().getByRole("button", { name: "8px spacing" }));
    expect(input().value).toBe(SPACING.prompt);
    fireEvent.change(input(), { target: { value: `${SPACING.prompt} on mobile` } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalled());
    expect(api.edit.mock.calls[0]![0]).toMatchObject({ prompt: `${SPACING.prompt} on mobile` });
  });

  it("works with a multi-select", async () => {
    const api = await setup();
    post(multi());
    expect(screen.getByTestId("selection-list")).toBeTruthy();
    fireEvent.click(recipes().getByRole("button", { name: "8px spacing" }));
    expect(input().value).toBe(SPACING.prompt);
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalled());
    expect(api.edit.mock.calls[0]![0]).toMatchObject({ prompt: SPACING.prompt });
  });

  it("a 'Give me 3 options' recipe sets up 3 options", async () => {
    await setup();
    post(single());
    fireEvent.click(recipes().getByRole("button", { name: "Three takes" }));
    expect(input().value).toBe(OPTIONS.prompt);
    expect((screen.getByTestId("options-x3") as HTMLButtonElement).dataset.value).toBe("3");
    expect(screen.getByRole("button", { name: "Create 3" })).toBeTruthy();
  });

  it("saves the current prompt as a recipe and shows it", async () => {
    const api = await setup(mockApi([]));
    post(single());
    expect(recipes().getByRole("button", { name: "Save as recipe" }).hasAttribute("disabled")).toBe(true);
    fireEvent.change(input(), { target: { value: "Match the empty-state pattern" } });
    fireEvent.click(recipes().getByRole("button", { name: "Save as recipe" }));
    fireEvent.change(recipes().getByLabelText("Recipe name"), { target: { value: "Empty state" } });
    fireEvent.keyDown(recipes().getByLabelText("Recipe name"), { key: "Enter" });
    await waitFor(() => expect(api.saveRecipe).toHaveBeenCalledWith({ name: "Empty state", prompt: "Match the empty-state pattern" }));
    expect(api.edit).not.toHaveBeenCalled();
    expect(await recipes().findByRole("button", { name: "Empty state" })).toBeTruthy();
    expect(recipes().getByRole("status").textContent).toContain("inspa.config.json");
  });

  it("lists recipes in the command palette as 'Recipe: <name>'", async () => {
    await setup();
    post(single());
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const pal = within(screen.getByTestId("command-palette"));
    fireEvent.change(pal.getByRole("combobox"), { target: { value: "recipe 8px" } });
    const first = pal.getByRole("option", { selected: true });
    expect(first.textContent).toContain("Recipe: 8px spacing");
    fireEvent.click(first);
    expect(input().value).toBe(SPACING.prompt);
  });

  it("the client reads and posts /api/recipes", async () => {
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) =>
      new Response(JSON.stringify({ recipes: init?.method === "POST" ? [SPACING, { name: "x", prompt: "y" }] : [SPACING, { bad: 1 }] }), {
        headers: { "content-type": "application/json" },
      }),
    );
    const client = createApi("", fetchImpl as unknown as typeof fetch);
    expect(await client.getRecipes!()).toEqual([SPACING]);
    expect(await client.saveRecipe!({ name: "x", prompt: "y" })).toHaveLength(2);
    expect(fetchImpl.mock.calls[1]![1]).toMatchObject({ method: "POST", body: JSON.stringify({ name: "x", prompt: "y" }) });
  });
});
