/** LLM connectors: Inspa's own chat and GitHub on the left, the coding agent the person already uses on the right. */
import "@inspa/kit/sheets.css";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { AccountRows, useAccounts } from "./Accounts.js";
import { CheckIcon, CloseIcon, Dialog } from "./Dialog.js";
import { FigmaRow } from "./Figma.js";
import { GithubRow } from "./Github.js";
import type { AgentsSetup, OwnAgent, SetupApi } from "./setupApi.js";

const NAMES: Record<OwnAgent, string> = { claude: "Claude Code", codex: "Codex", cursor: "Cursor" };
const ORDER: OwnAgent[] = ["claude", "codex", "cursor"];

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

export function AgentsDialog({
  api,
  project,
  onClose,
}: {
  api: SetupApi;
  /** The project an agent is added to; null: none is open, so there is nothing to add one to. */
  project: string | null;
  onClose: () => void;
}) {
  const [agents, setAgents] = useState<AgentsSetup | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [adding, setAdding] = useState<OwnAgent | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const accounts = useAccounts(api);

  const ask = useCallback((work: Promise<AgentsSetup>) => {
    setFailed(null);
    return work.then(setAgents, (e: unknown) => setFailed(e instanceof Error ? e.message : String(e)));
  }, []);
  useEffect(() => {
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

  return (
    <Dialog label="LLM connectors" top={92} width={880} onClose={onClose} testId="agents">
      <div className="st-line">
        <h2 className="grow">LLM connectors</h2>
        <button type="button" className="st-ib" aria-label="Close" title="Close" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>
      <p className="st-muted">Use the chat in Inspa, or let the coding agent you already have open work on the same canvas.</p>
      {failed ? (
        <p className="st-bad" role="alert">
          {failed}
        </p>
      ) : null}
      <div className="st-two" aria-busy={!agents}>
        <section>
          <h3 className="st-h3">Chat in Inspa</h3>
          <AccountRows accounts={accounts} />
          <h3 className="st-h3 st-next">GitHub and Figma</h3>
          <FigmaRow api={api} />
          <GithubRow api={api} />
          <p className="st-muted st-foot">Without GitHub you can still copy your changes as a patch.</p>
        </section>
        <section>
          <h3 className="st-h3">Your own agent</h3>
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
    </Dialog>
  );
}
