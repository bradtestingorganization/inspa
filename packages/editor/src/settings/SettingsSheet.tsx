/**
 * Settings (master doc › v2 screens › C10 Settings, connections): a Medium sheet (SF-1) opened by ⌘, or the mark's
 * menu, with a left nav: General ("I ship code"), Appearance, Agents, Connections, Keyboard shortcuts, then any
 * section the host adds (EditorProps.settingsSections). Agents starts with Client (#278) when the host lists clients. Connections live here (Decisions,
 * 29 Nov): the mark menu's Connections and the composer's "Manage agents" open that section.
 *
 * No git words unless "I ship code" is on (Terms). Keys stay on this computer.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ComposerCommands } from "../composer/Composer.js";
import { ShortcutList } from "../sheets/ShortcutsSheet.js";
import { CloudConnection, useCloudEnabled } from "../cloud/SlotHosts.js";
import { FilterThumb } from "../surfaces/GlideHover.js";
import { Sheet } from "../sheets/Sheet.js";
import { useCommands, useSession, useView, useViewApi, type ClientsInfo, type ConnectionsInfo } from "../stores.js";
import type { SettingsSection } from "../view.js";
import { writeShipCode } from "./shipCode.js";
import { readCrashReports, writeCrashReports, type CrashReportsChoice } from "../feedback/feedback.js";
import { flushSync } from "react-dom";
import { THEMES, readTheme, switchTheme, writeTheme, type Theme } from "./theme.js";
import "@inspa/kit/tokens-neutral.css";
import "@inspa/kit/tokens-dark.css";
import "@inspa/kit/sheets.css";

/** A section a host adds to Settings (after the editor's own). */
export interface ExtraSettingsSection {
  id: string;
  label: string;
  render: () => ReactNode;
}

/** The command inspa's MCP server is added with, copied as is (C10). */
export const MCP_COMMAND = "claude mcp add inspa -- inspa mcp";

const NOT_YET = "Not wired in this editor yet (#586)";

const NAV: Array<{ id: SettingsSection; label: string }> = [
  { id: "general", label: "General" },
  { id: "appearance", label: "Appearance" },
  { id: "agents", label: "Agents" },
  { id: "connections", label: "Connections" },
  { id: "shortcuts", label: "Keyboard shortcuts" },
  { id: "privacy", label: "Privacy" },
];

export function SettingsSheet({ onClose, closing, extra = [] }: { onClose: () => void; closing?: boolean; extra?: ExtraSettingsSection[] }) {
  const section = useView((s) => s.settingsSection);
  const view = useViewApi();
  const nav = [...NAV, ...extra.map(({ id, label }) => ({ id, label }))];
  const current = nav.some((n) => n.id === section) ? section : "general";
  const own = extra.find((x) => x.id === current);
  return (
    <Sheet
      size="md"
      title="Settings"
      subtitle="Agents drive inspa; inspa pulls from your tools. Keys stay on this computer."
      onClose={onClose}
      closing={closing}
      testId="sheet-settings"
    >
      <div className="ed-set">
        <nav className="ed-set-nav" aria-label="Settings sections">
          <FilterThumb on={'[aria-current="page"]'} name="nav-thumb" className="ed-nav-thumb" />
          {nav.map((n) => (
            <button
              key={n.id}
              type="button"
              className="ed-set-tab ed-press"
              aria-current={n.id === current ? "page" : undefined}
              data-testid={`editor-settings-tab-${n.id}`}
              onClick={() => view.getState().setSettingsSection(n.id)}
            >
              {n.label}
            </button>
          ))}
        </nav>
        <div className="ed-set-body" data-testid={`editor-settings-${current}`}>
          {own ? (
            own.render()
          ) : current === "connections" ? (
            <Connections />
          ) : current === "agents" ? (
            <Agents />
          ) : current === "shortcuts" ? (
            <Shortcuts />
          ) : current === "privacy" ? (
            <Privacy />
          ) : current === "appearance" ? (
            <Appearance />
          ) : (
            <General />
          )}
        </div>
      </div>
    </Sheet>
  );
}

/**
 * Privacy (FB-2, #1535; PM-Specs-FB): crash reports Ask (default: a toast after a crash, never sent without the click)
 * or Never (no toast; Send feedback in the inspa menu still works). inspa sends nothing by itself either way.
 */
function Privacy() {
  const [choice, setChoice] = useState<CrashReportsChoice>(() => readCrashReports());
  const pick = (c: CrashReportsChoice) => {
    setChoice(c);
    writeCrashReports(c);
  };
  return (
    <section className="ed-set-sec">
      <h3 className="ed-set-h">Privacy</h3>
      <div className="ed-set-row" role="radiogroup" aria-label="Crash reports">
        <span className="ed-set-n">
          <b>Crash reports</b>
          <span className="ed-set-d">After inspa hits a problem, offer to send a report. You see every word first; nothing leaves without your click.</span>
        </span>
        <span className="ed-col">
          {(["ask", "never"] as const).map((c) => (
            <label key={c} className="ed-li ed-li--static">
              <input
                type="radio"
                name="crash-reports"
                checked={choice === c}
                onChange={() => pick(c)}
                data-testid={`editor-settings-crash-${c}`}
              />
              <span>{c === "ask" ? "Ask" : "Never"}</span>
            </label>
          ))}
        </span>
      </div>
    </section>
  );
}

function General() {
  const shipCode = useView((s) => s.shipCode);
  const view = useViewApi();
  return (
    <section className="ed-set-sec">
      <h3 className="ed-set-h">General</h3>
      <label className="ed-set-row">
        <span className="ed-set-n">
          <b>I ship code</b>
          <span className="ed-set-d">Shows code words, Open pull request, Push and the terminal. For design and frontend engineers.</span>
        </span>
        <input
          type="checkbox"
          role="switch"
          className="ed-switch"
          checked={shipCode}
          data-testid="editor-settings-shipcode"
          onChange={(e) => {
            view.getState().setShipCode(e.target.checked);
            writeShipCode(e.target.checked);
          }}
        />
      </label>
    </section>
  );
}

/**
 * Appearance (E14 SY-4, Decisions › Themes, 29 Nov): two themes, Light (neutral) and Dark, or System. Warm is gone
 * from the editor (#596), so there is no canvas tone choice. Each swatch draws its theme with the kit's own tokens.
 */
function Appearance() {
  const [theme, setTheme] = useState<Theme>(() => readTheme());
  // V3-12 MO-TH-1: one crossfade of the whole window; the picked swatch is already checked in the new snapshot.
  const pick = (t: Theme) => {
    if (t === theme) return;
    switchTheme(() => {
      flushSync(() => setTheme(t));
      writeTheme(t);
    });
  };
  return (
    <section className="ed-set-sec">
      <h3 className="ed-set-h">
        Theme <span className="ed-set-hd">The editor's chrome. Your app keeps its own colours</span>
      </h3>
      <div
        className="v-set-themes"
        role="radiogroup"
        aria-label="Theme"
        data-testid="editor-settings-theme"
        onKeyDown={(e) => {
          const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
          if (!step) return;
          e.preventDefault();
          const i = THEMES.findIndex((t) => t.id === theme);
          const next = THEMES[(i + step + THEMES.length) % THEMES.length]!.id;
          pick(next);
          (e.currentTarget.querySelector(`[data-theme-id="${next}"]`) as HTMLElement | null)?.focus();
        }}
      >
        {THEMES.map((t) => (
          <button
            key={t.id}
            type="button"
            role="radio"
            className="v-set-theme"
            aria-checked={t.id === theme}
            tabIndex={t.id === theme ? 0 : -1}
            data-theme-id={t.id}
            data-testid={`editor-settings-theme-${t.id}`}
            onClick={() => pick(t.id)}
          >
            {t.id === "system" ? (
              <span className="v-set-sw v-set-sw--sys" aria-hidden="true">
                <span className="v-set-sw e-neutral" />
                <span className="v-set-sw e-dark" />
              </span>
            ) : (
              <span className={`v-set-sw ${t.id === "dark" ? "e-dark" : "e-neutral"}`} aria-hidden="true" />
            )}
            {t.label}
          </button>
        ))}
      </div>
    </section>
  );
}

function useConnections(): { info: ConnectionsInfo | null; failed: boolean; reload: () => void } {
  const c = useCommands();
  const [info, setInfo] = useState<ConnectionsInfo | null>(null);
  const [failed, setFailed] = useState(false);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!c.loadConnections) return;
    let live = true;
    c.loadConnections().then(
      (i) => live && setInfo(i),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [c, n]);
  return { info, failed, reload: () => setN((x) => x + 1) };
}

function Agents() {
  const c = useCommands();
  // A client's agent takes the place of the project's (#278): when it sets one, the default agent is theirs and the rows lock.
  const client = useSession((s) => (s.client?.agent ? s.client : null));
  const { info, reload } = useConnections();
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const current = chosen ?? info?.defaultAgent;
  const locked = !c.saveSettings || Boolean(client);
  return (
    <>
      <ClientSection
        onPicked={() => {
          // What runs will use changed with the client: read it again.
          setChosen(undefined);
          reload();
        }}
      />
      <section className="ed-set-sec">
        <h3 className="ed-set-h">Agents</h3>
        <p className="ed-set-d" data-testid="editor-settings-agents-note">
          {client
            ? `Set by ${client.name}. Pick None under Client to choose your own.`
            : "Which agent runs your prompts by default. You can pick another per prompt."}
        </p>
        <div role="radiogroup" aria-label="Default agent" className="ed-set-list">
          {(info?.agents ?? []).map((a) => (
            <button
              key={a.id}
              type="button"
              role="radio"
              aria-checked={a.id === current}
              className="ed-set-row ed-press"
              data-testid={`editor-settings-agent-${a.id}`}
              aria-disabled={locked || !a.connected || undefined}
              title={client ? `Set by ${client.name}` : c.saveSettings ? undefined : NOT_YET}
              onClick={() => {
                if (locked || !c.saveSettings || !a.connected) return;
                setChosen(a.id);
                void c.saveSettings({ defaultAgent: a.id });
              }}
            >
              <span className="ed-set-n">
                <b>{a.name}</b>
              </span>
              {a.id === current ? <span className="ed-set-tag">Default</span> : null}
            </button>
          ))}
        </div>
        <SignInRow />
      </section>
    </>
  );
}

/**
 * C10's Sign in row (ON-4), under Agents. Signed out, it says the agent's own sign-in hint verbatim (`signInHint`) and
 * Check again reads the sign-in afresh, with no reload. inspa never holds the agent's tokens (research onboarding §5):
 * the agent's own login, or its API key, signs it in. The composer's "Sign in to Claude" opens Settings here with this
 * row focused.
 */
function SignInRow() {
  const c = useCommands() as ReturnType<typeof useCommands> & ComposerCommands;
  const focus = useView((s) => s.settingsFocus);
  const view = useViewApi();
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focus !== "signin") return;
    // After the sheet's own first focus (its effect runs after this one, in the same commit).
    const id = requestAnimationFrame(() => {
      view.getState().clearSettingsFocus();
      const el = row.current;
      if (!el) return;
      (el.querySelector<HTMLElement>("button:not([aria-disabled])") ?? el).focus();
      el.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(id);
  }, [focus, view]);
  const signedOut = Boolean(c.signInFix);
  return (
    <div ref={row} className="ed-set-row" data-testid="editor-settings-signin" data-signed-out={signedOut || undefined} tabIndex={-1}>
      <span className="ed-set-n">
        <b>{signedOut ? "Sign in to Claude" : "No CLI? Sign in to Claude"}</b>
        <span className="ed-set-d" data-testid="editor-settings-signin-hint">
          {c.signInFix ?? "Or Bedrock, Vertex, Azure under your company's contract"}
        </span>
      </span>
      {signedOut && c.recheckAgent ? (
        <button type="button" className="ed-btn ed-press" data-testid="editor-settings-signin-check" onClick={c.recheckAgent}>
          Check again
        </button>
      ) : (
        <button type="button" className="ed-btn ed-press" aria-disabled="true" title={NOT_YET}>
          Sign in
        </button>
      )}
    </div>
  );
}

/** "None" in the client picker: the project's own agent and house rules. */
export const NO_CLIENT = "None (this project's own settings)";

/**
 * Client (#278, master doc › PANEL-Actions P2-4): which client this project runs under. A client's agent and house rules
 * take the place of the project's, so one client's key or rules never run on another's repo. Drawn only when the host
 * lists clients (the daemon answers 404 without them). Keys never show here: they stay with the daemon.
 */
function ClientSection({ onPicked }: { onPicked: () => void }) {
  const c = useCommands();
  const [info, setInfo] = useState<ClientsInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!c.loadClients) return;
    let live = true;
    c.loadClients().then(
      (i) => live && setInfo(i),
      () => live && setInfo(null),
    );
    return () => {
      live = false;
    };
  }, [c]);
  if (!info) return null;
  const current = info.clients.find((x) => x.id === info.current);
  const pick = (id: string | null) => {
    if (!c.pickClient || busy || id === info.current) return;
    setBusy(true);
    setError("");
    c.pickClient(id).then(
      (next) => {
        setBusy(false);
        if (next) setInfo(next);
        onPicked();
      },
      (e: unknown) => {
        setBusy(false);
        setError(e instanceof Error && e.message ? e.message : "Couldn't change the client");
      },
    );
  };
  const choices: Array<{ id: string | null; name: string }> = [...info.clients, { id: null, name: NO_CLIENT }];
  return (
    <section className="ed-set-sec" data-testid="editor-settings-client">
      <h3 className="ed-set-h">
        Client <span className="ed-set-hd">Its agent and house rules replace this project's</span>
      </h3>
      <div role="radiogroup" aria-label="Client" className="ed-set-list" aria-busy={busy || undefined}>
        {choices.map((x) => (
          <button
            key={x.id ?? "none"}
            type="button"
            role="radio"
            aria-checked={x.id === info.current}
            className="ed-set-row ed-press"
            data-testid={`editor-settings-client-${x.id ?? "none"}`}
            aria-disabled={!c.pickClient || busy || undefined}
            onClick={() => pick(x.id)}
          >
            <span className="ed-set-n">
              <b>{x.name}</b>
            </span>
            {x.id === info.current ? <span className="ed-set-tag ed-set-tag--on">In use</span> : null}
          </button>
        ))}
      </div>
      {error ? (
        <p className="ed-set-d" role="alert" data-testid="editor-settings-client-error">
          {error}
        </p>
      ) : null}
      {current ? (
        <div data-testid="editor-settings-client-set">
          <div className="ed-set-row ed-set-row--sub">
            <span className="ed-set-n">
              <b>Agent</b>
              <span className="ed-set-d">{current.agent ?? "This project's agent"}</span>
            </span>
            <span className="ed-set-tag">Set by {current.name}</span>
          </div>
          <div className="ed-set-row ed-set-row--sub">
            <span className="ed-set-n">
              <b>House rules</b>
              <span className="ed-set-d">{current.rules ?? "This project's house rules"}</span>
            </span>
            <span className="ed-set-tag">Set by {current.name}</span>
          </div>
        </div>
      ) : null}
    </section>
  );
}

function Connections() {
  const c = useCommands();
  const cloudEnabled = useCloudEnabled();
  const { info, failed } = useConnections();
  return (
    <>
      <section className="ed-set-sec" data-testid="editor-conn-agents">
        <h3 className="ed-set-h">
          Agents <span className="ed-set-hd">They drive inspa and run your prompts</span>
        </h3>
        {failed ? <p className="ed-set-d">Couldn't read your agents. Close Settings and open it again.</p> : null}
        {!c.loadConnections ? (
          <p className="ed-set-d" title={NOT_YET}>
            Agents show here once the host lists them.
          </p>
        ) : null}
        {(info?.agents ?? []).map((a) => (
          <div key={a.id} className="ed-set-row" data-testid={`editor-conn-agent-${a.id}`}>
            <span className="ed-set-av" aria-hidden="true">
              {a.name.slice(0, 2)}
            </span>
            <span className="ed-set-n">
              <b>{a.name}</b>
              {a.detail ? <span className="ed-set-d">{a.detail}</span> : null}
            </span>
            <span className={a.connected ? "ed-set-tag ed-set-tag--on" : "ed-set-tag"}>{a.connected ? "Connected" : "Not connected"}</span>
          </div>
        ))}
        {info ? <CostCaps info={info} /> : null}
      </section>

      <section className="ed-set-sec" data-testid="editor-conn-data">
        <h3 className="ed-set-h">
          Data <span className="ed-set-hd">Where a frame's calls go when no fixture answers</span>
        </h3>
        {info ? <LiveUrl key={info.liveUrl ?? ""} liveUrl={info.liveUrl} save={c.saveSettings} /> : null}
      </section>

      {/* SY-8: whether the signed Cloud bundle is mounted, and why not when it was refused (#953). Only once the host loads Cloud. */}
      {cloudEnabled && (
        <section className="ed-set-sec" data-testid="editor-conn-cloud">
          <h3 className="ed-set-h">
            Cloud <span className="ed-set-hd">Comments, presence and private links, on a paid account</span>
          </h3>
          <CloudConnection />
        </section>
      )}

      <section className="ed-set-sec" data-testid="editor-conn-mcp">
        <h3 className="ed-set-h">
          inspa as an MCP server <span className="ed-set-hd">For agents outside inspa</span>
        </h3>
        <div className="ed-set-row">
          <span className="ed-set-n">
            <b>{info?.mcp === "running" ? "Running" : info?.mcp === "stopped" ? "Stopped" : "Status unknown"}</b>
            <span className="ed-set-d">stdio · inspa mcp · tools from @inspa/protocol</span>
          </span>
        </div>
        <CopyRow text={MCP_COMMAND} />
      </section>

      <section className="ed-set-sec">
        <h3 className="ed-set-h">
          Bring work in, one way <span className="ed-set-hd">In only. Nothing goes back out or syncs</span>
        </h3>
        <SoonRow name="Figma" detail="Frames in as explore drafts, variables in as token proposals" action="Connect" />
        <SoonRow name="Paper" detail="Frames in as references" action="Connect" />
      </section>

      <section className="ed-set-sec">
        <h3 className="ed-set-h">Builders, assets and data</h3>
        <SoonRow name="v0, Lovable, Bolt, Replit, Figma Make" detail="Import an app into a real project" action="Import" />
        <SoonRow name="Storybook" detail="Stories become frames" action="Connect" />
        <SoonRow name="Any MCP server" detail="Your APIs, your data, your tools" action="Add server" />
      </section>

      <section className="ed-set-sec" data-testid="editor-conn-extensions">
        <h3 className="ed-set-h">
          Extensions <span className="ed-set-hd">{info ? `${info.extensions.length} in this project` : ""}</span>
        </h3>
        <div className="ed-set-row">
          <span className="ed-set-n">
            <b>
              From <code>inspa/extensions/</code>
            </b>
            <span className="ed-set-d">Critics, checks, house rules, reviewed like code</span>
          </span>
          <button
            type="button"
            className="ed-btn ed-press"
            aria-disabled={!c.openExtensions || undefined}
            title={c.openExtensions ? undefined : NOT_YET}
            onClick={() => c.openExtensions?.()}
          >
            Open folder
          </button>
        </div>
        {(info?.extensions ?? []).map((x) => (
          <div key={x.name} className="ed-set-row ed-set-row--sub">
            <code>{x.name}</code>
            <span className="ed-set-d">· {x.kind}</span>
          </div>
        ))}
      </section>
    </>
  );
}

function CostCaps({ info }: { info: ConnectionsInfo }) {
  const c = useCommands();
  return (
    <>
      {info.agents
        .filter((a) => a.connected)
        .map((a) => (
          <CostCap key={a.id} agent={a.id} name={a.name} spent={a.spentToday} cap={info.costCaps[a.id]} save={c.saveSettings} />
        ))}
    </>
  );
}

function CostCap({
  agent,
  name,
  spent,
  cap,
  save,
}: {
  agent: string;
  name: string;
  spent?: number;
  cap?: number;
  save?: (p: { costCap: { agent: string; dollars: number | null } }) => Promise<void>;
}) {
  const [value, setValue] = useState(cap !== undefined ? cap.toFixed(2) : "");
  // The cap as saved now. Emptying the field removes it; emptying it again does nothing.
  const [saved, setSaved] = useState(cap);
  const [state, setState] = useState<"idle" | "saved" | "removed" | "bad" | "failed">("idle");
  const [reason, setReason] = useState("");
  const commit = () => {
    if (!save) return;
    const empty = value.trim() === "";
    if (empty && saved === undefined) return;
    const dollars = empty ? null : Number(value);
    if (dollars !== null && (!Number.isFinite(dollars) || dollars < 0)) {
      setState("bad");
      return;
    }
    if (dollars !== null && dollars === saved) return;
    save({ costCap: { agent, dollars } }).then(
      () => {
        setSaved(dollars ?? undefined);
        setState(dollars === null ? "removed" : "saved");
      },
      (e: unknown) => {
        setReason(e instanceof Error && e.message ? e.message : "Couldn't save it");
        setState("failed");
      },
    );
  };
  const id = `ed-cap-${agent}`;
  return (
    <div className="ed-set-row">
      <span className="ed-set-n">
        <label htmlFor={id}>
          <b>Daily cost cap · {name}</b>
        </label>
        <span className="ed-set-d">
          {spent !== undefined ? `$${spent.toFixed(2)} today` : "Per agent"}
          <span role={state === "failed" ? "alert" : undefined} data-testid={`editor-conn-cap-state-${agent}`}>
            {state === "saved"
              ? " · Saved"
              : state === "removed"
                ? " · No cap"
                : state === "bad"
                  ? " · Enter an amount in dollars"
                  : state === "failed"
                    ? ` · ${reason}`
                    : ""}
          </span>
        </span>
      </span>
      <span className="ed-set-cap">
        $
        <input
          id={id}
          className="ed-set-in"
          inputMode="decimal"
          placeholder="No cap"
          value={value}
          disabled={!save}
          title={save ? undefined : NOT_YET}
          data-testid={`editor-conn-cap-${agent}`}
          onChange={(e) => {
            setValue(e.target.value);
            setState("idle");
          }}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
          }}
        />
        / day
      </span>
    </div>
  );
}

/** DA-6: the Live URL. Optional: with none, a call no fixture answers shows a Missing data chip on its frame. Read only, never recorded. */
function LiveUrl({ liveUrl, save }: { liveUrl?: string; save?: (p: { liveUrl: string | null }) => Promise<void> }) {
  const [value, setValue] = useState(liveUrl ?? "");
  const [saved, setSaved] = useState(liveUrl ?? "");
  const [state, setState] = useState<"idle" | "saved" | "removed" | "failed">("idle");
  const [reason, setReason] = useState("");
  const commit = () => {
    const next = value.trim();
    if (!save || next === saved) return;
    save({ liveUrl: next || null }).then(
      () => {
        setSaved(next);
        setState(next ? "saved" : "removed");
      },
      (e: unknown) => {
        setReason(e instanceof Error && e.message ? e.message : "Couldn't save it");
        setState("failed");
      },
    );
  };
  return (
    <div className="ed-set-row">
      <span className="ed-set-n">
        <label htmlFor="ed-live-url">
          <b>Live URL</b>
        </label>
        <span className="ed-set-d">
          Optional. Calls with no fixture go to this API instead, read only and never recorded. With none, they show Missing data on the frame.
          <span role={state === "failed" ? "alert" : undefined} data-testid="editor-conn-liveurl-state">
            {state === "saved" ? " · Saved" : state === "removed" ? " · Removed" : state === "failed" ? ` · ${reason}` : ""}
          </span>
        </span>
      </span>
      <input
        id="ed-live-url"
        className="ed-set-in"
        type="url"
        placeholder="https://api.example.com"
        value={value}
        disabled={!save}
        title={save ? undefined : NOT_YET}
        data-testid="editor-conn-liveurl"
        onChange={(e) => {
          setValue(e.target.value);
          setState("idle");
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
        }}
      />
    </div>
  );
}

function CopyRow({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="v-copy">
      <input className="u" readOnly value={text} aria-label="MCP command" data-testid="editor-conn-mcp-cmd" />
      <button
        type="button"
        data-testid="editor-conn-mcp-copy"
        onClick={() => {
          void navigator.clipboard?.writeText(text).then(
            () => setCopied(true),
            () => setCopied(false),
          );
        }}
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

function SoonRow({ name, detail, action }: { name: string; detail: string; action: string }) {
  return (
    <div className="ed-set-row">
      <span className="ed-set-n">
        <b>{name}</b>
        <span className="ed-set-d">{detail}</span>
      </span>
      <button type="button" className="ed-btn ed-press" aria-disabled="true" title={NOT_YET}>
        {action}
      </button>
    </div>
  );
}

function Shortcuts() {
  return (
    <section className="ed-set-sec" data-testid="editor-shortcuts">
      <h3 className="ed-set-h">Keyboard shortcuts</h3>
      <ShortcutList />
    </section>
  );
}
