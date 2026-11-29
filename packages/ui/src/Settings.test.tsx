import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentSettingsInfo, AgentSettingsPatch, WorkspacesInfo } from "./api.js";
import { setCanvasTone } from "./kit/index.js";
import { formatElapsed, runLabel, SettingsSheet, useSettingsSheet } from "./Settings.js";

afterEach(cleanup);
// jsdom is shared between suites: never leave a neutral canvas behind.
afterEach(() => {
  setCanvasTone("warm");
  localStorage.removeItem("inspa:canvas-tone");
});

const providers: AgentSettingsInfo["providers"] = [
  { id: "claude", label: "Claude Code (your login)", available: true, models: [{ id: "default", hint: "Your default" }, { id: "opus", hint: "Most capable" }, { id: "sonnet", hint: "Fast" }] },
  { id: "openai", label: "OpenAI Codex", available: false, note: "Coming soon (#530)", models: [] },
  { id: "fake", label: "Fake agent (tests)", available: true, models: [{ id: "default", hint: "Ignored" }] },
];

/** An in-memory settings server, resolving like the CLI does. */
function fakeApi(initial: AgentSettingsInfo["settings"] = {}, env: AgentSettingsInfo["resolved"]["env"] = {}) {
  let settings = { ...initial };
  const patches: AgentSettingsPatch[] = [];
  const info = (): AgentSettingsInfo => {
    const edit = env.model ?? settings.model ?? "default";
    return {
      settings,
      resolved: { provider: env.provider ?? settings.provider ?? "claude", edit, options: env.optionsModel ?? settings.optionsModel ?? edit, plan: settings.planModel ?? edit, env },
      providers,
    };
  };
  return {
    patches,
    api: {
      getSettings: async () => info(),
      saveSettings: async (p: AgentSettingsPatch) => {
        patches.push(p);
        const next: Record<string, string> = { ...settings };
        for (const [k, v] of Object.entries(p)) {
          if (v === "") delete next[k];
          else next[k] = v!;
        }
        settings = next;
        return info();
      },
    },
  };
}

describe("runLabel / formatElapsed (#524)", () => {
  it("formats the tile's model and time", () => {
    expect(formatElapsed(48_200)).toBe("48s");
    expect(formatElapsed(125_000)).toBe("2m 05s");
    expect(runLabel("B", "sonnet", 48_000)).toBe("B · sonnet · 48s");
    expect(runLabel(undefined, "opus", undefined)).toBe("opus");
    expect(runLabel("A", undefined, undefined)).toBeNull();
  });
});

describe("<SettingsSheet> (#524)", () => {
  it("saves the options model at once and shows what each role runs on", async () => {
    const { api, patches } = fakeApi({ model: "opus" });
    render(<SettingsSheet api={api} onClose={() => {}} />);
    const options = (await screen.findByTestId("settings-optionsModel")) as HTMLSelectElement;
    expect(options.value).toBe(""); // same as single edits
    expect(screen.getByTestId("settings-optionsModel-effective").textContent).toBe("opus");
    fireEvent.change(options, { target: { value: "sonnet" } });
    await waitFor(() => expect(screen.getByTestId("settings-optionsModel-effective").textContent).toBe("sonnet"));
    expect(patches).toEqual([{ optionsModel: "sonnet" }]);
    expect(screen.getByTestId("settings-saved")).toBeTruthy();
  });

  it("greys out a provider the server marks unavailable, and takes a custom model id", async () => {
    const { api, patches } = fakeApi();
    render(<SettingsSheet api={api} onClose={() => {}} />);
    const openai = (await screen.findByDisplayValue("openai")) as HTMLInputElement;
    expect(openai.disabled).toBe(true);
    expect(screen.getByText(/Coming soon/)).toBeTruthy();
    fireEvent.change(screen.getByTestId("settings-model"), { target: { value: "__custom" } });
    fireEvent.change(screen.getByTestId("settings-model-custom"), { target: { value: "claude-sonnet-5" } });
    fireEvent.click(screen.getByRole("button", { name: "Use" }));
    await waitFor(() => expect(screen.getByTestId("settings-model-effective").textContent).toBe("claude-sonnet-5"));
    expect(patches).toEqual([{ model: "claude-sonnet-5" }]);
  });

  it("locks a model the env sets and says so", async () => {
    const { api } = fakeApi({}, { provider: "fake", optionsModel: "haiku" });
    render(<SettingsSheet api={api} onClose={() => {}} />);
    const options = (await screen.findByTestId("settings-optionsModel")) as HTMLSelectElement;
    expect(options.disabled).toBe(true);
    expect(screen.getByText(/INSPA_OPTIONS_MODEL=haiku is set/)).toBeTruthy();
    expect(screen.getByTestId("settings-env-provider").textContent).toContain("INSPA_AGENT=fake");
  });
});

/** An in-memory workspaces server (#278); `null` = a server without `/api/workspaces` (the client's 404 answer). */
function fakeWorkspaces(initial: WorkspacesInfo | null) {
  let info = initial;
  const picks: Array<string | null> = [];
  return {
    picks,
    api: {
      getWorkspaces: async () => info,
      setCurrentWorkspace: async (id: string | null) => {
        picks.push(id);
        if (info) info = { ...info, current: id };
        return info;
      },
    },
  };
}

const clients: WorkspacesInfo = {
  current: null,
  workspaces: [
    { id: "acme", name: "Acme", provider: "claude", model: "opus", rulesSummary: "Visual only; no new colours" },
    { id: "globex", name: "Globex" },
  ],
};

describe("<SettingsSheet> Client section (#278)", () => {
  it("is not there on a server without workspaces (404), and nothing else changes", async () => {
    const ws = fakeWorkspaces(null);
    render(<SettingsSheet api={{ ...fakeApi().api, ...ws.api }} onClose={() => {}} />);
    const model = (await screen.findByTestId("settings-model")) as HTMLSelectElement;
    await act(async () => {});
    expect(screen.queryByTestId("settings-client")).toBeNull();
    expect(screen.queryByTestId("settings-client-lock")).toBeNull();
    expect(model.disabled).toBe(false);
    expect((screen.getByDisplayValue("claude") as HTMLInputElement).disabled).toBe(false);
  });

  it("lists the clients plus None; picking one locks Provider and Models, None unlocks them", async () => {
    const ws = fakeWorkspaces({ ...clients });
    render(<SettingsSheet api={{ ...fakeApi().api, ...ws.api }} onClose={() => {}} />);
    const pick = (await screen.findByTestId("settings-client-pick")) as HTMLSelectElement;
    expect([...pick.options].map((o) => o.textContent)).toEqual(["None (this project's own settings)", "Acme", "Globex"]);
    expect(pick.value).toBe("");
    expect((screen.getByTestId("settings-model") as HTMLSelectElement).disabled).toBe(false);

    fireEvent.change(pick, { target: { value: "acme" } });
    await waitFor(() => expect(screen.getByTestId("settings-client-lock").textContent).toContain("Set by Acme"));
    expect(ws.picks).toEqual(["acme"]);
    expect(screen.getByTestId("settings-client-provider").textContent).toBe("Provider: Claude Code (your login) · Set by Acme");
    expect(screen.getByTestId("settings-client-model").textContent).toBe("Model: opus · Set by Acme");
    expect(screen.getByTestId("settings-client-rules").textContent).toBe("House rules: Visual only; no new colours · Set by Acme");
    for (const f of ["model", "optionsModel", "planModel"]) expect((screen.getByTestId(`settings-${f}`) as HTMLSelectElement).disabled).toBe(true);
    for (const p of ["claude", "fake"]) expect((screen.getByDisplayValue(p) as HTMLInputElement).disabled).toBe(true);

    fireEvent.change(screen.getByTestId("settings-client-pick"), { target: { value: "" } });
    await waitFor(() => expect(screen.queryByTestId("settings-client-lock")).toBeNull());
    expect(ws.picks).toEqual(["acme", null]);
    expect(screen.queryByTestId("settings-client-provider")).toBeNull();
    expect((screen.getByTestId("settings-model") as HTMLSelectElement).disabled).toBe(false);
    expect((screen.getByDisplayValue("claude") as HTMLInputElement).disabled).toBe(false);
  });

  it("never asks for a key", async () => {
    const ws = fakeWorkspaces({ ...clients, current: "acme" });
    const { container } = render(<SettingsSheet api={{ ...fakeApi().api, ...ws.api }} onClose={() => {}} />);
    await screen.findByTestId("settings-client-lock");
    expect(container.querySelector('input[type="password"]')).toBeNull();
    expect(container.textContent).not.toMatch(/api key|secret|token/i);
  });

  it("says when a pick fails and keeps the last state", async () => {
    const ws = fakeWorkspaces({ ...clients });
    const api = { ...fakeApi().api, ...ws.api, setCurrentWorkspace: () => Promise.reject(new Error("Acme's settings could not be read")) };
    render(<SettingsSheet api={api} onClose={() => {}} />);
    fireEvent.change(await screen.findByTestId("settings-client-pick"), { target: { value: "acme" } });
    expect((await screen.findByTestId("settings-client-error")).textContent).toBe("Acme's settings could not be read");
    expect((screen.getByTestId("settings-client-pick") as HTMLSelectElement).value).toBe("");
    expect(screen.queryByTestId("settings-client-lock")).toBeNull();
  });
});

describe("useSettingsSheet().client (#278): the name for the crumb", () => {
  function Crumb({ api }: { api: Parameters<typeof useSettingsSheet>[0] }) {
    const ui = useSettingsSheet(api);
    return (
      <>
        <span data-testid="crumb">{ui.client ?? "none"}</span>
        {ui.gear}
        {ui.sheet}
      </>
    );
  }

  it("follows a pick made in the sheet", async () => {
    const ws = fakeWorkspaces({ ...clients });
    render(<Crumb api={{ ...fakeApi().api, ...ws.api }} />);
    await act(async () => {});
    expect(screen.getByTestId("crumb").textContent).toBe("none");
    fireEvent.click(screen.getByTestId("settings-open"));
    fireEvent.change(await screen.findByTestId("settings-client-pick"), { target: { value: "globex" } });
    await waitFor(() => expect(screen.getByTestId("crumb").textContent).toBe("Globex"));
  });
});

describe("<SettingsSheet> Appearance > Canvas (#249)", () => {
  const html = document.documentElement;

  it("Neutral sets data-canvas on <html>, Warm removes it, and the choice survives a reload", async () => {
    const { api } = fakeApi();
    render(<SettingsSheet api={api} onClose={() => {}} />);
    const canvas = within(screen.getByTestId("settings-appearance")).getByRole("group", { name: "Canvas" });
    const warm = within(canvas).getByRole("button", { name: "Warm" });
    const neutral = within(canvas).getByRole("button", { name: "Neutral" });
    expect(warm.getAttribute("aria-pressed")).toBe("true"); // warm is the default
    expect(html.hasAttribute("data-canvas")).toBe(false);

    fireEvent.click(neutral);
    expect(html.getAttribute("data-canvas")).toBe("neutral");
    await waitFor(() => expect(neutral.getAttribute("aria-pressed")).toBe("true"));

    // Reload: a fresh page has no attribute and a fresh module; boot's applyStoredAppearance() brings neutral back.
    html.removeAttribute("data-canvas");
    vi.resetModules();
    const fresh = await import("./kit/appearance.js");
    expect(fresh.getCanvasTone()).toBe("neutral");
    expect(fresh.applyStoredAppearance()).toBe("neutral");
    expect(html.getAttribute("data-canvas")).toBe("neutral");

    fireEvent.click(warm);
    expect(html.hasAttribute("data-canvas")).toBe(false);
    await waitFor(() => expect(warm.getAttribute("aria-pressed")).toBe("true"));
    vi.resetModules();
    const again = await import("./kit/appearance.js");
    expect(again.applyStoredAppearance()).toBe("warm");
    expect(html.hasAttribute("data-canvas")).toBe(false);
  });

  it("shows the Canvas control before the agent settings load", () => {
    const pending = { getSettings: () => new Promise<never>(() => {}), saveSettings: () => new Promise<never>(() => {}) };
    render(<SettingsSheet api={pending} onClose={() => {}} />);
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(within(screen.getByTestId("settings-appearance")).getByRole("button", { name: "Neutral" })).toBeTruthy();
  });
});
