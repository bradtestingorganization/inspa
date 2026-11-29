/**
 * Settings (#524): which agent provider and model run the designer's edits. A sheet opened from
 * the top bar's gear or ⌘K "Settings":
 *
 * - **Provider**: Claude Code (your login), OpenAI Codex (#530; a provider the server marks unavailable is shown greyed) or the
 *   fake agent (tests). `INSPA_AGENT` overrides it (the row says so and is locked).
 * - **Models**: one for single edits, one for options (N agents run in parallel, so a smaller model is
 *   the common pick) and one for "Review directions first" (planning). Each is a list with a one-line
 *   hint plus a free-text custom id; options and planning can follow the single-edit model.
 *   `INSPA_MODEL` / `INSPA_OPTIONS_MODEL` / `INSPA_PLAN_MODEL` override them.
 *
 * - **Client** (#278, master doc › PANEL-Actions P2-4): above Provider, when the server has client workspaces. A project
 *   put under a client runs with that client's agent and house rules: its provider, model and a line about its rules
 *   show read-only ("Set by Acme") and the Provider and Models rows are locked until "None" is picked. No keys here:
 *   they stay with the daemon (Connections). A server without `/api/workspaces` (404) shows no Client section.
 * - **Editor** (#312): New editor, the E00 shell (@inspa/editor), kept in this browser (editor2/flag.ts).
 * - **Appearance** (#249): Canvas Warm / Neutral (appearance/CanvasToneControl.tsx, kit/appearance.ts). It needs no
 *   server, so it shows while the agent settings load; it is saved per viewer in the browser, not in settings.json.
 *
 * Every change is saved at once to `.inspa/settings.json` (git-ignored), which the server reads
 * on every run: no restart. The fake agent ignores the model.
 *
 * `useSettingsSheet` gives App the ⌘K command, the gear button and the sheet, so App mounts it in
 * three lines. `runLabel` is the "B · sonnet · 48s" line on option tiles and History steps.
 */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { AgentSettingsInfo, AgentSettingsPatch, InspaApi } from "./api.js";
import { currentClient, useClientName, useClientWorkspaces, type WorkspacesClient } from "./clientWorkspaces.js";
import type { Command } from "./commands.js";
import { CanvasToneControl } from "./appearance/CanvasToneControl.js";
import { NewEditorSetting } from "./editor2/NewEditorSetting.js";

/** `48s`, `2m 05s`; under a second rounds up to `1s` (0 = `0s`). */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

/** "B · sonnet · 48s" (any part missing is left out); null when there is neither model nor time. */
export function runLabel(letter: string | undefined, model: string | undefined, elapsedMs: number | undefined): string | null {
  if (!model && elapsedMs === undefined) return null;
  return [letter, model, elapsedMs === undefined ? undefined : formatElapsed(elapsedMs)].filter(Boolean).join(" · ");
}

type Field = "model" | "optionsModel" | "planModel";
const FIELDS: Array<{ field: Field; label: string; help: string; env: string }> = [
  { field: "model", label: "Single-edit model", help: "Runs each prompt you send on the selection.", env: "INSPA_MODEL" },
  { field: "optionsModel", label: "Options model", help: "Runs every option of “Give me N options” in parallel: a smaller model is quicker.", env: "INSPA_OPTIONS_MODEL" },
  { field: "planModel", label: "Plan model", help: "Plans the directions for “Review directions first”.", env: "INSPA_PLAN_MODEL" },
];
const CUSTOM = "__custom";
const SAME = "";

export interface SettingsSheetUi {
  command: Command;
  gear: ReactNode;
  sheet: ReactNode;
  /** The client this project runs under (#278), for the top bar's crumb; undefined when none. */
  client: string | undefined;
}

type SettingsClient = Pick<InspaApi, "getSettings" | "saveSettings"> & Partial<WorkspacesClient>;

export function useSettingsSheet(api: SettingsClient): SettingsSheetUi {
  const [open, setOpen] = useState(false);
  const client = useClientName(api);
  const available = !!api.getSettings && !!api.saveSettings;
  const command: Command = {
    id: "settings",
    title: "Settings",
    group: "Session",
    keywords: "preferences agent provider model opus sonnet haiku claude openai codex options speed appearance canvas neutral grey gray warm",
    disabled: !available,
    run: () => setOpen(true),
  };
  const gear = available ? (
    <button type="button" className="ip-toggle ip-settings-gear" aria-label="Settings" title="Settings: agent provider and models" data-testid="settings-open" onClick={() => setOpen(true)}>
      ⚙
    </button>
  ) : null;
  const sheet = open && available ? <SettingsSheet api={api} onClose={() => setOpen(false)} /> : null;
  return { command, gear, sheet, client };
}

/**
 * The Client picker (#278): which client's agent and house rules this project runs with, or none. Shown only when the
 * server has workspaces. `onPicked` runs after the server took a pick (the sheet reloads the settings it resolves).
 */
function ClientSection({ api, providers, onPicked }: { api: Partial<WorkspacesClient>; providers: AgentSettingsInfo["providers"]; onPicked: () => void }) {
  const { info, picking, error, pick } = useClientWorkspaces(api, true);
  if (!info) return null;
  const client = currentClient(info);
  const providerLabel = (id: string) => providers.find((p) => p.id === id)?.label ?? id;
  return (
    <div className="ip-settings-row" data-testid="settings-client">
      <label htmlFor="ip-settings-client" className="ip-settings-label">
        Client
      </label>
      <select
        id="ip-settings-client"
        data-testid="settings-client-pick"
        value={client?.id ?? ""}
        disabled={picking}
        onChange={(e) => {
          void pick(e.target.value || null).then((ok) => ok && onPicked());
        }}
      >
        <option value="">None (this project's own settings)</option>
        {info.workspaces.map((w) => (
          <option key={w.id} value={w.id}>
            {w.name}
          </option>
        ))}
      </select>
      {client ? (
        <>
          <p className="ip-note" data-testid="settings-client-provider">
            Provider: <strong>{client.provider ? providerLabel(client.provider) : "this project's"}</strong> · Set by {client.name}
          </p>
          <p className="ip-note" data-testid="settings-client-model">
            Model: <strong>{client.model ?? "this project's"}</strong> · Set by {client.name}
          </p>
          <p className="ip-note" data-testid="settings-client-rules">
            House rules: <strong>{client.rulesSummary ?? "none"}</strong> · Set by {client.name}
          </p>
        </>
      ) : (
        <p className="ip-note">
          {info.workspaces.length
            ? "Put this project under a client to run it with that client's agent and house rules."
            : "No clients yet. A client keeps its own agent and house rules for its projects."}
        </p>
      )}
      {error && (
        <p className="ip-tile-error" role="alert" data-testid="settings-client-error">
          {error}
        </p>
      )}
    </div>
  );
}

export function SettingsSheet({ api, onClose }: { api: SettingsClient; onClose: () => void }) {
  const [info, setInfo] = useState<AgentSettingsInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [custom, setCustom] = useState<Partial<Record<Field, string>>>({});

  // Settings set by a client (#278): its provider and models win, so the rows below are locked while it is picked.
  const lockedBy = currentClient(useClientWorkspaces(api).info)?.name;
  const reload = useCallback(() => {
    api.getSettings!().then(setInfo, (e: unknown) => setError((e as Error).message));
  }, [api]);

  useEffect(() => {
    let live = true;
    api.getSettings!().then(
      (r) => live && setInfo(r),
      (e: unknown) => live && setError((e as Error).message),
    );
    return () => {
      live = false;
    };
  }, [api]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const save = useCallback(
    async (patch: AgentSettingsPatch) => {
      setError(null);
      setSaved(false);
      try {
        setInfo(await api.saveSettings!(patch));
        setSaved(true);
      } catch (e) {
        setError((e as Error).message);
      }
    },
    [api],
  );

  const providerId = info ? (info.settings.provider ?? "claude") : "claude";
  const provider = info?.providers.find((p) => p.id === providerId) ?? info?.providers[0];
  const models = provider?.models ?? [];

  return (
    <div className="ip-compare-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <section className="ip-compare ip-sheet ip-settings" role="dialog" aria-modal="true" aria-label="Settings" data-testid="settings-sheet">
        <div className="ip-compare-bar">
          <strong className="ip-compare-title">Settings</strong>
          <button type="button" className="ip-compare-close" onClick={onClose} aria-label="Close">
            Close
          </button>
        </div>
        <fieldset className="ip-sheet-steps" data-testid="settings-appearance">
          <legend>Appearance</legend>
          <div className="ip-settings-row">
            <span className="ip-settings-label">Canvas</span>
            <div>
              <CanvasToneControl />
            </div>
            <p className="ip-note">The ground behind your frames. Neutral grey keeps it from tinting how colours read. Saved on this computer.</p>
          </div>
        </fieldset>
        {!info && !error && <p className="ip-note">Loading…</p>}
        {info && (
          <>
            <ClientSection api={api} providers={info.providers} onPicked={reload} />
            <fieldset className="ip-sheet-steps" data-testid="settings-provider">
              <legend>Agent</legend>
              {lockedBy && (
                <p className="ip-note" data-testid="settings-client-lock">
                  Set by {lockedBy}: runs use {lockedBy}'s agent and house rules. Pick None under Client to use this project's own.
                </p>
              )}
              {info.resolved.env.provider && (
                <p className="ip-note" data-testid="settings-env-provider">
                  INSPA_AGENT={info.resolved.env.provider} is set, so runs use that agent whatever is picked here.
                </p>
              )}
              {info.providers.map((p) => (
                <label key={p.id} className="ip-sheet-step" data-disabled={!p.available ? "true" : undefined} title={p.note}>
                  <input
                    type="radio"
                    name="ip-settings-provider"
                    value={p.id}
                    checked={providerId === p.id}
                    disabled={!p.available || !!lockedBy}
                    onChange={() => void save({ provider: p.id === "claude" ? "" : p.id, model: "", optionsModel: "", planModel: "" })}
                  />
                  <span>
                    {p.label}
                    {p.note && <span className="ip-sheet-step-n"> · {p.note}</span>}
                  </span>
                </label>
              ))}
            </fieldset>
            {FIELDS.map(({ field, label, help, env }) => {
              const current = info.settings[field] ?? "";
              const listed = models.some((m) => m.id === current);
              const editing = custom[field] !== undefined;
              const value = editing ? CUSTOM : current === "" ? (field === "model" ? "default" : SAME) : listed ? current : CUSTOM;
              const envValue = info.resolved.env[field];
              const effective = field === "model" ? info.resolved.edit : field === "optionsModel" ? info.resolved.options : info.resolved.plan;
              const hint = models.find((m) => m.id === (value === SAME ? info.resolved.edit : value))?.hint;
              const id = `ip-settings-${field}`;
              return (
                <div key={field} className="ip-settings-row">
                  <label htmlFor={id} className="ip-settings-label">
                    {label}
                  </label>
                  <select
                    id={id}
                    data-testid={`settings-${field}`}
                    value={value}
                    disabled={!!envValue || !!lockedBy}
                    onChange={(e) => {
                      const v = e.target.value;
                      if (v === CUSTOM) return setCustom((c) => ({ ...c, [field]: listed ? "" : current }));
                      setCustom((c) => ({ ...c, [field]: undefined }));
                      void save({ [field]: v === "default" && field === "model" ? "" : v });
                    }}
                  >
                    {field !== "model" && <option value={SAME}>Same as single edits ({info.resolved.edit})</option>}
                    {models.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.id}
                        {m.id === "default" ? " (default)" : ""}
                      </option>
                    ))}
                    <option value={CUSTOM}>Custom id…</option>
                  </select>
                  {value === CUSTOM && !lockedBy && (
                    <form
                      className="ip-settings-custom"
                      onSubmit={(e) => {
                        e.preventDefault();
                        const v = (custom[field] ?? current).trim();
                        if (!v) return;
                        setCustom((c) => ({ ...c, [field]: undefined }));
                        void save({ [field]: v });
                      }}
                    >
                      <input
                        type="text"
                        aria-label={`${label}: custom id`}
                        data-testid={`settings-${field}-custom`}
                        placeholder="e.g. claude-sonnet-5"
                        value={custom[field] ?? current}
                        onChange={(e) => setCustom((c) => ({ ...c, [field]: e.target.value }))}
                      />
                      <button type="submit" className="ip-toggle">
                        Use
                      </button>
                    </form>
                  )}
                  <p className="ip-note">
                    {help}
                    {hint ? ` ${hint}.` : ""}
                    {envValue ? ` ${env}=${envValue} is set and wins.` : ""}
                    {lockedBy && !envValue ? ` Set by ${lockedBy}.` : ""} Runs on: <code data-testid={`settings-${field}-effective`}>{effective}</code>
                  </p>
                </div>
              );
            })}
            <p className="ip-note">
              Saved per user in <code>.inspa/settings.json</code> (not committed) and used from the next run on. The fake agent ignores the model.
            </p>
          </>
        )}
        <NewEditorSetting />
        {error && (
          <p className="ip-tile-error" role="alert" data-testid="settings-error">
            {error}
          </p>
        )}
        {saved && !error && (
          <p className="ip-note" role="status" data-testid="settings-saved">
            Saved.
          </p>
        )}
      </section>
    </div>
  );
}
