/**
 * "Enter the address it runs on" (#1423, ON-1): a folder Inspa can't place (no framework it knows, no index.html)
 * opens only on the address its app already runs on, the CLI's `--url`. The launcher server refuses it with the
 * CLI's what/why/fix and `askUrl` (#1388); the shell shows that sentence and, under it, this field. Sending it
 * opens the same folder again with `url`, which lands on the canvas. An address that does not open comes back
 * here with the server's reason, and what was typed is kept.
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { FAILURE_ID, type LauncherFailure } from "./context.js";
import "./ask-url.css";

const HINT_ID = "ipl-ask-url-hint";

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

export interface AskUrlProps {
  failure: LauncherFailure;
  /** Open `failure.path` again on `url`. */
  onOpen(url: string): void;
}

export function AskUrl({ failure, onOpen }: AskUrlProps) {
  const [text, setText] = useState(failure.url ?? "");
  const [invalid, setInvalid] = useState(false);
  const field = useRef<HTMLInputElement>(null);

  // The refusal is read out (the alert above); the place to answer it is this field.
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const url = addressOf(text);
    if (!url) {
      setInvalid(true);
      field.current?.focus();
      return;
    }
    onOpen(url);
  };

  return (
    <form className="ipl-ask-url" onSubmit={submit} noValidate data-testid="launcher-ask-url">
      <label className="ip-t-label" htmlFor="ipl-ask-url">
        Enter the address it runs on
      </label>
      <div className="ipl-ask-url-row">
        <input
          ref={field}
          id="ipl-ask-url"
          className="ip-input ipl-ask-url-field"
          type="text"
          inputMode="url"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setInvalid(false);
          }}
          placeholder="http://localhost:3000"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? `${HINT_ID} ${FAILURE_ID}` : FAILURE_ID}
        />
        <button type="submit" className="ip-submit">
          Open
        </button>
      </div>
      {invalid ? (
        <p className="ipl-ask-url-hint" id={HINT_ID} role="alert">
          Enter the full address, like http://localhost:3000.
        </p>
      ) : (
        <p className="ipl-ask-url-hint" id={HINT_ID}>
          Start the app the way you usually do, then copy the address it prints.
        </p>
      )}
    </form>
  );
}
