/**
 * The launcher's git step (#1473): everything a designer does in a project needs git, so the launcher checks once,
 * before anything else, and says in plain words what is missing and what fixes it.
 * Server: packages/cli/src/launcher/routes/git.ts (the words and the checks are made there, git-preflight.ts).
 *
 * - The step is skipped (never drawn) when git works: `needed` asks `git/check`.
 * - A Mac without Apple's developer tools gets **Install**, which opens Apple's own installer. The step then checks
 *   by itself every few seconds, and at once when the designer says the installer has finished.
 * - No git, or one that is too old: a link to the installer, and **Check again**.
 * - No name and email for commits never brings the step up: a project opens and is edited without them. When the
 *   step is on screen anyway (git was just installed) it offers two fields, saved for this project only, or for
 *   every project on this computer when the designer chooses that button, and **Not now** goes on without them.
 * - Nothing is installed without a press, and nothing here asks for a password.
 */
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useLauncher } from "../context.js";
import type { LauncherStep, LauncherStepProps } from "./index.js";
import "./git.css";

/** What the git routes answer (git-preflight.ts `GitPreflight`). */
export interface GitCheck {
  ok: boolean;
  platform: "mac" | "windows" | "linux";
  git: { state: "ok" | "missing" | "apple-tools" | "too-old" | "broken"; version: string | null; minVersion: string };
  identity: { state: "ok" | "missing" | "skipped"; name: string | null; email: string | null; inRepo: boolean };
  problem: {
    code: string;
    title: string;
    message: string;
    action: { kind: "apple-install"; label: string } | { kind: "link"; label: string; url: string } | { kind: "identity" } | { kind: "recheck" };
    /** False for something the project opens without (a name and email): offered with a way past it. */
    blocking: boolean;
  } | null;
}

export const CHECK = "/api/launcher/git/check";
export const IDENTITY = "/api/launcher/git/identity";
export const APPLE_TOOLS = "/api/launcher/git/apple-tools";
/** How often the step looks for git while Apple's installer runs. */
export const POLL_MS = 3000;

// What `needed` learned, kept for the step it is about to draw: the step starts with the answer, not a spinner.
const seen = new Map<string, GitCheck>();

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function GitStep({ path, onDone, report, pollMs = POLL_MS }: LauncherStepProps & { pollMs?: number }) {
  const { api } = useLauncher();
  const [check, setCheck] = useState<GitCheck | null>(() => seen.get(path) ?? null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(""); // what the last check or press found, read out politely
  const [error, setError] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const title = useRef<HTMLHeadingElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const emailField = useRef<HTMLInputElement>(null);
  const done = useRef(onDone);
  done.current = onDone;
  const live = useRef(true);
  const errorId = useId();

  /** Take an answer: move on when everything is ready, else show what is still wrong. */
  const take = useCallback((next: GitCheck) => {
    if (!live.current) return;
    setCheck(next);
    if (!next.problem) done.current();
  }, []);

  const recheck = useCallback(
    async (quiet = false) => {
      if (!quiet) {
        setBusy(true);
        setError(null);
        setNote("");
      }
      try {
        const next = await api.post<GitCheck>(CHECK, { path });
        if (!live.current) return;
        take(next);
        if (!quiet && next.problem?.blocking)
          setNote(
            next.problem.code === "apple-tools"
              ? "Apple's developer tools aren't there yet. If the installer is still open, let it finish."
              : `Checked again: ${next.problem.title.charAt(0).toLowerCase()}${next.problem.title.slice(1)}.`,
          );
      } catch (e) {
        if (live.current && !quiet) setError(errorText(e));
      } finally {
        if (live.current && !quiet) setBusy(false);
      }
    },
    [api, path, take],
  );

  // Drawn without an answer from `needed` (a test, a reload): ask once.
  useEffect(() => {
    live.current = true;
    seen.delete(path);
    if (!check) void recheck(true);
    return () => {
      live.current = false;
    };
    // Once per mount.
  }, []);

  const code = check?.problem?.code ?? null;
  // Whatever is wrong here is fixed by the person (#1484: the list of steps above says so).
  useEffect(() => {
    if (code) report?.("needs-you");
  }, [code, report]);
  // Fill the fields with what git already has (a name without an email).
  useEffect(() => {
    if (code !== "identity" || !check) return;
    setName((v) => v || (check.identity.name ?? ""));
    setEmail((v) => v || (check.identity.email ?? ""));
    // Only when the problem changes.
  }, [code]);
  // The problem changed under the reader (git is there now, the name is next): put focus on what it is.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) return void (first.current = false);
    if (code) title.current?.focus();
  }, [code]);

  // While Apple's installer runs, look for git every few seconds without touching the screen.
  const waiting = installing && code === "apple-tools";
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void recheck(true), pollMs);
    return () => clearInterval(timer);
  }, [waiting, pollMs, recheck]);

  const install = async () => {
    setBusy(true);
    setError(null);
    setNote("");
    try {
      const r = await api.post<{ started: boolean; message: string }>(APPLE_TOOLS);
      if (!live.current) return;
      setInstalling(true);
      setNote(r.message);
    } catch (e) {
      if (live.current) setError(errorText(e));
    } finally {
      if (live.current) setBusy(false);
    }
  };

  const save = async (scope: "project" | "computer") => {
    if (!name.trim()) return nameField.current?.focus();
    if (!email.trim()) return emailField.current?.focus();
    setBusy(true);
    setError(null);
    setNote("");
    try {
      take(await api.post<GitCheck>(IDENTITY, { path, name: name.trim(), email: email.trim(), scope }));
    } catch (e) {
      if (!live.current) return;
      setError(errorText(e));
      (/email/i.test(errorText(e)) ? emailField : nameField).current?.focus();
    } finally {
      if (live.current) setBusy(false);
    }
  };

  const problem = check?.problem;
  if (!problem) {
    return (
      <div className="ipl-git" data-testid="launcher-git">
        {error ? (
          <>
            <p className="ipl-git-failure" role="alert">
              {error}
            </p>
            <div className="ipl-git-actions">
              <button type="button" className="st-btn st-btn--primary" onClick={() => void recheck()}>
                Check again
              </button>
            </div>
          </>
        ) : (
          <p className="ipl-git-note" role="status">
            <span className="ip-live" data-state="busy" aria-hidden="true" />
            Checking this computer
          </p>
        )}
      </div>
    );
  }

  const { action } = problem;
  const again = (primary: boolean, label = "Check again") => (
    <button type="button" className={primary ? "st-btn st-btn--primary" : "st-btn"} disabled={busy} onClick={() => void recheck()}>
      {label}
    </button>
  );

  return (
    <div className="ipl-git" data-testid="launcher-git" data-problem={problem.code}>
      <h3 className="ipl-git-title" tabIndex={-1} ref={title}>
        {problem.title}
      </h3>
      <p className="ipl-git-text">{problem.message}</p>

      {action.kind === "identity" ? (
        <form
          className="ipl-git-form"
          noValidate
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void save("project");
          }}
        >
          <div className="ipl-git-field">
            <label className="ip-t-label" htmlFor="ipl-git-name">
              Your name
            </label>
            <input
              ref={nameField}
              id="ipl-git-name"
              className="st-in"
              type="text"
              autoComplete="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              aria-invalid={(error !== null && !/email/i.test(error)) || undefined}
              aria-describedby={error ? errorId : undefined}
              autoFocus
            />
          </div>
          <div className="ipl-git-field">
            <label className="ip-t-label" htmlFor="ipl-git-email">
              Your email
            </label>
            <input
              ref={emailField}
              id="ipl-git-email"
              className="st-in"
              type="email"
              autoComplete="email"
              autoCapitalize="off"
              spellCheck={false}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              aria-invalid={(error !== null && /email/i.test(error)) || undefined}
              aria-describedby={error ? errorId : undefined}
            />
          </div>
          <div className="ipl-git-actions">
            <button type="submit" className="st-btn st-btn--primary" disabled={busy}>
              Save for this project
            </button>
            <button type="button" className="st-btn" disabled={busy} onClick={() => void save("computer")}>
              Use for every project on this computer
            </button>
            {problem.blocking ? null : (
              <button type="button" className="st-btn st-btn--ghost" disabled={busy} onClick={() => done.current()}>
                Not now
              </button>
            )}
          </div>
        </form>
      ) : (
        <div className="ipl-git-actions">
          {action.kind === "apple-install" ? (
            installing ? (
              again(true, "I've finished installing")
            ) : (
              <button type="button" className="st-btn st-btn--primary" disabled={busy} onClick={() => void install()}>
                {action.label}
              </button>
            )
          ) : null}
          {action.kind === "link" ? (
            <a className="ip-link-btn" href={action.url} target="_blank" rel="noreferrer">
              {action.label}
            </a>
          ) : null}
          {action.kind === "apple-install" ? (installing ? null : again(false)) : again(true)}
        </div>
      )}

      {error ? (
        <p className="ipl-git-failure" role="alert" id={errorId}>
          {error}
        </p>
      ) : null}
      <p className="ipl-git-note" role="status">
        {note}
      </p>
    </div>
  );
}

export const step: LauncherStep = {
  id: "git",
  title: "One thing to set up first",
  // Before install (10): nothing else in a project works without git.
  order: 5,
  needed: async (path, api) => {
    const check = await api.post<GitCheck>(CHECK, { path });
    // Only what stops a project from opening: a missing name and email does not.
    if (check.ok || !check.problem?.blocking) return false;
    seen.set(path, check);
    return true;
  },
  Component: GitStep,
};
