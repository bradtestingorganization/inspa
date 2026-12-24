/** An added MCP server: signing in to it, what it can do, and how much of that the chat may use. */
import { useEffect, useState } from "react";
import { CloseIcon, Dialog, Segments } from "../settings/Dialog.js";
import type { ExtrasApi, McpServer, ServerAction } from "./extrasApi.js";
import "./extras.css";

const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function ServerDetail({ api, server, onServer }: { api: ExtrasApi; server: McpServer; onServer: (s: McpServer) => void }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const waiting = server.state === "sign-in" && !!server.url;
  // They sign in in the browser: look here for when it is done.
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      api.servers().then(
        (all) => {
          const now = all.find((s) => s.id === server.id);
          if (now && (now.state !== "sign-in" || now.url !== server.url)) onServer(now);
        },
        () => undefined,
      );
    }, 1500);
    return () => clearInterval(timer);
  }, [api, server.id, server.url, waiting, onServer]);
  const ask = (action: ServerAction) => {
    setBusy(true);
    setFailed(null);
    api
      .onServer(server.id, action)
      .then(onServer, (e: unknown) => setFailed(said(e)))
      .finally(() => setBusy(false));
  };
  const reading = server.tools.filter((t) => t.reads).length;
  return (
    <div className="ed-x-server" aria-busy={busy}>
      {server.state === "sign-in" && (
        <div className="ed-x-line">
          <span>{waiting ? `Sign in to ${server.name} in your browser, then come back here.` : `You're not signed in to ${server.name}.`}</span>
          {waiting ? (
            <a className="st-btn st-btn--primary" href={server.url} target="_blank" rel="noreferrer" data-testid="server-sign-in">
              Sign in
            </a>
          ) : (
            <button type="button" className="st-btn" disabled={busy} onClick={() => ask("sign-in")}>
              Sign in
            </button>
          )}
        </div>
      )}
      {server.state === "problem" && (
        <div className="ed-x-line">
          <span role="alert">{server.problem}</span>
          <button type="button" className="st-btn" disabled={busy} onClick={() => ask("check")}>
            {busy ? "Trying…" : "Try again"}
          </button>
        </div>
      )}
      {failed && (
        <p className="st-bad" role="alert">
          {failed}
        </p>
      )}
      {!!server.tools.length && (
        <>
          <h4>What the chat may do with it</h4>
          <Segments
            label="What the chat may do with it"
            value={server.may}
            choices={[
              { id: "read", label: "Only read" },
              { id: "all", label: "Everything it can" },
            ]}
            onChange={(may) => may !== server.may && !busy && ask({ may })}
          />
          <p className="st-muted">
            {server.may === "all"
              ? "It can also change and delete things there, without asking you first."
              : reading
                ? "Only the tools that say they change nothing."
                : "None of its tools say that they change nothing, so the chat can't use it yet. Choose Everything it can if you trust it."}
          </p>
          <h4>
            {server.tools.length} {server.tools.length === 1 ? "tool" : "tools"}
          </h4>
          <ul className="ed-x-tools" tabIndex={0} aria-label="Tools">
            {server.tools.map((t) => (
              <li key={t.name} data-off={(server.may === "read" && !t.reads) || undefined}>
                <b>{t.name.replace(/[_-]+/g, " ")}</b>
                {t.about && <span>{t.about}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

export function ServerDialog({
  api,
  server,
  onServer,
  onClose,
  onRemoved,
}: {
  api: ExtrasApi;
  server: McpServer;
  onServer: (s: McpServer) => void;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <Dialog label={server.name} top={92} width={560} onClose={onClose} testId="server-dialog">
      <div className="st-line">
        <h2 className="grow">{server.name}</h2>
        <button type="button" className="st-ib" aria-label="Close" title="Close" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>
      <p className="st-muted">
        {server.program ? "Runs on your computer: " : "At "}
        <span className="st-mono">{server.runs}</span>
      </p>
      <ServerDetail api={api} server={server} onServer={onServer} />
      {failed && (
        <p className="st-bad" role="alert">
          {failed}
        </p>
      )}
      <div className="st-line">
        <span className="grow" />
        <button
          type="button"
          className="st-btn st-btn--ghost st-bad"
          onClick={() => api.removeServer(server.id).then(onRemoved, (e: unknown) => setFailed(said(e)))}
        >
          Remove
        </button>
        <button type="button" className="st-btn st-btn--primary" onClick={onClose}>
          Done
        </button>
      </div>
    </Dialog>
  );
}
