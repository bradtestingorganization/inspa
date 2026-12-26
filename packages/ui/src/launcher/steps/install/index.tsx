/**
 * The launcher's Install step (#1476): a project whose packages are not installed yet gets them, and the designer
 * reads one line that moves, never a terminal. Server: packages/cli/src/launcher/routes/install.ts.
 *
 * - The step is skipped (never drawn) when the packages are already in place: `needed` asks `install/check`.
 * - While it runs: the current step in plain words ("Getting 412 packages"), a bar when the count is known, and,
 *   when the project's package manager first has to be fetched, a sentence saying what is fetched and where it goes.
 * - **Details** opens the raw output; it is the only place that shows it.
 * - A failure shows the cause and what to do, with **Fix with AI** (the person's AI says how to install instead, and it is
 *   installed that way; not where only the person can help, such as no internet), **Retry** and **Copy details**.
 * - Leaving the step (the shell's Cancel) stops the install and everything it started.
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useLauncher } from "../../context.js";
import { toolchainLine, type ToolchainView } from "../../devserver.js";
import type { LauncherStep, LauncherStepProps } from "../index.js";
import "./install.css";

/** What the install routes answer (routes/install.ts `InstallView`). */
export interface InstallView {
  status: "running" | "done" | "failed" | "cancelled" | "none";
  manager: string | null;
  phase: string | null;
  text: string;
  done?: number;
  total?: number;
  note?: string;
  failure?: { kind: string; what: string; fix: string };
  /** Which Node.js and package manager run the install (#1469). */
  toolchain?: ToolchainView;
  logStart: number;
  logLength: number;
  log: string[];
}

export const POLL_MS = 400;
/** Failures an AI can't do anything about. */
const NOT_FOR_AI = ["launcher", "offline", "disk-full", "cancelled", "needs-person"];
const NO_OUTPUT = "Nothing has been printed yet.";

/** What an engineer needs to see what happened: the cause, then the whole output. */
export function detailsText(path: string, view: Pick<InstallView, "manager" | "failure" | "toolchain">, log: readonly string[]): string {
  const chain = toolchainLine(view.toolchain);
  return [
    `Inspa could not install the packages of ${path}`,
    ...(view.manager ? [`Package manager: ${view.manager}`] : []),
    ...(chain ? [`Ran with: ${chain}`] : []),
    ...(view.toolchain?.note ? [view.toolchain.note] : []),
    ...(view.failure ? [`What happened: ${view.failure.what}`, `Suggested fix: ${view.failure.fix}`, `Kind: ${view.failure.kind}`] : []),
    "",
    "Output:",
    ...(log.length > 0 ? log : [NO_OUTPUT]),
  ].join("\n");
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // No clipboard permission (or a plain-http page): the old way still works from a click.
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.className = "ip-sr-only";
    document.body.append(area);
    area.select();
    try {
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      area.remove();
    }
  }
}

export function InstallProgress({ path, onDone, report, pollMs = POLL_MS }: LauncherStepProps & { pollMs?: number }) {
  const { api, settle } = useLauncher();
  const [view, setView] = useState<InstallView | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [problem, setProblem] = useState<string | null>(null); // the launcher itself did not answer
  const [attempt, setAttempt] = useState({ n: 0, ai: false });
  const [details, setDetails] = useState(false);
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const next = useRef<HTMLButtonElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const done = useRef(onDone);
  done.current = onDone;
  const logId = useId();

  useEffect(() => {
    let live = true;
    let started = false;
    let finished = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lines: string[] = [];
    const take = (next: InstallView) => {
      // The answer carries the lines from `logStart` on; keep what came before.
      lines = [...lines.slice(0, next.logStart), ...next.log];
      setLog(lines);
      setView(next);
      setProblem(null);
      if (next.status === "running") timer = setTimeout(poll, pollMs);
      else {
        finished = true;
        if (next.status === "done") done.current();
      }
    };
    const failed = (e: unknown) => {
      if (!live) return;
      finished = true;
      setProblem(e instanceof Error ? e.message : String(e));
    };
    const poll = () => {
      api.get<InstallView>(`/api/launcher/install/status?path=${encodeURIComponent(path)}&since=${lines.length}`).then((next) => {
        if (!live) return;
        // The launcher was restarted under the page: there is no install any more.
        if (next.status === "none") failed(new Error("The install was interrupted."));
        else take(next);
      }, failed);
    };
    // Started a moment after mounting, so a mount that is undone at once (React's strict mode) starts nothing.
    const kickoff = setTimeout(() => {
      started = true;
      setView(null);
      setLog([]);
      api.post<InstallView>(`/api/launcher/install/${attempt.ai ? "fix" : "start"}`, { path }).then((next) => {
        if (live) take(next);
      }, failed);
    }, 0);
    return () => {
      live = false;
      clearTimeout(kickoff);
      clearTimeout(timer);
      // Cancel in the shell, or the page moving on while it runs: leave no install behind.
      // The shell waits for it (`settle`): the home comes back once the install is gone.
      if (started && !finished) settle(api.post("/api/launcher/install/cancel", { path }));
    };
  }, [api, settle, path, pollMs, attempt]);

  const failure =
    problem !== null
      ? { kind: "launcher", what: problem, fix: "Try again." }
      : view && (view.status === "failed" || view.status === "cancelled")
        ? (view.failure ?? null)
        : null;
  const hasFailed = failure !== null;
  const canAsk = failure !== null && !NOT_FOR_AI.includes(failure.kind);
  // The list of steps above says it too (#1484).
  useEffect(() => report?.(hasFailed ? "failed" : "running"), [hasFailed, report]);
  // The content changes under the reader: put focus on what they can do next.
  useEffect(() => {
    if (hasFailed) next.current?.focus();
  }, [hasFailed]);

  const again = useCallback((ai: boolean) => {
    setProblem(null);
    setCopied(null);
    setView(null);
    setAttempt(({ n }) => ({ n: n + 1, ai }));
  }, []);
  // Retry is gone once it is pressed: focus follows to the line that now says what is happening.
  useEffect(() => {
    if (attempt.n > 0) status.current?.focus();
  }, [attempt]);

  const copy = async () => {
    setCopied(
      (await copyText(detailsText(path, { manager: view?.manager ?? null, failure: failure ?? undefined, toolchain: view?.toolchain }, log))) ? "yes" : "no",
    );
  };

  const counted = !hasFailed && view?.done !== undefined && view.total !== undefined && view.total > 0;
  const share = counted ? Math.min(1, view.done! / view.total!) : 0;

  return (
    <div className="ipl-install" data-testid="install-step" data-status={hasFailed ? "failed" : (view?.status ?? "running")}>
      {hasFailed ? (
        <div className="ipl-install-failure" role="alert" data-testid="install-failure">
          <p className="ipl-install-what">{failure.what}</p>
          <p className="ipl-install-fix">{failure.fix}</p>
        </div>
      ) : (
        <>
          <p className="ipl-install-now" role="status" tabIndex={-1} ref={status} data-testid="install-now">
            <span className="ip-live" data-state="busy" aria-hidden="true" />
            <span>{view?.text || "Getting ready"}</span>
          </p>
          {counted ? (
            <div className="ipl-install-count">
              <div
                className="ipl-install-bar"
                role="progressbar"
                aria-label="Packages"
                aria-valuemin={0}
                aria-valuemax={view.total}
                aria-valuenow={view.done}
                aria-valuetext={`${view.done} of ${view.total} packages`}
              >
                <span style={{ transform: `scaleX(${share})` }} />
              </div>
              <span className="ipl-install-figures" data-testid="install-count">
                {view.done} of {view.total}
              </span>
            </div>
          ) : null}
          {view?.note ? (
            <p className="ipl-install-note" data-testid="install-note">
              {view.note}
            </p>
          ) : null}
          {view?.toolchain ? (
            <p className="ipl-install-note" data-testid="install-toolchain">
              {toolchainLine(view.toolchain)}
              {view.toolchain.note ? `. ${view.toolchain.note}` : ""}
            </p>
          ) : null}
        </>
      )}
      <div className="ipl-install-actions">
        {hasFailed ? (
          <>
            {canAsk ? (
              <button type="button" className="st-btn st-btn--primary" ref={next} onClick={() => again(true)}>
                Fix with AI
              </button>
            ) : null}
            <button type="button" className={canAsk ? "st-btn" : "st-btn st-btn--primary"} ref={canAsk ? undefined : next} onClick={() => again(false)}>
              Retry
            </button>
            <button type="button" className="st-btn" onClick={() => void copy()}>
              Copy details
            </button>
          </>
        ) : null}
        <button type="button" className="st-btn" aria-expanded={details} aria-controls={logId} onClick={() => setDetails((open) => !open)}>
          Details
        </button>
        <span className="ipl-install-copied" role="status">
          {copied === "yes" ? "Copied." : copied === "no" ? "Could not copy. Open Details and select the text." : ""}
        </span>
      </div>
      {/* Mounted only when asked for: the raw output is never on screen otherwise. */}
      {details ? (
        <pre className="ipl-install-log" id={logId} tabIndex={0} role="log" aria-label="Install details" data-testid="install-log">
          {log.length > 0 ? log.join("\n") : NO_OUTPUT}
        </pre>
      ) : null}
    </div>
  );
}

export const step: LauncherStep = {
  id: "install",
  title: "Installing what this project needs",
  order: 10,
  needed: (path, api) => api.post<{ needed: boolean }>("/api/launcher/install/check", { path }).then((r) => r.needed === true),
  Component: InstallProgress,
};
