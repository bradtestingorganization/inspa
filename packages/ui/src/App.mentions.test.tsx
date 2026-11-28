/** Prompt @ mentions (#424): `@` opens a popup of tokens and components; keyboard or click inserts one. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditRequest, InspaApi } from "./api.js";
import { App } from "./App.js";
import type { CatalogComponent } from "./components.js";
import { PROTOCOL_VERSION, type SelectMessage } from "./protocol.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const select = (): SelectMessage => ({
  type: "inspa:select",
  version: PROTOCOL_VERSION,
  src: "src/ui/Button.tsx:5:3",
  source: { file: "src/ui/Button.tsx", line: 5, column: 3 },
  component: "Button",
  usage: "src/billing/InvoicesPage.tsx:33:13",
  tag: "button",
  props: {},
  rect: { x: 0, y: 0, width: 10, height: 10 },
  label: "<Button> src/ui/Button.tsx:5",
  text: "Save",
  nodeId: "n1",
});
const comp = (name: string, file: string): CatalogComponent => ({
  name,
  file,
  line: 1,
  folder: "src/components",
  shared: true,
  props: [],
  extends: [],
  uses: 2,
});

function mockApi() {
  return {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    edit: vi.fn(async (_req: EditRequest) => ({ ok: true, message: "ok", files: [] as string[] })),
    getTokens: vi.fn(async () => ({
      files: ["src/tokens.css"],
      tokens: [
        { name: "--color-accent", value: "#2b59ff", file: "src/tokens.css" },
        { name: "--color-danger", value: "#d93636", file: "src/tokens.css" },
        { name: "--space-2", value: "8px", file: "src/tokens.css" },
      ],
    })),
    getComponents: vi.fn(async () => [comp("Button", "src/components/Button.tsx"), comp("Card", "src/components/Card.tsx")]),
  } satisfies InspaApi;
}

async function setup() {
  const api = mockApi();
  render(<App api={api} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data: select(), origin: APP }));
  });
  await act(async () => {});
  return api;
}
const input = () => screen.getByLabelText("Describe the change") as HTMLInputElement;
const type = (value: string) => {
  input().focus();
  fireEvent.change(input(), { target: { value, selectionStart: value.length, selectionEnd: value.length } });
};
const options = () => within(screen.getByTestId("mention-popup")).queryAllByRole("option");

describe("prompt @ mentions", () => {
  it("opens on @, filters, and inserts a token with the keyboard; the prompt sends it as text", async () => {
    const api = await setup();
    type("make it @col");
    await waitFor(() => expect(options().map((o) => o.textContent)).toEqual(["@color-accent#2b59ff", "@color-danger#d93636"]));
    expect(options()[0]!.getAttribute("aria-selected")).toBe("true");
    expect(input().getAttribute("aria-activedescendant")).toBe(options()[0]!.id);
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    expect(options()[1]!.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(input().value).toBe("make it @color-danger ");
    expect(screen.queryByTestId("mention-popup")).toBeNull();
    expect(api.edit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalled());
    expect(api.edit.mock.calls[0]![0]).toMatchObject({ prompt: "make it @color-danger" });
  });

  it("lists Library components and inserts one on click", async () => {
    await setup();
    type("use @ca");
    await waitFor(() => expect(options().map((o) => o.textContent)).toEqual(["◇@Cardsrc/components/Card.tsx"]));
    fireEvent.mouseDown(options()[0]!);
    expect(input().value).toBe("use @Card ");
  });

  it("puts the caret after the pick at once, so keys typed right after it land there (#514)", async () => {
    await setup();
    // Caret right after `@col`, mid-prompt.
    input().focus();
    fireEvent.change(input(), { target: { value: "make @col bold", selectionStart: 9, selectionEnd: 9 } });
    await waitFor(() => expect(options()).toHaveLength(2));
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(input().value).toBe("make @color-accent bold");
    // Synchronously, not on a later animation frame.
    expect(input().selectionStart).toBe(18);
    expect(document.activeElement).toBe(input());
    // Keep typing before the next frame: the caret must not jump back afterwards.
    fireEvent.change(input(), { target: { value: "make @color-accent  bold", selectionStart: 19, selectionEnd: 19 } });
    await act(() => new Promise<void>((r) => requestAnimationFrame(() => r())));
    expect(input().value).toBe("make @color-accent  bold");
    expect(input().selectionStart).toBe(19);
  });

  it("a mouse pick followed by fast typing keeps the typed text after the mention (#514)", async () => {
    await setup();
    type("make the header @color-accent like the @Ca");
    await waitFor(() => expect(options()).toHaveLength(1));
    fireEvent.mouseDown(options()[0]!);
    const picked = "make the header @color-accent like the @Card ";
    expect(input().value).toBe(picked);
    expect(input().selectionStart).toBe(picked.length);
    fireEvent.change(input(), { target: { value: picked + "x", selectionStart: picked.length + 1, selectionEnd: picked.length + 1 } });
    await act(() => new Promise<void>((r) => requestAnimationFrame(() => r())));
    expect(input().selectionStart).toBe(picked.length + 1);
  });

  it("Esc closes the popup without clearing the prompt", async () => {
    await setup();
    type("@sp");
    await waitFor(() => expect(options()).toHaveLength(1));
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(screen.queryByTestId("mention-popup")).toBeNull();
    expect(input().value).toBe("@sp");
    expect(screen.getByTestId("selection-chip").textContent).toContain("Button");
  });

  it("says when nothing matches and lets Enter submit", async () => {
    const api = await setup();
    type("hi @zzz");
    await waitFor(() => expect(screen.getByTestId("mention-popup").textContent).toBe("No matching token or component"));
    fireEvent.submit(input().form!);
    await waitFor(() => expect(api.edit).toHaveBeenCalled());
  });
});

describe("New token (#494) reaches @ mentions", () => {
  it("a token kept from the Tokens tab's + New token is offered by the next @", async () => {
    const api = mockApi();
    const tokens = [
      { name: "--color-accent", value: "#2b59ff", file: "src/tokens.css" },
      { name: "--space-2", value: "8px", file: "src/tokens.css" },
    ];
    api.getTokens.mockImplementation(async () => ({ files: ["src/tokens.css"], tokens: [...tokens] }) as never);
    const addToken = vi.fn(async (t: { name: string; value: string; kind?: string }) => {
      tokens.push({ name: t.name, value: t.value, file: "src/tokens.css" });
      return { tokensFile: "src/tokens.css" };
    });
    render(<App api={{ ...api, addToken }} search="" />);
    await screen.findByTitle("Your app");
    await act(async () => {});
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: select(), origin: APP }));
    });
    await act(async () => {});
    type("make it @col");
    await waitFor(() => expect(options().map((o) => o.textContent)).toEqual(["@color-accent#2b59ff"]));
    type("");

    fireEvent.click(screen.getByRole("tab", { name: "System" }));
    fireEvent.click(await screen.findByRole("button", { name: "New color token" }));
    fireEvent.change(screen.getByLabelText("New token name"), { target: { value: "--color-brand-2" } });
    fireEvent.change(screen.getByLabelText("New token value"), { target: { value: "#7c3aed" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Keep" })));
    expect(addToken).toHaveBeenCalledWith({ name: "--color-brand-2", value: "#7c3aed", kind: "color" });
    expect(await screen.findByText("--color-brand-2")).toBeTruthy();

    type("make it @col");
    await waitFor(() => expect(options().map((o) => o.textContent)).toEqual(["@color-accent#2b59ff", "@color-brand-2#7c3aed"]));
  });
});
