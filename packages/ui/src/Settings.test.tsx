import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentSettingsInfo, AgentSettingsPatch } from "./api.js";
import { setCanvasTone, setTheme } from "./kit/index.js";
import { formatElapsed, runLabel, SettingsSheet } from "./Settings.js";

afterEach(cleanup);
// jsdom is shared between suites: never leave a neutral canvas behind.
afterEach(() => {
  setCanvasTone("warm");
  localStorage.removeItem("inspa:canvas-tone");
  setTheme("system");
  localStorage.removeItem("inspa:chrome-theme");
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

describe("<SettingsSheet> Appearance > Theme (#249, master doc > DS-Dark > 'System by default')", () => {
  const html = document.documentElement;

  it("Dark and Light pin data-theme on <html>, System clears it, and the choice survives a reload", async () => {
    const { api } = fakeApi();
    render(<SettingsSheet api={api} onClose={() => {}} />);
    const theme = within(screen.getByTestId("settings-appearance")).getByRole("group", { name: "Theme" });
    const system = within(theme).getByRole("button", { name: "System" });
    const light = within(theme).getByRole("button", { name: "Light" });
    const dark = within(theme).getByRole("button", { name: "Dark" });
    expect(system.getAttribute("aria-pressed")).toBe("true"); // System is the default
    expect(html.hasAttribute("data-theme")).toBe(false);

    fireEvent.click(dark);
    expect(html.getAttribute("data-theme")).toBe("dark");
    await waitFor(() => expect(dark.getAttribute("aria-pressed")).toBe("true"));
    fireEvent.click(light);
    expect(html.getAttribute("data-theme")).toBe("light");
    await waitFor(() => expect(light.getAttribute("aria-pressed")).toBe("true"));

    // Reload: a fresh page has no attribute and a fresh module; boot's applyStoredAppearance() brings Light back.
    html.removeAttribute("data-theme");
    vi.resetModules();
    const fresh = await import("./kit/appearance.js");
    expect(fresh.getTheme()).toBe("light");
    fresh.applyStoredAppearance();
    expect(html.getAttribute("data-theme")).toBe("light");

    fireEvent.click(system);
    expect(html.hasAttribute("data-theme")).toBe(false);
    await waitFor(() => expect(system.getAttribute("aria-pressed")).toBe("true"));
    vi.resetModules();
    const again = await import("./kit/appearance.js");
    expect(again.getTheme()).toBe("system");
    again.applyStoredAppearance();
    expect(html.hasAttribute("data-theme")).toBe(false);
  });

  it("opens on the stored theme, above Canvas, before the agent settings load", () => {
    setTheme("dark");
    const pending = { getSettings: () => new Promise<never>(() => {}), saveSettings: () => new Promise<never>(() => {}) };
    render(<SettingsSheet api={pending} onClose={() => {}} />);
    const appearance = screen.getByTestId("settings-appearance");
    expect(within(appearance).getByRole("button", { name: "Dark" }).getAttribute("aria-pressed")).toBe("true");
    const groups = within(appearance).getAllByRole("group").map((g) => g.getAttribute("aria-label"));
    expect(groups).toEqual(["Theme", "Canvas"]);
  });
});
