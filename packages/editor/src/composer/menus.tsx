/**
 * The composer's menus (master doc › E10 Composer, "CM-3 Input menus"): each opens above the composer, anchored to
 * what opened it; ↑ ↓ move, ↵ picks, Esc closes the top one only. The + menu (CM-3a), the @ list (CM-3c) and the agent
 * picker (CM-8). Kit classes only (.v-menu.v-cmenu, .v-li, .v-gh, .v-sep, .v-kind, .v-mi); presentational: the
 * composer owns which is open and what a pick does.
 */
import { useEffect, useState, type ReactNode } from "react";
import { keyText } from "../keyText.js";
import { PERMISSION_LABEL, PERMISSION_MODES, type PermissionMode, type Where } from "./store.js";
import { usedAccount, useAccounts } from "../settings/Accounts.js";
import type { AgentAccount, SetupApi } from "../settings/setupApi.js";
import { KIND_LABEL, type Mention, type MentionKind } from "./mentions.js";

const noBlur = (e: React.MouseEvent) => e.preventDefault();

/** One row of the + menu; a row whose host command hasn't landed is left out, never shown disabled. */
export interface PlusItem {
  id: string;
  label: string;
  key?: string;
  run: () => void;
}

export function PlusMenu({ items, tools, onConnect }: { items: readonly PlusItem[]; tools: readonly { id: string; name: string }[]; onConnect?: () => void }) {
  return (
    <div className="v-menu v-cmenu ed-cmenu" role="menu" aria-label="Add" data-testid="composer-plus-menu">
      {items.map((it) => (
        <button key={it.id} type="button" role="menuitem" className="v-li" data-testid={`composer-plus-${it.id}`} onMouseDown={noBlur} onClick={it.run}>
          <span>{it.label}</span>
          {it.key && <span className="k2">{keyText(it.key)}</span>}
        </button>
      ))}
      {(tools.length > 0 || onConnect) && <div className="v-sep" role="separator" />}
      {tools.length > 0 && <div className="v-gh">MCP tools</div>}
      {tools.map((t) => (
        <div key={t.id} role="menuitem" className="v-li" aria-disabled="true" data-testid={`composer-plus-mcp-${t.id}`}>
          <span>{t.name}</span>
          <span className="v-kind">connected</span>
        </div>
      ))}
      {onConnect && (
        <button type="button" role="menuitem" className="v-li" data-testid="composer-plus-connect-mcp" onMouseDown={noBlur} onClick={onConnect}>
          <span>Connect an MCP tool…</span>
        </button>
      )}
    </div>
  );
}

export function MentionMenu({
  rows,
  kind,
  active,
  onPick,
}: {
  rows: readonly Mention[];
  kind: MentionKind | null;
  active: number;
  onPick: (m: Mention) => void;
}) {
  return (
    <div className="v-menu v-cmenu ed-cmenu" role="listbox" id="composer-mentions" aria-label="Mention" data-testid="composer-mention-menu">
      {kind && (
        <div className="v-gh">
          <span className="v-cfilter">@{kind}:</span>
        </div>
      )}
      {rows.length === 0 && <div className="v-mnote">Nothing by that name</div>}
      {rows.map((m, i) => (
        <div
          key={`${m.kind}:${m.id}`}
          id={`composer-mention-${i}`}
          role="option"
          aria-selected={i === active}
          className={`v-li${i === active ? " v-li--on" : ""}`}
          data-testid={`composer-mention-${m.kind}-${m.id}`}
          onMouseDown={noBlur}
          onClick={() => onPick(m)}
        >
          {m.kind === "component" ? <span className="v-glyph">◇</span> : null}
          <span>{m.label}</span>
          <span className="v-kind">{KIND_LABEL[m.kind]}</span>
        </div>
      ))}
    </div>
  );
}

interface ModelSettings {
  resolved: { provider: string; edit: string };
  providers: ReadonlyArray<{ id: string; models: ReadonlyArray<{ id: string; hint: string }> }>;
}
const askModels = (model?: string): Promise<ModelSettings | null> =>
  fetch("/api/settings", model === undefined ? undefined : { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ model }) })
    .then((r) => (r.ok ? (r.json() as Promise<ModelSettings>) : null))
    .then((s) => (s?.resolved && Array.isArray(s.providers) ? s : null))
    .catch(() => null);
/** "Claude Opus"; null: the agent's own choice, so the agent is named. */
const modelName = ({ resolved }: ModelSettings): string | null =>
  resolved.edit === "default"
    ? null
    : resolved.provider === "claude"
      ? `Claude ${resolved.edit[0]?.toUpperCase() ?? ""}${resolved.edit.slice(1)}`
      : resolved.edit.replace(/^gpt/, "GPT");

/** The model messages run on, by name, read again when the agent changes. */
export function useModel(agent: string | undefined): [string | null, (name: string | null) => void] {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void askModels().then((s) => live && setName(s ? modelName(s) : null));
    return () => {
      live = false;
    };
  }, [agent]);
  return [name, setName];
}

const ACCOUNT_NOTE: Record<AgentAccount["state"], string> = {
  ready: "",
  "signed-out": "Sign in",
  waiting: "Signing in",
  missing: "Get it",
  getting: "Getting it",
  unknown: "Check it",
};

/** Which agent runs messages, and on which model. One that isn't ready opens signing in. */
export function AgentMenu({
  setup,
  spend,
  onSwitched,
  onModel,
  onSignIn,
  mode,
  onMode,
}: {
  setup: SetupApi;
  spend?: { today: number; cap?: number };
  onSwitched?: () => void;
  onModel: (name: string | null) => void;
  onSignIn: () => void;
  mode?: PermissionMode;
  onMode?: (mode: PermissionMode) => void;
}) {
  const { all, failed, act } = useAccounts(setup);
  const used = usedAccount(all)?.id;
  const [models, setModels] = useState<ModelSettings | null>(null);
  useEffect(() => {
    let live = true;
    void askModels().then((s) => live && setModels(s));
    return () => {
      live = false;
    };
  }, [used]);
  const offered = models?.providers.find((p) => p.id === models.resolved.provider)?.models ?? [];
  return (
    <div className="v-menu v-cmenu ed-cmenu ed-cmenu--agent" role="menu" aria-label="Agent" data-testid="composer-agent-menu">
      <div className="v-gh">Runs it</div>
      {all ? null : <div className="v-mnote">{failed ?? "Checking…"}</div>}
      {all?.map((a) => (
        <button
          key={a.id}
          type="button"
          role="menuitemradio"
          aria-checked={a.inUse}
          className={`v-li${a.inUse ? " v-li--sel" : ""}`}
          data-testid={`composer-agent-${a.id}`}
          onMouseDown={noBlur}
          onClick={() => (a.state !== "ready" ? onSignIn() : a.inUse ? undefined : void act("use", a.id).then(onSwitched))}
        >
          <span>{a.name}</span>
          <span className="v-kind">{a.inUse && a.state === "ready" ? "In use" : ACCOUNT_NOTE[a.state]}</span>
        </button>
      ))}
      {all && failed ? (
        <div className="v-mnote" role="alert">
          {failed}
        </div>
      ) : null}
      {models && offered.length > 1 && (
        <>
          <div className="v-sep" role="separator" />
          <div className="v-gh">Model</div>
          {offered.map((m) => (
            <button
              key={m.id}
              type="button"
              role="menuitemradio"
              aria-checked={m.id === models.resolved.edit}
              className={`v-li${m.id === models.resolved.edit ? " v-li--sel" : ""}`}
              data-testid={`composer-model-${m.id}`}
              onMouseDown={noBlur}
              onClick={() =>
                void askModels(m.id === "default" ? "" : m.id).then((s) => {
                  if (!s) return;
                  setModels(s);
                  onModel(modelName(s));
                })
              }
            >
              <span>{m.id === "default" ? "Your usual one" : (modelName({ ...models, resolved: { ...models.resolved, edit: m.id } }) ?? m.id)}</span>
            </button>
          ))}
        </>
      )}
      {mode && onMode && <ModeRows mode={mode} onPick={onMode} />}
      {spend && (
        <div className="v-mnote v-spend" data-testid="composer-spend">
          {spend.cap ? `${money(spend.today)} of ${money(spend.cap)} today` : `${money(spend.today)} today`}
        </div>
      )}
    </div>
  );
}

const money = (n: number) => `$${n.toFixed(2)}`;

/** A grey mention chip (CM-5) or the agent's own chip. */
export function MentionChip({ m, children }: { m: Mention; children?: ReactNode }) {
  return (
    <span className="v-mention" data-testid={`composer-chip-${m.kind}-${m.id}`} title={`${KIND_LABEL[m.kind]} ${m.label}`}>
      @{m.label}
      {children}
    </span>
  );
}

const MODE_HINT: Record<PermissionMode, string> = {
  ask: "Shows each change and waits for you",
  visual: "Looks and layout only, never logic",
  auto: "Edits without asking",
};
const AUTO_KEY = "inspa.editor.autoOk";
const autoAllowed = () => {
  try {
    return localStorage.getItem(AUTO_KEY) === "1";
  } catch {
    return false;
  }
};

/** What the agent may do without asking. Auto asks once (amber), then remembers on this computer. */
function ModeRows({ mode, onPick }: { mode: PermissionMode; onPick: (m: PermissionMode) => void }) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <div className="v-sep" role="separator" />
      <div className="v-gh">What it may do</div>
      {PERMISSION_MODES.map((m) => (
        <button
          key={m}
          type="button"
          role="menuitemradio"
          aria-checked={m === mode}
          className={`v-li${m === mode ? " v-li--sel" : ""}`}
          data-testid={`composer-mode-${m}`}
          onMouseDown={noBlur}
          onClick={() => (m === "auto" && !autoAllowed() ? setAsking(true) : onPick(m))}
        >
          <span>{PERMISSION_LABEL[m]}</span>
          <span className="v-kind">{MODE_HINT[m]}</span>
        </button>
      ))}
      {asking && (
        <div
          className="v-mnote"
          style={{ background: "var(--warn-soft)", color: "var(--warn-text)" }}
          role="alertdialog"
          aria-label="Allow Auto?"
          data-testid="composer-auto-ask"
        >
          Auto lets the agent change files without asking. It asks only this once.
          <button
            type="button"
            className="v-li"
            data-testid="composer-auto-ok"
            onMouseDown={noBlur}
            onClick={() => {
              try {
                localStorage.setItem(AUTO_KEY, "1");
              } catch {
                // Blocked storage: it asks again next time.
              }
              onPick("auto");
            }}
          >
            Allow Auto
          </button>
        </div>
      )}
    </>
  );
}

const WHERE: ReadonlyArray<{ id: Where; name: string; note: string }> = [
  { id: "app", name: "In my app", note: "Changes your pages. Goes in the pull request." },
  { id: "prototype", name: "Prototype", note: "Tries the idea on your app. Stays out of the pull request until you add it." },
];

/** Where the next change goes. */
export function WhereMenu({ where, onPick }: { where: Where; onPick: (where: Where) => void }) {
  return (
    <div className="v-menu v-cmenu ed-cmenu ed-cmenu--where" role="menu" aria-label="Where it goes" data-testid="composer-where-menu">
      {WHERE.map((w) => (
        <button
          key={w.id}
          type="button"
          role="menuitemradio"
          aria-checked={w.id === where}
          className="ed-where-row"
          data-where={w.id}
          data-testid={`composer-where-${w.id}`}
          onMouseDown={noBlur}
          onClick={() => onPick(w.id)}
        >
          <i aria-hidden="true" />
          <span>
            <b>{w.name}</b>
            {w.note}
          </span>
          {w.id === where && (
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3.500 8.500l3 3 6-7" />
            </svg>
          )}
        </button>
      ))}
    </div>
  );
}
