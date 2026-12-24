/**
 * The agents the chat can run: is each here, is it signed in, which is in use, and the one thing to do about it. Shown in
 * Agents, on Home, and at the message box when someone sends a message signed out (`SignIn`). The model services that take
 * the person's own API key are under "Use another AI" until they are added.
 */
import "@inspa/kit/sheets.css";
import { useCallback, useEffect, useRef, useState } from "react";
import { CheckIcon, CloseIcon } from "./Dialog.js";
import type { AccountAction, AgentAccount, SetupApi } from "./setupApi.js";

const busy = (a: AgentAccount) => a.state === "waiting" || a.state === "getting";
export const usedAccount = (all: readonly AgentAccount[] | null) => all?.find((a) => a.inUse);

export interface Accounts {
  /** Null until the first answer. */
  all: AgentAccount[] | null;
  failed: string | null;
  /** The agent a button was pressed on and hasn't answered for. */
  pressed: AgentAccount["id"] | null;
  /** Ask again; `afresh` says Checking until the answer. */
  check: (afresh?: boolean) => void;
  act: (action: AccountAction, agent: AgentAccount["id"], code?: string) => Promise<void>;
  /** Add a model service with this key; why not, when it was refused. */
  addKey: (agent: AgentAccount["id"], key: string) => Promise<string | null>;
  /** How many keys were added or changed here. */
  added: number;
}

/** The agents as they are now: asked again while one is signing in or downloading, and when the person comes back. */
export function useAccounts(api: SetupApi): Accounts {
  const [all, setAll] = useState<AgentAccount[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [pressed, setPressed] = useState<AgentAccount["id"] | null>(null);
  const [added, setAdded] = useState(0);
  const asked = useRef(0);
  const take = useCallback(async (work: Promise<AgentAccount[]>) => {
    const id = ++asked.current;
    try {
      const now = await work;
      if (asked.current !== id) return;
      setAll(now);
      setFailed(null);
    } catch (e) {
      if (asked.current === id) setFailed(e instanceof Error ? e.message : String(e));
    }
  }, []);
  const check = useCallback(
    (afresh = false) => {
      if (afresh) setAll(null);
      void take(api.accounts());
    },
    [api, take],
  );
  useEffect(() => {
    void take(api.accounts());
    const again = () => void take(api.accounts());
    window.addEventListener("focus", again);
    return () => {
      asked.current++;
      window.removeEventListener("focus", again);
    };
  }, [api, take]);
  const working = !!all?.some(busy);
  useEffect(() => {
    if (!working || pressed) return;
    const timer = setInterval(() => void take(api.accounts()), 1000);
    return () => clearInterval(timer);
  }, [working, pressed, api, take]);
  const act = useCallback(
    async (action: AccountAction, agent: AgentAccount["id"], code?: string) => {
      setPressed(agent);
      await take(api.onAccount(action, agent, code));
      setPressed(null);
    },
    [api, take],
  );
  const addKey = useCallback(
    async (agent: AgentAccount["id"], key: string) => {
      setPressed(agent);
      try {
        const now = await api.onAccount("key", agent, key);
        asked.current++;
        setAll(now);
        setFailed(null);
        setAdded((n) => n + 1);
        return null;
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      } finally {
        setPressed(null);
      }
    },
    [api],
  );
  return { all, failed, pressed, check, act, addKey, added };
}

/** Paste a key. It goes to Inspa on this computer, which asks the service whether it works. */
function KeyForm({ a, accounts: { addKey, pressed }, onAdded }: { a: AgentAccount; accounts: Accounts; onAdded: () => void }) {
  const [refused, setRefused] = useState<string | null>(null);
  const checking = pressed === a.id;
  return (
    <form
      className="st-step"
      data-testid={`key-${a.id}`}
      onSubmit={(e) => {
        e.preventDefault();
        const key = String(new FormData(e.currentTarget).get("key")).trim();
        if (!key || pressed !== null) return;
        setRefused(null);
        void addKey(a.id, key).then((why) => (why === null ? onAdded() : setRefused(why)));
      }}
    >
      <p>
        {a.link ? (
          <a href={a.link} target="_blank" rel="noreferrer">
            Get a key from {a.name}
          </a>
        ) : null}
        , then paste it here. You pay {a.name} for what you use.
      </p>
      <div className="st-line">
        <input
          className="st-in grow"
          type="password"
          name="key"
          aria-label={`${a.name} API key`}
          placeholder="API key"
          autoComplete="off"
          spellCheck={false}
          autoFocus
          disabled={checking}
        />
        <button type="submit" className="st-btn st-btn--primary" disabled={pressed !== null}>
          {checking ? "Checking…" : "Add"}
        </button>
      </div>
      {refused ? (
        <p className="st-bad" role="alert">
          {refused}
        </p>
      ) : (
        <p className="st-muted">The key stays on this computer, outside your project.</p>
      )}
    </form>
  );
}

/** The model services that aren't added yet, one open at a time. */
function MoreAgents({ offers, accounts, open: first }: { offers: AgentAccount[]; accounts: Accounts; open: boolean }) {
  const [open, setOpen] = useState(first);
  const [picked, setPicked] = useState<AgentAccount["id"] | null>(null);
  if (!offers.length) return null;
  if (!open)
    return (
      <div className="st-agent">
        <div>
          <b>Another AI</b>
          <br />
          <span className="st-muted">GLM, Kimi, Gemini, GPT and more, with your own key</span>
        </div>
        <button type="button" className="st-btn" onClick={() => setOpen(true)}>
          Choose
        </button>
      </div>
    );
  return (
    <div data-testid="more-agents">
      {offers.map((a) => (
        <div key={a.id} data-testid={`account-${a.id}`} data-state={a.state}>
          <div className="st-agent">
            <div>
              <b>{a.name}</b>
              <br />
              <span className="st-muted">{a.detail}</span>
            </div>
            <button
              type="button"
              className="st-btn"
              aria-label={picked === a.id ? `Close: ${a.name}` : `Add a key: ${a.name}`}
              aria-expanded={picked === a.id}
              disabled={accounts.pressed !== null}
              onClick={() => setPicked(picked === a.id ? null : a.id)}
            >
              {picked === a.id ? "Close" : "Add a key"}
            </button>
          </div>
          {picked === a.id ? <KeyForm a={a} accounts={accounts} onAdded={() => setPicked(null)} /> : null}
        </div>
      ))}
    </div>
  );
}

function Account({ a, refused, canLeave, accounts }: { a: AgentAccount; refused: boolean; canLeave: boolean; accounts: Accounts }) {
  const { act, check, pressed } = accounts;
  const [leaving, setLeaving] = useState(false);
  const [renewing, setRenewing] = useState(false);
  const off = pressed !== null;
  const button = (label: string, action: AccountAction, look = "") => (
    <button type="button" className={`st-btn${look}`} aria-label={`${label}: ${a.name}`} disabled={off} onClick={() => void act(action, a.id)}>
      {label}
    </button>
  );
  const link = a.link ? (
    <a className="st-btn" href={a.link} target="_blank" rel="noreferrer">
      Get {a.name}
    </a>
  ) : null;
  return (
    <div data-testid={`account-${a.id}`} data-state={a.state} data-in-use={a.inUse || undefined}>
      <div className="st-agent">
        <div>
          <b>{a.name}</b>
          <br />
          <span className="st-muted" role="status">
            {a.detail}
          </span>
          {a.problem ? <p className="st-bad st-why">{a.problem}</p> : null}
        </div>
        {a.state === "missing" ? (
          <>
            {a.canGet ? button(a.problem ? "Try again" : a.service ? "Get Claude Code" : "Get it", "get") : link}
            {a.canGet ? null : (
              <button type="button" className="st-btn" onClick={() => check(true)}>
                Check again
              </button>
            )}
          </>
        ) : null}
        {a.state === "signed-out" ? button("Sign in", "sign-in", a.inUse ? " st-btn--primary" : "") : null}
        {busy(a) ? button("Cancel", "cancel") : null}
        {a.state === "unknown" ? (
          <button type="button" className="st-btn" onClick={() => check(true)}>
            Check again
          </button>
        ) : null}
        {a.state === "ready" && canLeave && a.canSignOut && !leaving ? (
          <button
            type="button"
            className="st-btn st-btn--ghost"
            aria-label={`${a.service ? "Remove key" : "Sign out"}: ${a.name}`}
            onClick={() => setLeaving(true)}
          >
            {a.service ? "Remove key" : "Sign out"}
          </button>
        ) : null}
        {a.state === "ready" ? (
          a.inUse && refused && a.service ? (
            <button type="button" className="st-btn st-btn--primary" aria-label={`Change the key: ${a.name}`} disabled={off} onClick={() => setRenewing(true)}>
              Change the key
            </button>
          ) : a.inUse && refused ? (
            button("Sign in again", "sign-in", " st-btn--primary")
          ) : a.inUse ? (
            <span className="st-ok">
              <CheckIcon />
              In use
            </span>
          ) : (
            button("Use this", "use")
          )
        ) : null}
      </div>
      {a.state === "ready" && leaving ? (
        <div className="st-step">
          <p>
            {a.service
              ? `This deletes the key from this computer. It still works until you delete it at ${a.name} too.`
              : `This signs ${a.name} out everywhere on this computer, not only in Inspa.`}
          </p>
          <div className="st-line">
            <button type="button" className="st-btn" disabled={off} onClick={() => void act("sign-out", a.id).then(() => setLeaving(false))}>
              {a.service ? "Remove key" : "Sign out"}
            </button>
            <button type="button" className="st-btn st-btn--ghost" onClick={() => setLeaving(false)}>
              {a.service ? "Keep it" : "Stay signed in"}
            </button>
          </div>
        </div>
      ) : null}
      {renewing ? <KeyForm a={a} accounts={accounts} onAdded={() => setRenewing(false)} /> : null}
      {a.state === "missing" && a.canGet && a.link && !a.service ? (
        <div className="st-step">
          <p className="st-muted">
            Get it adds {a.name} to this computer, from {a.id === "claude" ? "Anthropic" : "OpenAI"}. You can also{" "}
            <a href={a.link} target="_blank" rel="noreferrer">
              get it yourself
            </a>
            .
          </p>
        </div>
      ) : null}
      {a.state === "waiting" && a.url ? (
        <div className="st-step">
          <p>
            No page in your browser?{" "}
            <a href={a.url} target="_blank" rel="noreferrer">
              Open the sign-in page
            </a>
          </p>
          {a.takesCode ? (
            <form
              className="st-line"
              onSubmit={(e) => {
                e.preventDefault();
                const code = String(new FormData(e.currentTarget).get("code")).trim();
                if (code) void act("code", a.id, code);
              }}
            >
              <input
                className="st-in grow"
                name="code"
                aria-label="Code from the page"
                placeholder="If the page shows a code, paste it here"
                autoComplete="off"
                spellCheck={false}
              />
              <button type="submit" className="st-btn" disabled={off}>
                Continue
              </button>
            </form>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** `refused`: the agent in use says it is signed in, and a message just failed because it isn't. `more`: show what can be added. */
export function AccountRows({
  accounts,
  refused = false,
  canLeave = true,
  more = false,
}: {
  accounts: Accounts;
  refused?: boolean;
  canLeave?: boolean;
  more?: boolean;
}) {
  const { all, failed } = accounts;
  return (
    <div aria-busy={!all}>
      {failed ? (
        <p className="st-bad" role="alert">
          {failed}
        </p>
      ) : null}
      {all ? (
        <>
          {all
            .filter((a) => a.state !== "no-key" || a.inUse)
            .map((a) =>
              a.state === "no-key" ? (
                <div key={a.id} data-testid={`account-${a.id}`} data-state={a.state} data-in-use>
                  <div className="st-agent">
                    <div>
                      <b>{a.name}</b>
                      <br />
                      <span className="st-muted">It needs your key</span>
                    </div>
                  </div>
                  <KeyForm a={a} accounts={accounts} onAdded={() => {}} />
                </div>
              ) : (
                <Account key={a.id} a={a} refused={refused} canLeave={canLeave} accounts={accounts} />
              ),
            )}
          <MoreAgents offers={all.filter((a) => a.state === "no-key" && !a.inUse)} accounts={accounts} open={more} />
        </>
      ) : (
        <div className="st-agent">
          <span className="st-muted">{failed ? "Couldn't check your agents" : "Checking Claude Code and Codex…"}</span>
          {failed ? (
            <button type="button" className="st-btn" onClick={() => accounts.check(true)}>
              Check again
            </button>
          ) : null}
        </div>
      )}
    </div>
  );
}

/** Sign in where the person is; `onReady` once the agent in use can run. */
export function SignIn({
  api,
  line,
  refused = false,
  more = false,
  onReady,
  onClose,
}: {
  api: SetupApi;
  line: string;
  /** A message just failed as signed out, whatever the agent says of itself. */
  refused?: boolean;
  /** They asked for another AI: done once one is added or picked. */
  more?: boolean;
  onReady: () => void;
  onClose: () => void;
}) {
  const accounts = useAccounts(api);
  const used = usedAccount(accounts.all);
  // Refused: ready once it has been signed in to again, or the other one is picked.
  const first = useRef<AgentAccount["id"] | null>(null);
  const [renewed, setRenewed] = useState(!refused && !more);
  if (used && !first.current) first.current = used.id;
  if (used && !renewed && (used.state !== "ready" || used.id !== first.current || accounts.added > 0)) setRenewed(true);
  const ready = renewed && used?.state === "ready";
  const done = useRef(onReady);
  done.current = onReady;
  useEffect(() => {
    if (ready) done.current();
  }, [ready]);
  const box = useRef<HTMLElement>(null);
  useEffect(() => box.current?.focus(), []);
  return (
    <section
      ref={box}
      tabIndex={-1}
      className="st-signin"
      aria-label={more ? "Use another AI" : "Sign in to chat"}
      data-testid="sign-in"
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
        e.stopPropagation();
      }}
    >
      <div className="st-line">
        <h2 className="st-h3 grow">{more ? "Use another AI" : "Sign in to chat"}</h2>
        <button type="button" className="st-ib" aria-label="Close" title="Close" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>
      <p className="st-muted">{line}</p>
      <AccountRows accounts={accounts} refused={refused && !renewed} canLeave={false} more={more} />
    </section>
  );
}
