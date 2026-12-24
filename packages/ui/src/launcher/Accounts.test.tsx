// The agents the chat can run, as Home, Agents and the message box show them (@inspa/editor/settings Accounts.tsx).
import { act, cleanup, fireEvent, render, screen as page, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountRows, SignIn, useAccounts } from "@inspa/editor/settings";
import type { AgentAccount, SetupApi } from "@inspa/editor/settings";

const CLAUDE: AgentAccount = { id: "claude", name: "Claude Code", inUse: true, state: "signed-out", detail: "Not signed in" };
const CODEX: AgentAccount = {
  id: "codex",
  name: "Codex",
  inUse: false,
  state: "missing",
  detail: "Not on this computer yet",
  canGet: false,
  link: "https://get.example.test",
};

function fakeApi(first: AgentAccount[]) {
  let now = first;
  const onAccount = vi.fn(async () => now);
  return { api: { accounts: async () => now, onAccount } as unknown as SetupApi, onAccount, set: (next: AgentAccount[]) => void (now = next) };
}
const Rows = ({ api }: { api: SetupApi }) => <AccountRows accounts={useAccounts(api)} />;
const claude = (more: Partial<AgentAccount>) => ({ ...CLAUDE, ...more });

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the agents the chat can run", () => {
  it("says it is checking, then offers what each one needs", async () => {
    const { api, onAccount } = fakeApi([CLAUDE, CODEX]);
    render(<Rows api={api} />);
    expect(page.getByText("Checking Claude Code and Codex…")).toBeTruthy();
    fireEvent.click(await page.findByRole("button", { name: "Sign in: Claude Code" }));
    await waitFor(() => expect(onAccount).toHaveBeenCalledWith("sign-in", "claude", undefined));
    expect(page.getByRole<HTMLAnchorElement>("link", { name: "Get Codex" }).href).toBe("https://get.example.test/");
    expect(page.getByRole("button", { name: "Check again" })).toBeTruthy();
  });

  it("waiting: the page's link, the code, and Cancel", async () => {
    const { api, onAccount } = fakeApi([
      claude({ state: "waiting", detail: "Finish signing in in your browser", url: "https://page.example.test", takesCode: true }),
    ]);
    render(<Rows api={api} />);
    expect((await page.findByRole<HTMLAnchorElement>("link", { name: "Open the sign-in page" })).href).toBe("https://page.example.test/");
    fireEvent.change(page.getByLabelText("Code from the page"), { target: { value: " abc " } });
    await act(async () => fireEvent.click(page.getByRole("button", { name: "Continue" })));
    expect(onAccount).toHaveBeenCalledWith("code", "claude", "abc");
    await act(async () => fireEvent.click(page.getByRole("button", { name: "Cancel: Claude Code" })));
    expect(onAccount).toHaveBeenLastCalledWith("cancel", "claude", undefined);
  });

  it("signing out says it is for the whole computer first", async () => {
    const { api, onAccount } = fakeApi([claude({ state: "ready", detail: "Signed in", canSignOut: true }), { ...CODEX, state: "ready", detail: "Signed in" }]);
    render(<Rows api={api} />);
    fireEvent.click(await page.findByRole("button", { name: "Sign out: Claude Code" }));
    expect(page.getByText(/everywhere on this computer/)).toBeTruthy();
    expect(onAccount).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(page.getByRole("button", { name: "Sign out" })));
    expect(onAccount).toHaveBeenCalledWith("sign-out", "claude", undefined);
    await act(async () => fireEvent.click(page.getByRole("button", { name: "Use this: Codex" })));
    expect(onAccount).toHaveBeenLastCalledWith("use", "codex", undefined);
  });
});

const OPENCODE: AgentAccount = {
  id: "opencode",
  name: "OpenCode",
  inUse: false,
  state: "no-key",
  detail: "Many models",
  service: true,
  link: "https://key.example.test",
};

describe("another AI, with the person's own key", () => {
  it("is out of the way until asked for; a refused key says why and stays to be mended", async () => {
    const { api, onAccount } = fakeApi([CLAUDE, OPENCODE]);
    render(<Rows api={api} />);
    fireEvent.click(await page.findByRole("button", { name: "Choose" }));
    fireEvent.click(page.getByRole("button", { name: "Add a key: OpenCode" }));
    const field = page.getByLabelText<HTMLInputElement>("OpenCode API key");
    expect(field.type).toBe("password");
    onAccount.mockRejectedValueOnce(new Error("OpenCode didn't accept this key."));
    fireEvent.change(field, { target: { value: " abc " } });
    await act(async () => fireEvent.click(page.getByRole("button", { name: "Add" })));
    expect(onAccount).toHaveBeenCalledWith("key", "opencode", "abc");
    expect(page.getByRole("alert").textContent).toBe("OpenCode didn't accept this key.");
    onAccount.mockResolvedValueOnce([CLAUDE, { ...OPENCODE, state: "ready", inUse: true, detail: "Runs on your own key", canSignOut: true }]);
    await act(async () => fireEvent.click(page.getByRole("button", { name: "Add" })));
    expect(page.queryByLabelText("OpenCode API key")).toBeNull();
    fireEvent.click(page.getByRole("button", { name: "Remove key: OpenCode" }));
    expect(page.getByText(/deletes the key from this computer/)).toBeTruthy();
  });

  it("at the message box: goes on once one is added, not before", async () => {
    const ready = claude({ state: "ready", detail: "Signed in" });
    const { api, onAccount } = fakeApi([ready, OPENCODE]);
    const onReady = vi.fn();
    render(<SignIn api={api} line="" more onReady={onReady} onClose={() => {}} />);
    fireEvent.click(await page.findByRole("button", { name: "Add a key: OpenCode" }));
    expect(onReady).not.toHaveBeenCalled();
    fireEvent.change(page.getByLabelText("OpenCode API key"), { target: { value: "abc" } });
    onAccount.mockResolvedValueOnce([
      { ...ready, inUse: false },
      { ...OPENCODE, state: "ready", inUse: true, detail: "" },
    ]);
    await act(async () => fireEvent.click(page.getByRole("button", { name: "Add" })));
    expect(onReady).toHaveBeenCalledTimes(1);
  });
});

describe("signing in at the message box", () => {
  it("goes on once the agent in use is ready", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { api, set } = fakeApi([claude({ state: "waiting", detail: "Opening your browser" })]);
    const onReady = vi.fn();
    render(<SignIn api={api} line="" onReady={onReady} onClose={() => {}} />);
    await page.findByText("Opening your browser");
    expect(onReady).not.toHaveBeenCalled();
    set([claude({ state: "ready", detail: "Signed in" })]);
    await act(() => vi.advanceTimersByTimeAsync(1100));
    expect(onReady).toHaveBeenCalledTimes(1);
  });

  it("after a message was refused, an agent that says it is signed in is signed in to again first", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const ready = claude({ state: "ready", detail: "Signed in", canSignOut: true });
    const { api, set } = fakeApi([ready]);
    const onReady = vi.fn();
    render(<SignIn api={api} line="" refused onReady={onReady} onClose={() => {}} />);
    const again = await page.findByRole("button", { name: "Sign in again: Claude Code" });
    expect(onReady).not.toHaveBeenCalled();
    set([claude({ state: "waiting", detail: "Opening your browser" })]);
    await act(async () => fireEvent.click(again));
    set([ready]);
    await act(() => vi.advanceTimersByTimeAsync(1100));
    expect(onReady).toHaveBeenCalledTimes(1);
  });
});
