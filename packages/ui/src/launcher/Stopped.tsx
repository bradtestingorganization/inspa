/** Why a project did not open, and the ways forward: try again, ask an agent, fill in what is missing, or use an app that already runs. */
import { createSetupApi, HelpDialog } from "@inspa/editor/settings";
import { useMemo, useState, type FormEvent } from "react";

/**
 * The address as the server takes it (`http(s)://host[:port]/...`), or null when it is not one.
 * `localhost:3000` and `127.0.0.1:5173/app` are read as http, the way a browser's address bar reads them. Without a
 * scheme, a lone word ("nope") is not taken for a host: an address names localhost, a port or a dotted host.
 */
export function addressOf(text: string): string | null {
  const typed = text.trim();
  if (!typed || /\s/.test(typed)) return null;
  const schemed = /^[a-z][a-z0-9+.-]*:\/\//i.test(typed);
  try {
    const url = new URL(schemed ? typed : `http://${typed}`);
    if (!/^https?:$/.test(url.protocol) || !url.hostname) return null;
    if (!schemed && !url.port && url.hostname !== "localhost" && !/[.:]/.test(url.hostname)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** Colour what reads as the failure, so the line to look at is found at once. */
const isError = (line: string) => /\b(error|err!|exception|cannot find|failed)\b/i.test(line);

/** The lines that say what went wrong: from just before the first error on, without npm's own report of it when the app gave one. */
export function failureLines(all: readonly string[], count: number): readonly string[] {
  const own = all.filter((line) => !/^npm (error|ERR!)/i.test(line));
  const lines = own.some(isError) ? own : all;
  const first = lines.findIndex(isError);
  return first < 0 ? lines.slice(-count) : lines.slice(Math.max(0, first - 1), first - 1 + count);
}

/** What the app printed. */
export function AppLog({ lines }: { lines: readonly string[] }) {
  if (!lines.length) return null;
  return (
    <pre className="hm-log" tabIndex={0} aria-label="What your app printed" data-testid="devserver-log">
      {lines.map((line, i) => (
        <span key={i} className={isError(line) ? "st-bad" : undefined}>
          {`${line}\n`}
        </span>
      ))}
    </pre>
  );
}

export function Stopped({
  project,
  reason,
  fix,
  lines = [],
  url,
  busy,
  onRetry,
  onUrl,
  onSettings,
  envFile,
  onOpenEnv,
}: {
  project: string;
  reason: string;
  fix?: string | null;
  lines?: readonly string[];
  /** The address that was tried. */
  url?: string;
  busy?: boolean;
  onRetry: () => void;
  onUrl: (url: string) => void;
  /** There are settings without a value: ask for them. */
  onSettings?: () => void;
  /** The file its settings are in, and opening it in a text editor. */
  envFile?: string;
  onOpenEnv?: () => Promise<boolean>;
}) {
  const [text, setText] = useState(url ?? "");
  const [invalid, setInvalid] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [reporting, setReporting] = useState(false);
  const setup = useMemo(() => createSetupApi(), []);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const address = addressOf(text);
    if (address) onUrl(address);
    else setInvalid(true);
  };
  // No chat runs without a canvas, so the question goes with the person to their own agent.
  const ask = async () => {
    const question = [
      `My project "${project}" does not start. ${reason}${fix ? ` ${fix}` : ""}`,
      lines.length ? `It printed:\n\n${lines.slice(-40).join("\n")}` : "",
      "Find out why and fix it.",
    ];
    try {
      await navigator.clipboard.writeText(question.filter(Boolean).join("\n\n"));
      setSaid("Copied. Paste it to your coding agent in this project. Check it for passwords first.");
    } catch {
      setSaid("It couldn't be copied. Select the text above instead.");
    }
  };
  const openEnv = async () => {
    const opened = await onOpenEnv!().catch(() => false);
    setSaid(opened ? `Opened ${envFile}. Save it, then try again.` : `${envFile} couldn't be opened. It is in the project's folder.`);
  };

  return (
    <div className="hm-stopped" data-testid="launcher-stopped">
      <AppLog lines={failureLines(lines, 8)} />
      <p role="alert" data-testid="launcher-error">
        {reason}
        {fix ? ` ${fix}` : ""}
      </p>
      <div className="st-line hm-ways">
        {onSettings ? (
          <button type="button" className="st-btn st-btn--primary" data-testid="devserver-settings" onClick={onSettings}>
            Add the missing settings
          </button>
        ) : null}
        <button type="button" className={onSettings ? "st-btn" : "st-btn st-btn--primary"} disabled={busy} onClick={onRetry}>
          Try again
        </button>
        <button type="button" className="st-btn" onClick={() => void ask()}>
          Copy for your agent
        </button>
        {envFile && onOpenEnv ? (
          <button type="button" className="st-btn" data-testid="devserver-open-env" onClick={() => void openEnv()}>
            Open {envFile}
          </button>
        ) : null}
        <button type="button" className="st-btn st-btn--ghost" data-testid="stopped-report" onClick={() => setReporting(true)}>
          Report a problem
        </button>
      </div>
      <p className="st-muted st-small" role="status">
        {said}
      </p>
      {reporting ? <HelpDialog api={setup} report printed={[reason, ...failureLines(lines, 20)].join("\n")} onClose={() => setReporting(false)} /> : null}
      <form className="hm-running" onSubmit={submit} noValidate data-testid="launcher-ask-url">
        <label className="st-lab">
          Or use an app that is already running
          <input
            className="st-in"
            type="text"
            inputMode="url"
            value={text}
            placeholder="http://localhost:3000"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? "hm-url-bad" : undefined}
            onChange={(e) => {
              setText(e.target.value);
              setInvalid(false);
            }}
          />
        </label>
        <button type="submit" className="st-btn">
          Use it
        </button>
        {invalid ? (
          <p className="st-bad st-small" id="hm-url-bad" role="alert">
            Enter the full address, like http://localhost:3000.
          </p>
        ) : null}
      </form>
    </div>
  );
}
