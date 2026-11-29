import { act, cleanup, fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type EditRequest, type EditResult, type InspaApi, type SetupInfo, setupNotices } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION, type SelectMessage } from "./protocol.js";
import { openPanel, panelTab } from "./test/panels.js";

afterEach(cleanup);

const APP = "http://localhost:5173";

function selectMsg(over: Partial<SelectMessage> = {}): SelectMessage {
  return {
    type: "inspa:select",
    version: PROTOCOL_VERSION,
    src: "src/billing/InvoiceTable.tsx:42:7",
    source: { file: "src/billing/InvoiceTable.tsx", line: 42, column: 7 },
    component: "InvoiceTable",
    tag: "td",
    props: {},
    rect: { x: 0, y: 0, width: 10, height: 10 },
    label: "<InvoiceTable> src/billing/InvoiceTable.tsx:42",
    text: "Northwind",
    ...over,
  };
}

function post(data: unknown, origin = APP) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data, origin }));
  });
}

function mockApi(edit?: (req: EditRequest) => Promise<EditResult>): InspaApi & { edit: ReturnType<typeof vi.fn> } {
  return {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    edit: vi.fn(edit ?? (async () => ({ ok: true }))),
  };
}

async function renderApp(api: InspaApi = mockApi()) {
  render(<App api={api} search="" />);
  await screen.findByTitle("Your app");
  // The iframe can be in the DOM before React runs the effect that adds the
  // window "message" listener; flush effects so post() is never dropped.
  await act(async () => {});
  return api;
}

/**
 * Runs `start` and resolves with `read()` taken at the first commit that shows the error state: what is on
 * screen in that frame. A failed edit puts back what it cleared in that same commit (#584); a later commit
 * would show the error without it for a frame, and a plain waitFor would only catch that under load.
 */
async function atFirstError<T>(start: () => void, read: () => T): Promise<T> {
  let seen: { value: T } | null = null;
  const observer = new MutationObserver(() => {
    if (!seen && screen.queryByRole("status")?.getAttribute("data-state") === "error") seen = { value: read() };
  });
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  try {
    start();
    await waitFor(() => expect(seen).not.toBeNull());
  } finally {
    observer.disconnect();
  }
  return seen!.value;
}

const input = () => screen.getByLabelText("Describe the change") as HTMLInputElement;
const submit = () => screen.getByRole("button", { name: /apply|editing/i }) as HTMLButtonElement;

describe("App shell", () => {
  it("shows the app from /api/config in an iframe, with top bar and prompt bar", async () => {
    await renderApp();
    expect(screen.getByTitle("Your app").getAttribute("src")).toBe(APP);
    expect(screen.getByTestId("app-url").textContent).toBe(APP);
    expect(screen.getByRole("button", { name: /select/i }).getAttribute("aria-pressed")).toBe("true");
    expect(input().placeholder).toBe("Describe the change…");
  });

  it("falls back to ?app= when /api/config is unavailable", async () => {
    const api: InspaApi = { getConfig: () => Promise.reject(new Error("404")), edit: vi.fn() };
    render(<App api={api} search="?app=http://localhost:4000" />);
    expect((await screen.findByTitle("Your app")).getAttribute("src")).toBe("http://localhost:4000");
  });

  it("explains what to do when there is no app URL", async () => {
    const api: InspaApi = { getConfig: () => Promise.reject(new Error("404")), edit: vi.fn() };
    render(<App api={api} search="" />);
    expect((await screen.findByRole("alert")).textContent).toContain("?app=");
  });
});

describe("selection", () => {
  it("disables the prompt until something is selected", async () => {
    await renderApp();
    expect(input().disabled).toBe(true);
    expect(submit().disabled).toBe(true);
  });

  it("shows the chip <Component> path:line on inspa:select", async () => {
    await renderApp();
    post(selectMsg());
    expect(screen.getByTestId("selection-chip").textContent).toContain("<InvoiceTable> src/billing/InvoiceTable.tsx:42");
    expect(input().disabled).toBe(false);
    fireEvent.change(input(), { target: { value: "make it blue" } });
    expect(submit().disabled).toBe(false);
  });

  it("ignores messages from other origins and unknown versions", async () => {
    await renderApp();
    post(selectMsg(), "http://evil.example");
    post({ ...selectMsg(), version: 99 });
    post({ type: "something-else" });
    expect(screen.getByTestId("selection-chip").textContent).toBe("Click an element in your app");
    expect(input().disabled).toBe(true);
  });

  it("clears on inspa:deselect", async () => {
    await renderApp();
    post(selectMsg());
    post({ type: "inspa:deselect", version: PROTOCOL_VERSION });
    expect(input().disabled).toBe(true);
  });

  it("a restored select (after hot reload) updates the chip but keeps the edit result (#128)", async () => {
    await renderApp(mockApi(async () => ({ ok: true, message: "Edited InvoiceTable.tsx" })));
    post(selectMsg());
    fireEvent.change(input(), { target: { value: "more padding" } });
    await act(async () => fireEvent.click(submit()));
    expect(screen.getByRole("status").textContent).toBe("Edited InvoiceTable.tsx");
    post(selectMsg({ restored: "moved", src: "src/billing/InvoiceTable.tsx:44:7", source: { file: "src/billing/InvoiceTable.tsx", line: 44, column: 7 } }));
    expect(screen.getByTestId("selection-chip").textContent).toContain("InvoiceTable.tsx:44");
    expect(screen.getByRole("status").textContent).toBe("Edited InvoiceTable.tsx");
    expect(input().disabled).toBe(false);
  });

  it("shows a reselect hint on inspa:selection-lost, cleared by the next select", async () => {
    await renderApp();
    post(selectMsg());
    post({
      type: "inspa:selection-lost",
      version: PROTOCOL_VERSION,
      previous: { src: "src/billing/InvoiceTable.tsx:42:7", component: "InvoiceTable", label: "<InvoiceTable> src/billing/InvoiceTable.tsx:42" },
    });
    expect(screen.getByTestId("selection-chip").textContent).toBe("Selection changed after the edit, click to reselect");
    expect(input().disabled).toBe(true);
    post(selectMsg());
    expect(screen.getByTestId("selection-chip").textContent).toContain("<InvoiceTable>");
  });

  it("keeps submit disabled for a blank prompt", async () => {
    await renderApp();
    post(selectMsg());
    fireEvent.change(input(), { target: { value: "   " } });
    expect(submit().disabled).toBe(true);
  });
});

describe("submit", () => {
  it("POSTs { selection, prompt } and shows pending then done", async () => {
    let resolve!: (r: EditResult) => void;
    const api = mockApi(() => new Promise((r) => (resolve = r)));
    await renderApp(api);
    post(selectMsg());
    fireEvent.change(input(), { target: { value: "make the amount bold" } });
    fireEvent.click(submit());

    expect(api.edit).toHaveBeenCalledTimes(1);
    const req = api.edit.mock.calls[0]![0] as EditRequest;
    expect(req.prompt).toBe("make the amount bold");
    expect(req.selection.src).toBe("src/billing/InvoiceTable.tsx:42:7");
    expect(req.selection.component).toBe("InvoiceTable");
    expect(req.selection).not.toHaveProperty("type");

    expect(screen.getByRole("status").getAttribute("data-state")).toBe("pending");
    expect(submit().disabled).toBe(true);

    await act(async () => resolve({ ok: true, message: "Edited InvoiceTable.tsx" }));
    expect(screen.getByRole("status").textContent).toBe("Edited InvoiceTable.tsx");
    expect(input().value).toBe("");
  });

  it("shows the error when the edit fails, keeping the prompt", async () => {
    const api = mockApi(async () => {
      throw new Error("agent crashed");
    });
    await renderApp(api);
    post(selectMsg());
    fireEvent.change(input(), { target: { value: "x" } });
    expect(
      await atFirstError(
        () => fireEvent.click(submit()),
        () => input().value,
      ),
    ).toBe("x");
    expect(screen.getByRole("status").textContent).toContain("agent crashed");
    expect(input().value).toBe("x");
  });
});

describe("select parent / child (#129)", () => {
  it("forwards Alt+ArrowUp / Alt+ArrowDown to the app as inspa:navigate", async () => {
    await renderApp();
    const frame = screen.getByTitle("Your app") as HTMLIFrameElement;
    const spy = vi.spyOn(frame.contentWindow!, "postMessage");
    fireEvent.keyDown(window, { key: "ArrowUp", altKey: true });
    expect(spy).not.toHaveBeenCalled(); // nothing selected yet
    post(selectMsg());
    expect(screen.getByTestId("selection-chip")).toBeTruthy();
    fireEvent.keyDown(window, { key: "ArrowUp", altKey: true });
    expect(spy).toHaveBeenLastCalledWith({ type: "inspa:navigate", version: PROTOCOL_VERSION, to: "parent" }, APP);
    fireEvent.keyDown(window, { key: "ArrowDown", altKey: true });
    expect(spy).toHaveBeenLastCalledWith({ type: "inspa:navigate", version: PROTOCOL_VERSION, to: "child" }, APP);
    spy.mockClear();
    fireEvent.keyDown(input(), { key: "ArrowUp", altKey: true });
    expect(spy).not.toHaveBeenCalled(); // text fields keep their own Alt+Arrow
  });
});

describe("select-mode toggle", () => {
  it("posts inspa:mode to the app iframe, also in reply to inspa:ready", async () => {
    await renderApp();
    const frame = screen.getByTitle("Your app") as HTMLIFrameElement;
    const spy = vi.spyOn(frame.contentWindow!, "postMessage");
    post({ type: "inspa:ready", version: PROTOCOL_VERSION, url: APP });
    expect(spy).toHaveBeenLastCalledWith({ type: "inspa:mode", version: PROTOCOL_VERSION, on: true }, APP);
    fireEvent.click(screen.getByRole("button", { name: "Interact" }));
    // A switch also clears the selection (#523): the mode goes first, then inspa:clear.
    expect(spy.mock.calls.slice(-2)).toEqual([
      [{ type: "inspa:mode", version: PROTOCOL_VERSION, on: false }, APP],
      [{ type: "inspa:clear", version: PROTOCOL_VERSION }, APP],
    ]);
    expect(screen.getByTestId("tool-select").getAttribute("aria-pressed")).toBe("false");
    // Ink v8: the handles (Design mode) are a toggle in the Design tab, with a selection.
    fireEvent.click(screen.getByTestId("tool-select"));
    post(selectMsg());
    openPanel("Inspector");
    fireEvent.click(screen.getByRole("button", { name: /^Design\s*Handles/ }));
    expect(spy).toHaveBeenCalledWith({ type: "inspa:mode", version: PROTOCOL_VERSION, on: true, mode: "design" }, APP);
  });

  it("shows streamed progress and offers Cancel while editing", async () => {
    let finish!: (r: EditResult) => void;
    let onEvent!: (e: { type: string; [k: string]: unknown }) => void;
    const cancelEdit = vi.fn(async () => {});
    const api = {
      ...mockApi(),
      edit: vi.fn((_req: EditRequest, opts?: { onEvent?: typeof onEvent }) => {
        onEvent = opts!.onEvent!;
        return new Promise<EditResult>((r) => (finish = r));
      }),
      cancelEdit,
    };
    await renderApp(api);
    post(selectMsg());
    fireEvent.change(input(), { target: { value: "denser" } });
    fireEvent.click(submit());
    act(() => onEvent({ type: "context", summary: "<InvoiceTable> src/billing/InvoiceTable.tsx:42 · 12 tokens" }));
    expect(screen.getByRole("status").textContent).toBe("Context: <InvoiceTable> src/billing/InvoiceTable.tsx:42 · 12 tokens");
    act(() => onEvent({ type: "agent-output", event: { type: "status", message: "Editing InvoiceTable.tsx" } }));
    expect(screen.getByRole("status").textContent).toBe("Editing InvoiceTable.tsx");
    // Ink v8: the run strip just above the dock's bar shows the step, the time and Cancel.
    const strip = within(screen.getByTestId("dock")).getByTestId("run-strip");
    expect(within(strip).getByTestId("run-strip-step").textContent).toBe("Editing InvoiceTable.tsx");
    expect(within(strip).getByRole("button", { name: "Cancel" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(cancelEdit).toHaveBeenCalledTimes(1);
    await act(async () => finish({ ok: true, message: "done!" }));
    expect(screen.getByRole("status").textContent).toBe("done!");
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(screen.queryByTestId("run-strip")).toBeNull();
  });
});

describe("tokens panel", () => {
  it("is collapsed by default; opening it lists tokens and clicking one inserts var(--name) into the prompt", async () => {
    const api = {
      ...mockApi(),
      getTokens: vi.fn(async () => ({
        files: ["src/tokens.css"],
        tokens: [{ name: "--color-accent", value: "#2b59ff", file: "src/tokens.css" }],
      })),
    };
    await renderApp(api);
    // Tokens live in the left sidebar's Components tab (#209); Layers is the default tab.
    const toggle = panelTab("Components");
    expect(toggle.getAttribute("aria-selected")).toBe("false");
    expect(screen.queryByLabelText("Tokens")).toBeNull();

    post(selectMsg());
    fireEvent.change(input(), { target: { value: "make the button" } });
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-selected")).toBe("true");
    // The System view: a token opens to its details; Use in prompt inserts it.
    fireEvent.click(await screen.findByText("--color-accent"));
    fireEvent.click(within(screen.getByTestId("system-token-detail")).getByRole("button", { name: "Use in prompt" }));
    expect(input().value).toBe("make the button var(--color-accent)");
    expect(api.getTokens).toHaveBeenCalled(); // the panel, and the Design tab's chips (Ink v8)

    openPanel("Layers");
    expect(screen.queryByLabelText("Tokens")).toBeNull();
  });

  it("shows the empty-state hint when the project has no tokens", async () => {
    await renderApp({ ...mockApi(), getTokens: async () => ({ files: [], tokens: [] }) });
    openPanel("Components");
    expect((await screen.findByTestId("tokens-empty")).textContent).toContain("tokens.css");
  });
});

describe("first-run setup notices (#184)", () => {
  const notSignedIn: SetupInfo = {
    agent: "claude",
    signIn: { signedIn: false, message: "Claude Code isn't signed in yet, so prompts will fail.", fix: "Run `claude` in a terminal and sign in (once)." },
    browser: { state: "ready", browser: "Microsoft Edge" },
  };

  it("shows nothing about sign-in when Inspa opens signed out (#1453)", async () => {
    const api = { ...mockApi(), getSetup: vi.fn(async () => notSignedIn) };
    await renderApp(api);
    await waitFor(() => expect(api.getSetup).toHaveBeenCalled());
    expect(screen.queryByText(/signed in/)).toBeNull();
    expect(screen.queryByTestId("agent-failure-banner")).toBeNull();
  });

  it("the first prompt while signed out is not sent: the banner gives the fix, and Check again re-reads the status and sends it (#1453)", async () => {
    let info = notSignedIn;
    const api = { ...mockApi(async () => ({ ok: true, files: ["src/billing/InvoiceTable.tsx"] })), getSetup: vi.fn(async () => info) };
    await renderApp(api);
    post(selectMsg());
    fireEvent.change(input(), { target: { value: "more padding" } });
    await act(async () => fireEvent.click(submit()));
    const banner = await screen.findByTestId("agent-failure-banner");
    expect(banner.textContent).toContain("The agent is not signed in.");
    expect(banner.textContent).toContain("Run `claude` in a terminal and sign in (once).");
    expect(api.edit).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toContain("Not sent");
    // Signed in since, with no restart.
    info = { ...notSignedIn, signIn: { signedIn: true, message: "ok" } };
    const reads = api.getSetup.mock.calls.length;
    await act(async () => fireEvent.click(within(screen.getByTestId("agent-failure-banner")).getByRole("button", { name: "Check again" })));
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    expect(api.getSetup.mock.calls.length).toBeGreaterThan(reads);
    expect(api.edit.mock.calls[0]![0]).toMatchObject({ prompt: "more padding" });
    await waitFor(() => expect(screen.queryByTestId("agent-failure-banner")).toBeNull());
  });

  it("Check again acts on what it read: still signed out says so and sends nothing; a second Check again sends anyway (#1633)", async () => {
    const api = { ...mockApi(async () => ({ ok: true, files: ["src/billing/InvoiceTable.tsx"] })), getSetup: vi.fn(async () => notSignedIn) };
    await renderApp(api);
    post(selectMsg());
    fireEvent.change(input(), { target: { value: "more padding" } });
    await act(async () => fireEvent.click(submit()));
    await screen.findByTestId("agent-failure-banner");
    const reads = api.getSetup.mock.calls.length;
    await act(async () => fireEvent.click(within(screen.getByTestId("agent-failure-banner")).getByRole("button", { name: "Check again" })));
    await waitFor(() => expect(screen.getByTestId("agent-failure-banner").textContent).toContain("Still not signed in."));
    expect(api.getSetup.mock.calls.length).toBeGreaterThan(reads);
    expect(api.edit).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(within(screen.getByTestId("agent-failure-banner")).getByRole("button", { name: "Check again" })));
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
  });

  it("the banner's actions come right after the composer in the tab order, and nothing takes focus on its own (#1633)", async () => {
    const api = { ...mockApi(), getSetup: vi.fn(async () => notSignedIn) };
    await renderApp(api);
    post(selectMsg());
    fireEvent.change(input(), { target: { value: "more padding" } });
    input().focus();
    await act(async () => fireEvent.click(submit()));
    const banner = await screen.findByTestId("agent-failure-banner");
    input().focus();
    expect(document.activeElement).toBe(input());
    fireEvent.keyDown(input(), { key: "Tab" });
    expect(document.activeElement).toBe(within(banner).getByRole("button", { name: "Check again" }));
    fireEvent.keyDown(document.activeElement!, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(input());
  });

  it("shows nothing when signed in and the browser is ready", async () => {
    const api = {
      ...mockApi(),
      getSetup: vi.fn(async (): Promise<SetupInfo> => ({ ...notSignedIn, signIn: { signedIn: true, message: "ok" } })),
    };
    await renderApp(api);
    await waitFor(() => expect(api.getSetup).toHaveBeenCalled());
    expect(screen.queryByTestId("setup-notices")).toBeNull();
  });

  it("setupNotices: the download line, and the skipped-screenshots warning", () => {
    expect(
      setupNotices({ agent: "fake", signIn: null, browser: { state: "downloading", message: "Downloading the screenshot browser, one time, ~100 MB..." } }),
    ).toEqual([{ kind: "info", text: "Downloading the screenshot browser, one time, ~100 MB..." }]);
    expect(setupNotices({ agent: "fake", signIn: null, browser: { state: "unavailable", reason: "offline" } })[0]?.text).toBe(
      "Handoffs will skip screenshots: offline.",
    );
    expect(setupNotices({ agent: "fake", signIn: null, browser: { state: "checking" } })).toEqual([]);
  });
});

describe("design mode: pending changes (#190)", () => {
  const button = {
    src: "src/components/Button.tsx:9:10",
    usage: "src/billing/InvoicesPage.tsx:33:13",
    component: "Button",
    tag: "button",
  };

  it("collects style previews, Apply runs one edit at the instance call site and tells the overlay to drop its preview", async () => {
    const api = mockApi(async () => ({ ok: true, files: ["src/billing/InvoicesPage.tsx"] }));
    await renderApp(api);
    const frame = screen.getByTitle("Your app") as HTMLIFrameElement;
    const spy = vi.spyOn(frame.contentWindow!, "postMessage");
    // Ink v8: turn the handles on from the Design tab (it needs a selection; switching clears it).
    post(selectMsg({ ...button, source: { file: "src/components/Button.tsx", line: 9, column: 10 }, label: "<Button>" }));
    openPanel("Inspector");
    fireEvent.click(screen.getByRole("button", { name: /^Design\s*Handles/ }));
    post(selectMsg({ ...button, source: { file: "src/components/Button.tsx", line: 9, column: 10 }, label: "<Button>" }));
    post({
      type: "inspa:style-preview",
      version: PROTOCOL_VERSION,
      ...button,
      changes: [{ prop: "padding-left", value: "var(--space-5)", token: "--space-5" }],
    });
    const bar = screen.getByTestId("pending-changes");
    expect(bar.textContent).toContain("1 pending change");
    expect(bar.textContent).toContain("padding-left --space-5");

    fireEvent.click(screen.getByRole("button", { name: "Apply changes" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    const req = api.edit.mock.calls[0]![0] as EditRequest;
    expect(req.selection.src).toBe("src/billing/InvoicesPage.tsx:33:13");
    expect(req.selection.scope).toBe("instance");
    expect(req.prompt).toContain("- padding-left: var(--space-5) (token --space-5)");
    expect(spy).toHaveBeenCalledWith({ type: "inspa:discard-preview", version: PROTOCOL_VERSION }, APP);
    await waitFor(() => expect(screen.queryByTestId("pending-changes")).toBeNull());
    await waitFor(() => expect(screen.getByRole("status").getAttribute("data-state")).toBe("done"));
  });

  it("Discard clears the list and the overlay preview without editing", async () => {
    const api = mockApi();
    await renderApp(api);
    const frame = screen.getByTitle("Your app") as HTMLIFrameElement;
    const spy = vi.spyOn(frame.contentWindow!, "postMessage");
    post({ type: "inspa:reorder-preview", version: PROTOCOL_VERSION, ...button, beforeSrc: "src/billing/InvoicesPage.tsx:31:13", siblingComponent: "Button" });
    expect(screen.getByTestId("pending-changes").textContent).toContain("before <Button> InvoicesPage.tsx:31");
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(screen.queryByTestId("pending-changes")).toBeNull();
    expect(spy).toHaveBeenLastCalledWith({ type: "inspa:discard-preview", version: PROTOCOL_VERSION }, APP);
    expect(api.edit).not.toHaveBeenCalled();
  });

  it("keeps the changes when the edit fails", async () => {
    const api = mockApi(async () => {
      throw new Error("agent crashed");
    });
    await renderApp(api);
    post({ type: "inspa:style-preview", version: PROTOCOL_VERSION, ...button, changes: [{ prop: "width", value: "180px" }] });
    const apply = () => fireEvent.click(screen.getByRole("button", { name: "Apply changes" }));
    expect(await atFirstError(apply, () => screen.queryByTestId("pending-changes")?.textContent ?? "(no pending changes)")).toContain("width 180px");
    expect(screen.getByTestId("pending-changes").textContent).toContain("width 180px");
  });
});
