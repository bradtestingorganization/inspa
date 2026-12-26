/** GitHub in LLM connectors and GitHub: is it connected, and connecting it with a code typed on github.com. No terminal. */
import "@inspa/kit/sheets.css";
import { useCallback, useEffect, useRef, useState } from "react";
import { CheckIcon } from "./Dialog.js";
import type { GithubAccount, SetupApi } from "./setupApi.js";

const POLL_MS = 1000;

export function GithubRow({ api }: { api: Pick<SetupApi, "github" | "onGithub"> }) {
  const [now, setNow] = useState<GithubAccount | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<"Copied" | "Couldn't copy" | null>(null);
  const asked = useRef(0);

  const take = useCallback(async (work: Promise<GithubAccount>) => {
    const id = ++asked.current;
    try {
      const next = await work;
      if (asked.current !== id) return;
      setNow(next);
      setFailed(null);
    } catch (e) {
      if (asked.current === id) setFailed(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => {
    const ask = () => void take(api.github());
    ask();
    // Connected in another window: say so when they come back.
    window.addEventListener("focus", ask);
    return () => {
      asked.current++;
      window.removeEventListener("focus", ask);
    };
  }, [api, take]);
  const waiting = now?.state === "waiting";
  useEffect(() => {
    if (!waiting || busy) return;
    const timer = setInterval(() => void take(api.github()), POLL_MS);
    return () => clearInterval(timer);
  }, [waiting, busy, api, take]);

  const act = async (action: Parameters<SetupApi["onGithub"]>[0]) => {
    setBusy(true);
    setCopied(null);
    await take(api.onGithub(action));
    setBusy(false);
  };
  const copy = (code: string) =>
    void navigator.clipboard.writeText(code).then(
      () => setCopied("Copied"),
      () => setCopied("Couldn't copy"),
    );

  const line =
    now?.state === "missing"
      ? "For creating pull requests. It needs GitHub's own tool, gh, from cli.github.com"
      : now?.state === "connected" && now.login
        ? `Signed in as ${now.login}`
        : "For creating pull requests";
  const problem = failed ?? now?.problem;
  return (
    <div data-testid="github" data-state={now?.state}>
      <div className="st-agent">
        <div>
          <b>GitHub</b>
          <br />
          <span className="st-muted">{line}</span>
          {problem ? (
            <p className="st-bad st-why" role="alert">
              {problem}
            </p>
          ) : null}
        </div>
        {now?.state === "connected" && now.login ? (
          <button type="button" className="st-btn st-btn--ghost" aria-label="Sign out of GitHub" disabled={busy} onClick={() => void act("sign-out")}>
            Sign out
          </button>
        ) : null}
        {now?.state === "connected" ? (
          <span className="st-ok">
            <CheckIcon />
            Connected
          </span>
        ) : null}
        {now?.state === "signed-out" ? (
          <button type="button" className="st-btn" aria-label="Connect GitHub" disabled={busy} onClick={() => void act("connect")}>
            Connect
          </button>
        ) : null}
        {waiting ? (
          <button type="button" className="st-btn" aria-label="Cancel: GitHub" disabled={busy} onClick={() => void act("cancel")}>
            Cancel
          </button>
        ) : null}
        {now?.state === "missing" ? (
          <button type="button" className="st-btn" onClick={() => void take(api.github())}>
            Check again
          </button>
        ) : null}
      </div>
      {waiting ? (
        <div className="st-step" role="status">
          {now.code ? (
            <>
              <p>Open GitHub, sign in there and type this code. This page then says Connected.</p>
              <div className="st-line">
                <code className="st-code grow" data-testid="github-code">
                  <b>{now.code}</b>
                </code>
                <button type="button" className="st-btn" aria-live="polite" onClick={() => copy(now.code!)}>
                  {copied ?? "Copy code"}
                </button>
                <a className="st-btn st-btn--primary" href={now.url ?? "https://github.com/login/device"} target="_blank" rel="noreferrer">
                  Open GitHub
                </a>
              </div>
            </>
          ) : (
            <p>Asking GitHub for a code…</p>
          )}
        </div>
      ) : null}
    </div>
  );
}
