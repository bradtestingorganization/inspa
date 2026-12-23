/** Set up your agents: Inspa's own chat and GitHub on the left, the coding agent the person already uses on the right. */
import "@inspa/kit/sheets.css";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { CheckIcon } from "./Dialog.js";
import type { AgentsSetup, OwnAgent, SetupApi } from "./setupApi.js";

const NAMES: Record<OwnAgent, string> = { claude: "Claude Code", codex: "Codex", cursor: "Cursor" };
const ORDER: OwnAgent[] = ["claude", "codex", "cursor"];
const GITHUB_LOGIN = "gh auth login --web";

function Agent({ name, line, children }: { name: string; line: ReactNode; children?: ReactNode }) {
  return (
    <div className="st-agent">
      <div>
        <b>{name}</b>
        <br />
        <span className="st-muted">{line}</span>
      </div>
      {children}
    </div>
  );
}

const Done = ({ children }: { children: string }) => (
  <span className="st-ok">
    <CheckIcon />
    {children}
  </span>
);

export function AgentsPage({
  api,
  project,
  doneLabel,
  onDone,
}: {
  api: SetupApi;
  /** The project an agent is added to; null: none is open, so there is nothing to add one to. */
  project: string | null;
  doneLabel: string;
  onDone: () => void;
}) {
  const [agents, setAgents] = useState<AgentsSetup | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [adding, setAdding] = useState<OwnAgent | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  const ask = useCallback((work: Promise<AgentsSetup>) => {
    setFailed(null);
    return work.then(setAgents, (e: unknown) => setFailed(e instanceof Error ? e.message : String(e)));
  }, []);
  useEffect(() => {
    heading.current?.focus();
    void ask(api.agents());
    // Signed in or installed in another window: say so when they come back.
    const again = () =>
      void api.agents().then(
        (a) => setAgents((now) => ({ ...a, ...(now?.paste ? { paste: now.paste } : {}) })),
        () => undefined,
      );
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, [api, ask]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onDone();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [onDone]);

  const copy = (text: string) =>
    void navigator.clipboard.writeText(text).then(
      () => setCopied(text),
      () => setFailed("Couldn't copy it. Select the text and copy it yourself."),
    );
  const CopyButton = ({ text, children }: { text: string; children: string }) => (
    <button type="button" className="st-btn" onClick={() => copy(text)}>
      {copied === text ? "Copied" : children}
    </button>
  );

  const chat = agents?.chat;
  return (
    <div className="st-page" role="dialog" aria-label="Your agents" data-testid="agents">
      <main>
        <h1 tabIndex={-1} ref={heading}>
          Two ways to work
        </h1>
        <p className="st-lede">Use the chat in Inspa, or let the coding agent you already have open work on the same canvas.</p>
        {failed ? (
          <p className="st-bad" role="alert">
            {failed}
          </p>
        ) : null}
        <div className="st-two" aria-busy={!agents}>
          <section>
            <h2 className="st-h3">Chat in Inspa</h2>
            <Agent name={chat?.name ?? "Claude Code"} line={chat ? (chat.fix ? `${chat.detail} ${chat.fix}` : chat.detail) : "Checking…"}>
              {chat?.state === "ready" ? <Done>Ready</Done> : null}
              {chat && chat.state !== "ready" ? (
                <button type="button" className="st-btn" onClick={() => void ask(api.agents())}>
                  Check again
                </button>
              ) : null}
            </Agent>
            <Agent
              name="GitHub"
              line={
                agents?.github === "missing" ? "For creating pull requests. It needs GitHub's own tool, gh, from cli.github.com" : "For creating pull requests"
              }
            >
              {agents?.github === "connected" ? <Done>Connected</Done> : null}
              {agents?.github === "sign-in" && !connecting ? (
                <button type="button" className="st-btn" onClick={() => setConnecting(true)}>
                  Connect
                </button>
              ) : null}
              {agents?.github === "missing" || connecting ? (
                <button type="button" className="st-btn" onClick={() => void ask(api.agents())}>
                  Check again
                </button>
              ) : null}
            </Agent>
            {connecting && agents?.github === "sign-in" ? (
              <div className="st-step">
                <p>Run this in a terminal. GitHub opens in your browser to sign you in, then this page says Connected.</p>
                <div className="st-line">
                  <code className="st-code grow">{GITHUB_LOGIN}</code>
                  <CopyButton text={GITHUB_LOGIN}>Copy</CopyButton>
                </div>
              </div>
            ) : null}
            <p className="st-muted st-foot">Without GitHub you can still copy your changes as a patch.</p>
          </section>
          <section>
            <h2 className="st-h3">Your own agent</h2>
            {ORDER.map((id) => {
              const state = agents?.own.find((a) => a.id === id)?.state;
              const line = !state
                ? "Checking…"
                : state === "added"
                  ? "It can see your canvas, selection and comments"
                  : state === "missing"
                    ? "Not found on this computer"
                    : project
                      ? `Found on this computer. Adding it writes its settings into ${project}`
                      : "Found on this computer. Open a project to add it there";
              return (
                <Agent key={id} name={NAMES[id]} line={line}>
                  {state === "added" ? <Done>Added</Done> : null}
                  {state === "found" && project ? (
                    <button
                      type="button"
                      className="st-btn"
                      aria-label={`Add ${NAMES[id]}`}
                      disabled={adding !== null}
                      onClick={() => {
                        setAdding(id);
                        void ask(api.addAgent(id)).finally(() => setAdding(null));
                      }}
                    >
                      {adding === id ? "Adding…" : "Add"}
                    </button>
                  ) : null}
                </Agent>
              );
            })}
            {agents?.paste ? (
              <div className="st-step" role="status">
                <p>
                  One step left for Codex: add this to <span className="st-mono">{agents.paste.file}</span>, then start Codex again.
                </p>
                <pre className="st-code">{agents.paste.text}</pre>
                <CopyButton text={agents.paste.text}>Copy</CopyButton>
              </div>
            ) : null}
            <Agent name="Another agent" line="Copy one command to add it by hand">
              {agents ? <CopyButton text={agents.command}>Copy command</CopyButton> : null}
            </Agent>
          </section>
        </div>
        <div className="st-go">
          <button type="button" className="st-btn st-btn--primary" onClick={onDone}>
            {doneLabel}
          </button>
        </div>
      </main>
    </div>
  );
}
