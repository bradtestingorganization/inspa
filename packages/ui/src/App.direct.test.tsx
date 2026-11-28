import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type EditRequest, type InspaApi, type StyleEditRequest, type TailwindEditRequest } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION, type SelectMessage } from "./protocol.js";
import { registerTokenFallbacks } from "./tokens.js";

afterEach(() => {
  cleanup();
  localStorage.clear();
  registerTokenFallbacks([]);
});

const APP = "http://localhost:5173";
const SRC = "src/Card.tsx:6:7";

const TOKENS = [
  { name: "--space-1", value: "4px", file: "src/tokens.css" },
  { name: "--space-2", value: "8px", file: "src/tokens.css" },
  { name: "--space-3", value: "12px", file: "src/tokens.css" },
  { name: "--color-ink", value: "#0e0f12", file: "src/tokens.css" },
  { name: "--color-danger", value: "#b42318", file: "src/tokens.css" },
  { name: "--font-size-md", value: "14px", file: "src/tokens.css" },
  { name: "--font-size-lg", value: "18px", file: "src/tokens.css" },
];

const COMPUTED = {
  padding: "8px",
  margin: "0px",
  gap: "normal",
  display: "block",
  "font-size": "14px",
  "font-weight": "400",
  color: "rgb(14, 15, 18)",
  "background-color": "rgba(0, 0, 0, 0)",
  "border-radius": "0px",
};

function selectMsg(over: Partial<SelectMessage> = {}): SelectMessage {
  return {
    type: "inspa:select",
    version: PROTOCOL_VERSION,
    src: SRC,
    source: { file: "src/Card.tsx", line: 6, column: 7 },
    component: "Card",
    tag: "h2",
    props: {},
    rect: { x: 0, y: 0, width: 10, height: 10 },
    label: "<h2> src/Card.tsx:6",
    text: "Invoices",
    ...over,
  };
}

function post(data: unknown) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data, origin: APP }));
  });
}

type Mocked = InspaApi & {
  edit: ReturnType<typeof vi.fn>;
  styleEdit: ReturnType<typeof vi.fn>;
  tailwindEdit: ReturnType<typeof vi.fn>;
  getTokens: ReturnType<typeof vi.fn>;
};

function mockApi(over: Partial<Record<"styleEdit" | "tailwindEdit" | "getTailwind" | "getDirectSupport", unknown>> = {}): Mocked {
  return {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    getTokens: vi.fn(async () => ({ files: [], tokens: TOKENS })),
    styleEdit: vi.fn(async (_req: StyleEditRequest) => ({ files: ["src/Card.css"], message: ".card-title padding: var(--space-2) → var(--space-3) (Card.css)" })),
    tailwindEdit: vi.fn(async (_req: TailwindEditRequest) => ({ files: ["src/Card.tsx"], message: "<h2> p-2 → p-3 (Tailwind classes)", offSystem: [] })),
    edit: vi.fn(async () => ({ ok: true, files: ["src/Card.css"], message: "Done" })),
    ...over,
  } as unknown as Mocked;
}

async function setup(api: Mocked, over: Partial<SelectMessage> = {}) {
  render(<App api={api} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  post({ type: "inspa:computed-style", version: PROTOCOL_VERSION, src: SRC, style: COMPUTED, ...(over.usage ? { usage: over.usage } : {}) });
  post(selectMsg(over));
}

const input = () => screen.getByLabelText("Describe the change") as HTMLInputElement;
const type = (text: string) => fireEvent.change(input(), { target: { value: text } });
const send = () => fireEvent.submit(input().form!);
const chip = () => screen.queryByTestId("direct-chip");
const status = () => document.querySelector(".ip-status") as HTMLElement;

describe("Direct write from the composer (#1373)", () => {
  it("previews a recognised request in a chip, and sending writes it with no agent", async () => {
    const api = mockApi();
    await setup(api);
    expect(chip()).toBeNull();
    type("a bit more padding");
    expect((await screen.findByTestId("direct-chip")).textContent).toContain("padding: space-2 → space-3");
    expect(chip()!.textContent).toContain("Direct write");
    send();
    await waitFor(() => expect(api.styleEdit).toHaveBeenCalledTimes(1));
    expect(api.styleEdit.mock.calls[0]![0]).toEqual({
      src: SRC,
      changes: [{ prop: "padding", value: "var(--space-3)", token: "--space-3", from: "8px" }],
      direct: "a bit more padding",
    });
    await waitFor(() => expect(status().getAttribute("data-state")).toBe("done"));
    expect(status().textContent).toContain("Direct write: .card-title padding");
    expect(api.edit).not.toHaveBeenCalled();
    expect(api.tailwindEdit).not.toHaveBeenCalled();
    expect(input().value).toBe("");
    expect(chip()).toBeNull();
  });

  it("a named token: use color-danger on a text element", async () => {
    const api = mockApi();
    await setup(api);
    type("use color-danger");
    expect((await screen.findByTestId("direct-chip")).textContent).toContain("color: color-ink → color-danger");
    send();
    await waitFor(() => expect(api.styleEdit).toHaveBeenCalledTimes(1));
    expect((api.styleEdit.mock.calls[0]![0] as StyleEditRequest).changes).toEqual([
      { prop: "color", value: "var(--color-danger)", token: "--color-danger", from: "rgb(14, 15, 18)" },
    ]);
  });

  it("Ctrl/⌘+Enter sends the same text to the agent", async () => {
    const api = mockApi();
    await setup(api);
    type("more padding");
    await screen.findByTestId("direct-chip");
    fireEvent.keyDown(input(), { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    expect((api.edit.mock.calls[0]![0] as EditRequest).prompt).toBe("more padding");
    expect(api.styleEdit).not.toHaveBeenCalled();
    // Only that one send was forced: the next plain request is a direct write again.
    await waitFor(() => expect(input().disabled).toBe(false));
    type("less padding");
    await screen.findByTestId("direct-chip");
    send();
    await waitFor(() => expect(api.styleEdit).toHaveBeenCalledTimes(1));
    expect(api.edit).toHaveBeenCalledTimes(1);
  });

  it("anything else goes to the agent as before, with no chip and no token lookup", async () => {
    const api = mockApi();
    await setup(api);
    await act(async () => {});
    // The Design tab's token chips (Ink v8) load the tokens once on their own; typing must not look them up.
    const loaded = (api.getTokens as ReturnType<typeof vi.fn>).mock.calls.length;
    for (const text of ["make it pop", "bigger and bolder", "more padding on mobile", "lighter"]) {
      type(text);
      await act(async () => {});
      expect(chip(), text).toBeNull();
    }
    expect((api.getTokens as ReturnType<typeof vi.fn>).mock.calls.length).toBe(loaded);
    send();
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    expect((api.edit.mock.calls[0]![0] as EditRequest).prompt).toBe("lighter");
    expect(api.styleEdit).not.toHaveBeenCalled();
  });

  it("a refusal (a shared class) hands the typed request to the agent, with a note", async () => {
    const api = mockApi({
      styleEdit: vi.fn(async () => {
        throw new ApiError(".note styles other elements too, so changing its rule would change them as well.", 422, "shared");
      }),
    });
    await setup(api);
    type("more padding");
    await screen.findByTestId("direct-chip");
    send();
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    expect((api.edit.mock.calls[0]![0] as EditRequest).prompt).toBe("more padding");
    expect(screen.getByText(/Not written directly: \.note styles other elements too/)).toBeTruthy();
  });

  it("a failure that isn't a refusal is shown, and the prompt stays", async () => {
    const api = mockApi({
      styleEdit: vi.fn(async () => {
        throw new ApiError("Another edit is still running. Wait for it to finish.", 409, "busy");
      }),
    });
    await setup(api);
    type("more padding");
    await screen.findByTestId("direct-chip");
    send();
    await waitFor(() => expect(status().getAttribute("data-state")).toBe("error"));
    expect(status().textContent).toContain("Couldn't write the change: Another edit is still running");
    expect(api.edit).not.toHaveBeenCalled();
    expect(input().value).toBe("more padding");
  });

  it("in a Tailwind project the write is the Inspector's class edit, marked direct", async () => {
    const tw = [
      { name: "--spacing-2", value: "8px", file: "tailwind" },
      { name: "--spacing-3", value: "12px", file: "tailwind" },
    ];
    const api = mockApi({ getTailwind: vi.fn(async () => ({ version: 4 as const, file: "src/index.css" })) });
    api.getTokens.mockImplementation(async () => ({ files: [], tokens: tw }));
    await setup(api);
    type("more padding");
    expect((await screen.findByTestId("direct-chip")).textContent).toContain("padding: spacing-2 → spacing-3");
    send();
    await waitFor(() => expect(api.tailwindEdit).toHaveBeenCalledTimes(1));
    expect(api.tailwindEdit.mock.calls[0]![0]).toEqual({
      items: [{ src: SRC, changes: [{ prop: "padding", value: "var(--spacing-3, 12px)", token: "--spacing-3" }] }],
      direct: "more padding",
    });
    expect(api.styleEdit).not.toHaveBeenCalled();
    expect(api.edit).not.toHaveBeenCalled();
  });

  it("a component instance in instance scope is not written directly", async () => {
    const api = mockApi();
    await setup(api, { usage: "src/Page.tsx:9:7" });
    type("more padding");
    await act(async () => {});
    expect(chip()).toBeNull();
    send();
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    expect(api.styleEdit).not.toHaveBeenCalled();
  });

  it("a server without the direct routes behaves as before", async () => {
    const api = mockApi({ styleEdit: undefined });
    await setup(api);
    type("more padding");
    await act(async () => {});
    expect(chip()).toBeNull();
    send();
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
  });

  it('while refining an agent prompt, a bare "bigger" may mean more of that: it goes to the agent', async () => {
    const api = mockApi();
    await setup(api);
    type("bigger");
    expect((await screen.findByTestId("direct-chip")).textContent).toContain("font-size:");
    type("add a soft shadow");
    send();
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(input().disabled).toBe(false));
    type("bigger");
    await act(async () => {});
    expect(chip()).toBeNull();
    // A request that names its property is still plain.
    type("bigger text");
    expect(await screen.findByTestId("direct-chip")).toBeTruthy();
  });

  // Agent only (#1493): the server says the selected element has no direct-write path.
  describe("Agent only (#1493)", () => {
    const SRC2 = "src/Card.tsx:9:7";
    const support = vi.fn(async (src: string) =>
      src === SRC ? { direct: false as const, reason: "shared", why: ".note styles other elements too, so changing its rule would change them as well." } : { direct: true as const },
    );
    const label = () => screen.queryByTestId("agent-only");

    it("says Agent only before anything is typed, shows no Direct write chip, and sends a plain request to the agent", async () => {
      const api = mockApi({ getDirectSupport: support });
      await setup(api);
      expect((await screen.findByTestId("agent-only")).textContent).toBe("Agent only");
      expect(input().value).toBe("");
      expect(input().disabled).toBe(false);
      expect(document.activeElement).not.toBe(label()); // it never takes focus from the composer
      await act(async () => {});
      const loaded = (api.getTokens as ReturnType<typeof vi.fn>).mock.calls.length; // the Design tab's chips (Ink v8)
      type("more padding");
      expect(input().value).toBe("more padding"); // typing is not blocked
      await act(async () => {});
      expect((api.getTokens as ReturnType<typeof vi.fn>).mock.calls.length).toBe(loaded); // no direct plan is made for it
      expect(chip()).toBeNull();
      expect(label()).not.toBeNull();
      send();
      await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
      expect((api.edit.mock.calls[0]![0] as EditRequest).prompt).toContain("more padding");
      expect(api.styleEdit).not.toHaveBeenCalled();
    });

    it("goes away when the selection changes to an element that can be written directly", async () => {
      const api = mockApi({ getDirectSupport: support });
      await setup(api);
      await screen.findByTestId("agent-only");
      post({ type: "inspa:computed-style", version: PROTOCOL_VERSION, src: SRC2, style: COMPUTED });
      post(selectMsg({ src: SRC2, source: { file: "src/Card.tsx", line: 9, column: 7 }, label: "<h2> src/Card.tsx:9" }));
      await waitFor(() => expect(label()).toBeNull());
      type("more padding");
      expect((await screen.findByTestId("direct-chip")).textContent).toContain("padding: space-2 → space-3");
      expect(label()).toBeNull();
    });
  });
});
