// Settings in the new editor (#586, master doc › E12 SF-1, C10): ⌘, opens the Settings sheet and Esc closes it with
// focus back on the opener; the mark menu's Connections opens it on Connections; the agents show connected, a cost
// cap goes out through saveSettings, Copy puts the exact MCP command on the clipboard; "I ship code" is remembered;
// a host section (#278's Client) gets its own tab; no git words with "I ship code" off.
import { Editor, MCP_COMMAND, createSessionStore, createViewStore, type ConnectionsInfo, type EditorCommands } from "@inspa/editor";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { COST_CAP_NOT_STORED, connectionsCommands } from "./connectionsHost.js";

afterEach(() => {
  cleanup();
  localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
});

const INFO: ConnectionsInfo = {
  agents: [
    { id: "fake", name: "Fake agent", connected: true, detail: "Over MCP · runs your prompts by default", spentToday: 0.5 },
    { id: "codex", name: "Codex", connected: false },
  ],
  defaultAgent: "fake",
  costCaps: { fake: 5 },
  mcp: "running",
  extensions: [{ name: "no-raw-hex", kind: "check" }],
};

function mount(commands: EditorCommands = {}, extra?: Parameters<typeof Editor>[0]["settingsSections"]) {
  const session = createSessionStore({ project: "Ledgerly", app: { state: "running", url: "http://localhost:5173" } });
  const view = createViewStore({ reducedMotion: true });
  render(<Editor session={session} view={view} commands={commands} settingsSections={extra} />);
  return { view };
}

const GIT = /\b(PR|pull request|branch|commit|push|merge|rebase|diff|repo)\b/i;

describe("Settings sheet (SF-1, C10)", () => {
  it("⌘, opens Settings as a Medium sheet; Esc closes it and focus goes back to the opener", async () => {
    mount();
    const opener = screen.getByTestId("editor-mark");
    opener.focus();
    act(() => {
      fireEvent.keyDown(document.body, { code: "Comma", key: ",", metaKey: true, bubbles: true });
    });
    const sheet = screen.getByTestId("editor-settings");
    expect(sheet.getAttribute("role")).toBe("dialog");
    expect(sheet.getAttribute("aria-modal")).toBe("true");
    expect(sheet.className).toContain("e-sheet--md");
    expect(sheet.contains(document.activeElement)).toBe(true);
    act(() => {
      fireEvent.keyDown(document.activeElement!, { key: "Escape", code: "Escape", bubbles: true });
    });
    expect(screen.queryByTestId("editor-settings")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("traps Tab inside the sheet", () => {
    mount();
    act(() => {
      fireEvent.keyDown(document.body, { code: "Comma", key: ",", ctrlKey: true, bubbles: true });
    });
    const close = screen.getByTestId("editor-settings-close");
    const all = screen.getByTestId("editor-settings").querySelectorAll<HTMLElement>("button, input");
    const last = all[all.length - 1]!;
    last.focus();
    act(() => {
      fireEvent.keyDown(last, { key: "Tab", bubbles: true });
    });
    expect(document.activeElement).toBe(close);
  });

  it("the mark menu's Connections opens Settings on Connections: the agent connected, the cap saved, the MCP command copied", async () => {
    const saveSettings = vi.fn(async () => {});
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    mount({ loadConnections: async () => INFO, saveSettings });
    fireEvent.click(screen.getByTestId("editor-mark"));
    fireEvent.click(screen.getByTestId("editor-menu-connections"));
    expect(screen.getByTestId("editor-settings-connections")).toBeTruthy();
    const agent = await screen.findByTestId("editor-conn-agent-fake");
    expect(agent.textContent).toContain("Connected");
    expect(screen.getByTestId("editor-conn-agent-codex").textContent).toContain("Not connected");

    const cap = screen.getByTestId("editor-conn-cap-fake") as HTMLInputElement;
    expect(cap.value).toBe("5.00");
    fireEvent.change(cap, { target: { value: "7.5" } });
    await act(async () => {
      fireEvent.blur(cap);
    });
    expect(saveSettings).toHaveBeenCalledWith({ costCap: { agent: "fake", dollars: 7.5 } });

    await act(async () => {
      fireEvent.click(screen.getByTestId("editor-conn-mcp-copy"));
    });
    expect(writeText).toHaveBeenCalledWith("claude mcp add inspa -- inspa mcp");
    expect(MCP_COMMAND).toBe("claude mcp add inspa -- inspa mcp");
    expect(screen.getByTestId("editor-conn-mcp").textContent).toContain("Running");
  });

  it("no git words unless I ship code; the switch is remembered", async () => {
    mount({ loadConnections: async () => INFO });
    act(() => {
      fireEvent.keyDown(document.body, { code: "Comma", key: ",", metaKey: true, bubbles: true });
    });
    for (const id of ["general", "appearance", "agents", "connections", "shortcuts"]) {
      fireEvent.click(screen.getByTestId(`editor-settings-tab-${id}`));
      await screen.findByTestId(`editor-settings-${id}`);
      if (id === "connections") await screen.findByTestId("editor-conn-agent-fake");
      // "I ship code" itself describes what it turns on; everything else stays free of git words.
      const text = (screen.getByTestId("editor-settings").textContent ?? "").replace(/Shows code words, Open pull request, Push and the terminal\./, "");
      expect(text).not.toMatch(GIT);
    }
    expect(screen.getByTestId("editor-shortcuts").textContent).toContain("Send to dev");
    expect(screen.getByTestId("editor-shortcuts").textContent).not.toContain("Hand off");
    fireEvent.click(screen.getByTestId("editor-settings-tab-general"));
    fireEvent.click(screen.getByTestId("editor-settings-shipcode"));
    expect(localStorage.getItem("inspa.editor.shipCode")).toBe("1");
  });

  it("a host section (#278's Client) gets its own tab after the editor's", () => {
    mount({}, [{ id: "client", label: "Client", render: () => <p>Acme</p> }]);
    act(() => {
      fireEvent.keyDown(document.body, { code: "Comma", key: ",", metaKey: true, bubbles: true });
    });
    fireEvent.click(screen.getByTestId("editor-settings-tab-client"));
    expect(screen.getByTestId("editor-settings-client").textContent).toBe("Acme");
  });

  it("Appearance: System, Light or Dark on the editor's <html>, remembered on this computer", () => {
    mount();
    act(() => {
      fireEvent.keyDown(document.body, { code: "Comma", key: ",", metaKey: true, bubbles: true });
    });
    fireEvent.click(screen.getByTestId("editor-settings-tab-appearance"));
    const system = screen.getByTestId("editor-settings-theme-system");
    expect(system.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("editor-settings-appearance").textContent).not.toMatch(/Warm/);
    fireEvent.click(screen.getByTestId("editor-settings-theme-dark"));
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(localStorage.getItem("inspa:chrome-theme")).toBe("dark");
    expect(screen.getByTestId("editor-settings-theme-dark").getAttribute("aria-checked")).toBe("true");
    // Arrow keys move the choice, as in any radio group.
    fireEvent.keyDown(screen.getByTestId("editor-settings-theme-dark"), { key: "ArrowLeft" });
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(document.activeElement).toBe(screen.getByTestId("editor-settings-theme-light"));
    fireEvent.click(system);
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
    expect(localStorage.getItem("inspa:chrome-theme")).toBeNull();
  });

  it("the host's connections: /api/settings' provider shows connected and default; a cap it can't store says why", async () => {
    const settings = {
      settings: {},
      resolved: { provider: "fake", edit: "default", options: "default", plan: "default", env: { provider: "fake" } },
      providers: [
        { id: "claude", label: "Claude Code (your login)", available: true, models: [] },
        { id: "fake", label: "Fake agent (tests)", available: true, models: [] },
      ],
    };
    const save = vi.fn(async () => settings);
    mount(connectionsCommands({ getSettings: async () => settings, saveSettings: save }));
    fireEvent.click(screen.getByTestId("editor-mark"));
    fireEvent.click(screen.getByTestId("editor-menu-connections"));
    const fake = await screen.findByTestId("editor-conn-agent-fake");
    expect(fake.textContent).toContain("Fake agent");
    expect(fake.textContent).toContain("Connected");
    const cap = screen.getByTestId("editor-conn-cap-fake") as HTMLInputElement;
    fireEvent.change(cap, { target: { value: "5" } });
    await act(async () => {
      fireEvent.blur(cap);
    });
    const state = screen.getByTestId("editor-conn-cap-state-fake");
    expect(state.textContent).toContain(COST_CAP_NOT_STORED);
    expect(state.getAttribute("role")).toBe("alert");
    expect(save).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("editor-settings-tab-agents"));
    const claude = await screen.findByRole("radio", { name: /Claude Code/ });
    await act(async () => {
      fireEvent.click(claude);
    });
    expect(save).toHaveBeenCalledWith({ provider: "claude" });
  });
});
