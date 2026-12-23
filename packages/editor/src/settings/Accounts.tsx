/**
 * The agents the chat can run: is each here, is it signed in, which is in use, and the one thing to do about it. Shown in
 * Agents, on Home, and at the message box when someone sends a message signed out (`SignIn`).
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
}

/** The agents as they are now: asked again while one is signing in or downloading, and when the person comes back. */
export function useAccounts(api: SetupApi): Accounts {
  const [all, setAll] = useState<AgentAccount[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [pressed, setPressed] = useState<AgentAccount["id"] | null>(null);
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
  return { all, failed, pressed, check, act };
}

function Account({ a, refused, canLeave, accounts: { act, check, pressed } }: { a: AgentAccount; refused: boolean; canLeave: boolean; accounts: Accounts }) {
  const [leaving, setLeaving] = useState(false);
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
            {a.canGet ? button(a.problem ? "Try again" : "Get it", "get") : link}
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
          <button type="button" className="st-btn st-btn--ghost" aria-label={`Sign out: ${a.name}`} onClick={() => setLeaving(true)}>
            Sign out
          </button>
        ) : null}
        {a.state === "ready" ? (
          a.inUse && refused ? (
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
          <p>This signs {a.name} out everywhere on this computer, not only in Inspa.</p>
          <div className="st-line">
            <button type="button" className="st-btn" disabled={off} onClick={() => void act("sign-out", a.id).then(() => setLeaving(false))}>
              Sign out
            </button>
            <button type="button" className="st-btn st-btn--ghost" onClick={() => setLeaving(false)}>
              Stay signed in
            </button>
          </div>
        </div>
      ) : null}
      {a.state === "missing" && a.canGet && a.link ? (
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

/** `refused`: the agent in use says it is signed in, and a message just failed because it isn't. */
export function AccountRows({ accounts, refused = false, canLeave = true }: { accounts: Accounts; refused?: boolean; canLeave?: boolean }) {
  const { all, failed } = accounts;
  return (
    <div aria-busy={!all}>
      {failed ? (
        <p className="st-bad" role="alert">
          {failed}
        </p>
      ) : null}
      {all ? (
        all.map((a) => <Account key={a.id} a={a} refused={refused} canLeave={canLeave} accounts={accounts} />)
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
  onReady,
  onClose,
}: {
  api: SetupApi;
  line: string;
  /** A message just failed as signed out, whatever the agent says of itself. */
  refused?: boolean;
  onReady: () => void;
  onClose: () => void;
}) {
  const accounts = useAccounts(api);
  const used = usedAccount(accounts.all);
  // Refused: ready once it has been signed in to again, or the other one is picked.
  const first = useRef<AgentAccount["id"] | null>(null);
  const [renewed, setRenewed] = useState(!refused);
  if (used && !first.current) first.current = used.id;
  if (used && !renewed && (used.state !== "ready" || used.id !== first.current)) setRenewed(true);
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
      aria-label="Sign in to chat"
      data-testid="sign-in"
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
        e.stopPropagation();
      }}
    >
      <div className="st-line">
        <h2 className="st-h3 grow">Sign in to chat</h2>
        <button type="button" className="st-ib" aria-label="Close" title="Close" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>
      <p className="st-muted">{line}</p>
      <AccountRows accounts={accounts} refused={!renewed} canLeave={false} />
    </section>
  );
}
