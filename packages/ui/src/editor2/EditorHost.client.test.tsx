// Client workspaces in the new editor (#278, master doc › PANEL-Actions P2-4, E07 SH-9): the host reads
// `GET /api/workspaces`, and the client this project runs under goes in front of the project's name on the island
// ("Acme · Ledgerly") and at the top of the project popover, with the agent and house rules it sets. A server without
// workspaces (404, so `getWorkspaces` gives null) or a project under no client draws nothing. Keys never show.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createSessionStore } from "@inspa/editor";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi, WorkspacesInfo } from "../api.js";
import type { PresenceRoom, PresenceState } from "../app/usePresence.js";
import { clientOf, EditorHost } from "./EditorHost.js";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const ACME: WorkspacesInfo = {
  current: "acme",
  workspaces: [
    { id: "acme", name: "Acme", provider: "claude", model: "opus", rulesSummary: "Visual only; no new colours" },
    { id: "globex", name: "Globex" },
  ],
};

const EMPTY_PRESENCE: PresenceState = { peers: [], you: null, off: null, room: null, moved: new Map(), idleMs: 10_000 };
const room = { subscribe: () => () => undefined, get: () => EMPTY_PRESENCE, where: () => undefined, pointer: () => undefined } as unknown as PresenceRoom;

function fakeApi(workspaces?: () => Promise<WorkspacesInfo | null>, extra: object = {}): InspaApi {
  return {
    getConfig: vi.fn(async () => ({ appUrl: "http://localhost:5173", project: "Ledgerly" })),
    getSession: vi.fn(async () => null),
    ...(workspaces ? { getWorkspaces: vi.fn(workspaces) } : {}),
    ...extra,
  } as unknown as InspaApi;
}

function mount(api: InspaApi) {
  const store = createSessionStore();
  render(<EditorHost api={api} room={room} go={vi.fn()} store={store} search="?editor=2" />);
  return store;
}

async function openProject() {
  await waitFor(() => expect(screen.getByTestId("editor-project").textContent).toContain("Ledgerly"));
  fireEvent.click(screen.getByTestId("editor-project"));
  // V3-05: the name opens the project menu; Open project… opens the project's popover.
  fireEvent.click(screen.getByTestId("project-menu-open"));
  return screen.getByTestId("editor-project-pop");
}

describe("clientOf (#278)", () => {
  it("is null without workspaces, or with none current", () => {
    expect(clientOf(null)).toBeNull();
    expect(clientOf({ ...ACME, current: null })).toBeNull();
    expect(clientOf({ current: "gone", workspaces: ACME.workspaces })).toBeNull();
  });

  it("is the current client's name, agent and house rules", () => {
    expect(clientOf(ACME)).toEqual({ name: "Acme", agent: "claude · opus", rules: "Visual only; no new colours" });
    expect(clientOf({ ...ACME, current: "globex" })).toEqual({ name: "Globex" });
  });
});

describe("client in the new editor (#278)", () => {
  it("a server without workspaces (404 → null): just the project, and no client in its popover", async () => {
    const api = fakeApi(async () => null);
    const store = mount(api);
    const pop = await openProject();
    expect(api.getWorkspaces).toHaveBeenCalled();
    expect(screen.getByTestId("editor-project").textContent).toBe("Ledgerly");
    expect(screen.queryByTestId("editor-client")).toBeNull();
    expect(within(pop).queryByTestId("editor-project-client")).toBeNull();
    expect(store.getState().client).toBeNull();
  });

  it("an API without workspaces at all, or one that fails: nothing is drawn", async () => {
    mount(fakeApi());
    await openProject();
    expect(screen.queryByTestId("editor-project-client")).toBeNull();
    cleanup();
    mount(fakeApi(async () => Promise.reject(new Error("500"))));
    await openProject();
    expect(screen.queryByTestId("editor-client")).toBeNull();
    expect(screen.queryByTestId("editor-project-client")).toBeNull();
  });

  it("under a client: its name in front of the project, and its agent and rules in the popover", async () => {
    mount(fakeApi(async () => ACME));
    await waitFor(() => expect(screen.getByTestId("editor-client").textContent).toBe("Acme"));
    expect(screen.getByTestId("editor-project").textContent).toBe("Acme·Ledgerly");
    expect(screen.getByTestId("editor-project").getAttribute("data-tip")).toBe("Acme · Ledgerly");
    fireEvent.click(screen.getByTestId("editor-project"));
    // V3-05: the name opens the project menu; Open project… opens the project's popover.
    fireEvent.click(screen.getByTestId("project-menu-open"));
    const client = within(screen.getByTestId("editor-project-pop")).getByTestId("editor-project-client");
    expect(client.textContent).toContain("ClientAcme");
    expect(client.textContent).toContain("Agentclaude · opus");
    expect(client.textContent).toContain("House rulesVisual only; no new colours");
    expect(screen.getByTestId("editor-project-pop").textContent).toContain("Runs here use Acme's agent and house rules.");
    // With the facts shown (Pro), one Agent row: the client's, not the project's own beside it.
    const pop = screen.getByTestId("editor-project-pop");
    expect(within(pop).getByTestId("editor-facts").textContent).toContain("Framework");
    expect([...pop.querySelectorAll(".ed-kv-row .k")].filter((k) => k.textContent === "Agent")).toHaveLength(1);
  });

  it("a project under no client draws no client, even when the user has clients", async () => {
    mount(fakeApi(async () => ({ ...ACME, current: null })));
    const pop = await openProject();
    expect(screen.getByTestId("editor-project").textContent).toBe("Ledgerly");
    expect(within(pop).queryByTestId("editor-project-client")).toBeNull();
  });

  it("never shows a key, even if a server sent one", async () => {
    // The typed client drops unknown fields (parseWorkspaces); this checks the host shows only the named ones too.
    const leaky = { current: "acme", workspaces: [{ ...ACME.workspaces[0]!, apiKey: "KEY-" + "x".repeat(8) }] } as unknown as WorkspacesInfo;
    mount(fakeApi(async () => leaky));
    await waitFor(() => expect(screen.getByTestId("editor-client").textContent).toBe("Acme"));
    fireEvent.click(screen.getByTestId("editor-project"));
    // V3-05: the name opens the project menu; Open project… opens the project's popover.
    fireEvent.click(screen.getByTestId("project-menu-open"));
    expect(document.body.textContent).not.toContain("KEY-");
  });
});

/** Settings with the daemon's agents: Claude Code is the project's own default. */
function settingsApi(setCurrentWorkspace: unknown = vi.fn()) {
  return {
    getSettings: vi.fn(async () => ({
      settings: {},
      resolved: { provider: "claude", env: {} },
      providers: [
        { id: "claude", label: "Claude", available: true },
        { id: "openai", label: "Codex", available: true },
      ],
    })),
    saveSettings: vi.fn(async () => undefined),
    setCurrentWorkspace,
  };
}

async function openAgents() {
  await waitFor(() => expect(screen.getByTestId("editor-project").textContent).toContain("Ledgerly"));
  fireEvent.keyDown(document, { key: ",", code: "Comma", metaKey: true });
  fireEvent.click(await screen.findByTestId("editor-settings-tab-agents"));
  return screen.getByTestId("editor-settings-agents");
}

describe("Settings › Agents › Client (#278)", () => {
  it("a server without workspaces (404): no Client section, and the agents stay yours to pick", async () => {
    mount(fakeApi(async () => null, settingsApi()));
    const agents = await openAgents();
    await waitFor(() => expect(within(agents).getByTestId("editor-settings-agent-claude")).toBeTruthy());
    expect(within(agents).queryByTestId("editor-settings-client")).toBeNull();
    expect(within(agents).getByTestId("editor-settings-agent-openai").getAttribute("aria-disabled")).toBeNull();
  });

  it("lists the clients and None; picking one posts it, shows Set by rows, locks the agents and names it on the island", async () => {
    let current: string | null = null;
    const setCurrentWorkspace = vi.fn(async (id: string | null) => {
      current = id;
      return { ...ACME, current };
    });
    const settings = settingsApi(setCurrentWorkspace);
    const store = mount(fakeApi(async () => ({ ...ACME, current }), settings));
    const agents = await openAgents();
    const section = await within(agents).findByTestId("editor-settings-client");
    const radios = within(section).getAllByRole("radio");
    expect(radios.map((r) => r.textContent)).toEqual(["Acme", "Globex", "None (this project's own settings)In use"]);
    expect(within(section).getByTestId("editor-settings-client-none").getAttribute("aria-checked")).toBe("true");
    expect(within(section).queryByTestId("editor-settings-client-set")).toBeNull();

    fireEvent.click(within(section).getByTestId("editor-settings-client-acme"));
    await waitFor(() => expect(setCurrentWorkspace).toHaveBeenCalledWith("acme"));
    await waitFor(() => expect(within(section).getByTestId("editor-settings-client-acme").getAttribute("aria-checked")).toBe("true"));
    const set = within(section).getByTestId("editor-settings-client-set");
    expect(set.textContent).toContain("Agentclaude · opus");
    expect(set.textContent).toContain("House rulesVisual only; no new colours");
    expect(set.textContent).toContain("Set by Acme");
    expect(store.getState().client).toEqual({ name: "Acme", agent: "claude · opus", rules: "Visual only; no new colours" });
    await waitFor(() => expect(screen.getByTestId("editor-client").textContent).toBe("Acme"));
    // The default agent is the client's now: the rows lock, and a click saves nothing.
    await waitFor(() => expect(within(agents).getByTestId("editor-settings-agents-note").textContent).toContain("Set by Acme"));
    const codex = within(agents).getByTestId("editor-settings-agent-openai");
    expect(codex.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(codex);
    expect(settings.saveSettings).not.toHaveBeenCalled();

    // None gives the project its own settings back: unlocked, no client on the island.
    fireEvent.click(within(section).getByTestId("editor-settings-client-none"));
    await waitFor(() => expect(setCurrentWorkspace).toHaveBeenLastCalledWith(null));
    await waitFor(() => expect(within(agents).getByTestId("editor-settings-agent-openai").getAttribute("aria-disabled")).toBeNull());
    expect(within(section).queryByTestId("editor-settings-client-set")).toBeNull();
    expect(screen.queryByTestId("editor-client")).toBeNull();
  });

  it("a client that sets no agent leaves the agents unlocked", async () => {
    mount(fakeApi(async () => ({ ...ACME, current: "globex" }), settingsApi()));
    const agents = await openAgents();
    await within(agents).findByTestId("editor-settings-client-set");
    await waitFor(() => expect(within(agents).getByTestId("editor-settings-agent-openai")).toBeTruthy());
    expect(within(agents).getByTestId("editor-settings-agent-openai").getAttribute("aria-disabled")).toBeNull();
  });

  it("a refused pick shows the daemon's sentence and keeps the client as it was", async () => {
    const setCurrentWorkspace = vi.fn(() => Promise.reject(new Error("No client called Globex here")));
    mount(fakeApi(async () => ACME, settingsApi(setCurrentWorkspace)));
    const agents = await openAgents();
    const section = await within(agents).findByTestId("editor-settings-client");
    fireEvent.click(within(section).getByTestId("editor-settings-client-globex"));
    expect((await within(section).findByRole("alert")).textContent).toBe("No client called Globex here");
    expect(within(section).getByTestId("editor-settings-client-acme").getAttribute("aria-checked")).toBe("true");
  });

  it("never shows a key in Settings, even if a server sent one", async () => {
    const leaky = { current: "acme", workspaces: [{ ...ACME.workspaces[0]!, apiKey: "KEY-" + "x".repeat(8) }] } as unknown as WorkspacesInfo;
    mount(fakeApi(async () => leaky, settingsApi()));
    const agents = await openAgents();
    await within(agents).findByTestId("editor-settings-client-set");
    expect(document.body.textContent).not.toContain("KEY-");
  });
});
