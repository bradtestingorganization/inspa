/**
 * The launcher's env step (#1478): a project whose example file names keys that no env file sets, and whose app would
 * not start without them. Most apps run without all of theirs, so the app is tried first and this runs only when
 * asked for (`open(path, { settings: true })`).
 * The person pastes the values, imports the file an engineer sent, or asks an engineer for them.
 * Server: packages/cli/src/launcher/routes/env.ts.
 *
 * Secrets: a value lives in this component's state and in the body of the request that saves it. The
 * server never sends one back, so nothing here can show a value the person did not type in this visit.
 * Fields are password fields with a Show toggle. Nothing is put in a URL, in storage or in the console.
 */
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type DragEvent, type FormEvent } from "react";
import type { LauncherApi } from "../../api.js";
import { useLauncher } from "../../context.js";
import type { LauncherStep, LauncherStepProps } from "../index.js";
import "./env.css";

interface EnvKey {
  key: string;
  comment: string | null;
  hasDefault: boolean;
  set: boolean;
}
interface EnvStatusReply {
  status: "unknown" | "missing" | "ready";
  file: string;
  exampleFiles: string[];
  keys: EnvKey[];
  missing: string[];
}
interface Refusal {
  ok: false;
  message: string;
  ignoreLine?: string;
  missing: string[];
}
type SaveReply = { ok: true; file: string; written: string[]; skipped: string[]; rejected: string[]; missing: string[] } | Refusal;
type ImportReply =
  | { ok: true; file: string; set: string[]; skipped: string[]; unknown: string[]; empty: string[]; rejected: string[]; missing: string[] }
  | Refusal;

const STATUS = "/api/launcher/env/status";
const SAVE = "/api/launcher/env/save";
const IMPORT = "/api/launcher/env/import";
/** The server takes at most this much text for one env file. */
const MAX_FILE_BYTES = 1024 * 1024;

const status = (path: string, api: LauncherApi) => api.post<EnvStatusReply>(STATUS, { path });
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What "Ask an engineer" copies: the key names and where they come from. Never a value. */
export function askMessage(project: string, missing: readonly string[], exampleFiles: readonly string[], file: string): string {
  const from = exampleFiles.length ? ` (named in ${exampleFiles.join(", ")})` : "";
  return [
    `I'm opening ${project} and it needs values for these settings${from}:`,
    "",
    ...missing.map((key) => `- ${key}`),
    "",
    `Could you send me a ${file} file with them? Please send it privately, not in a shared channel.`,
  ].join("\n");
}

function EnvStep({ path, onDone, report }: LauncherStepProps) {
  const { api } = useLauncher();
  const [info, setInfo] = useState<EnvStatusReply | null>(null);
  const [missing, setMissing] = useState<string[]>([]);
  const [values, setValues] = useState<Record<string, string>>({});
  const [shown, setShown] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [unknown, setUnknown] = useState<string[]>([]);
  const [askText, setAskText] = useState<string | null>(null);
  // The text of the imported file, kept only while the person decides about keys the example does not name.
  const pendingText = useRef<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);

  useEffect(() => {
    let live = true;
    status(path, api).then(
      (reply) => {
        if (!live) return;
        if (reply.missing.length === 0) return onDone();
        setInfo(reply);
        setMissing(reply.missing);
      },
      (e: unknown) => live && setProblem(errorText(e)),
    );
    return () => {
      live = false;
    };
    // The shell mounts the step once per project: asked once, however often the shell renders.
  }, [path, api]);

  const file = info?.file ?? ".env.local";
  // Once the keys are on screen the step waits for the person (#1484: the list of steps above says so).
  const waiting = info !== null;
  useEffect(() => {
    if (waiting) report?.("needs-you");
  }, [waiting, report]);

  /** Take the server's answer to a write: a refusal is shown, and the step ends when nothing is missing or pending. */
  const settle = useCallback(
    (reply: SaveReply | ImportReply, pending: number, said: string) => {
      setMissing(reply.missing);
      setValues((old) => Object.fromEntries(Object.entries(old).filter(([key]) => reply.missing.includes(key))));
      if (!reply.ok) {
        setRefusal(reply);
        setNote(null);
        return;
      }
      setRefusal(null);
      if (reply.missing.length === 0 && pending === 0) return onDone();
      const left = reply.missing.length ? ` ${count(reply.missing.length, "value is", "values are")} still missing.` : "";
      setNote(said + left);
    },
    [onDone],
  );

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const filled = Object.fromEntries(missing.filter((key) => (values[key] ?? "") !== "").map((key) => [key, values[key]!]));
    // A key the example file gives a value can be left empty: the server writes the example's value for it.
    const hasDefault = new Set(info?.keys.filter((k) => k.hasDefault).map((k) => k.key));
    if (Object.keys(filled).length === 0 && !missing.some((key) => hasDefault.has(key))) {
      setNote("Paste at least one value, import a file, or skip for now.");
      form.current?.querySelector<HTMLInputElement>("input.ipl-env-value")?.focus();
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const reply = await api.post<SaveReply>(SAVE, { path, values: filled, defaults: true });
      const rejected = reply.ok && reply.rejected.length ? ` ${reply.rejected.join(", ")} could not be written.` : "";
      settle(reply, unknown.length, reply.ok ? `Saved ${count(reply.written.length, "value", "values")} to ${reply.file}.${rejected}` : "");
    } catch (err) {
      setProblem(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const importText = async (text: string, include?: string[]) => {
    setBusy(true);
    setProblem(null);
    try {
      const reply = await api.post<ImportReply>(IMPORT, include ? { path, text, include } : { path, text });
      const extra = reply.ok && !include ? reply.unknown : [];
      pendingText.current = extra.length ? text : null;
      setUnknown(extra);
      if (!reply.ok) return settle(reply, 0, "");
      const said = reply.set.length
        ? `Filled ${count(reply.set.length, "value", "values")} from the file.`
        : "That file has no values this project is missing.";
      settle(reply, extra.length, said);
    } catch (err) {
      setProblem(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const importFile = async (picked: File | null | undefined) => {
    if (!picked) return;
    if (picked.size > MAX_FILE_BYTES) return setProblem(`${picked.name} is too large to be an env file.`);
    let text: string;
    try {
      text = await picked.text();
    } catch {
      return setProblem(`${picked.name} could not be read.`);
    }
    await importText(text);
  };

  const onPick = (e: ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0];
    e.target.value = ""; // the same file can be picked again
    void importFile(picked);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    void importFile(e.dataTransfer.files[0]);
  };
  const onDragOver = (e: DragEvent) => {
    e.preventDefault();
    setDragging(true);
  };

  const includeUnknown = () => {
    const text = pendingText.current;
    if (text !== null) void importText(text, unknown);
  };
  const dropUnknown = () => {
    pendingText.current = null;
    setUnknown([]);
    if (missing.length === 0) onDone();
  };

  const copy = async (text: string, said: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setNote(said);
      return true;
    } catch {
      return false;
    }
  };
  const ask = async () => {
    const text = askMessage(
      path
        .split(/[\\/]+/)
        .filter(Boolean)
        .pop() ?? path,
      missing,
      info?.exampleFiles ?? [],
      file,
    );
    // No clipboard (an insecure page, a refused permission): show the message so it can be copied by hand.
    setAskText((await copy(text, "Copied a message with the names of the missing settings. Paste it to an engineer.")) ? null : text);
  };

  if (!info) {
    return (
      <>
        {problem ? (
          <p className="ipl-env-refusal" role="alert">
            {problem}
          </p>
        ) : (
          <p className="ipl-env-lead" role="status">
            Checking which settings this project needs.
          </p>
        )}
        {problem ? (
          <div className="ipl-env-actions">
            <button type="button" className="st-btn" onClick={onDone}>
              Skip for now
            </button>
          </div>
        ) : null}
      </>
    );
  }

  const named = new Map(info.keys.map((k) => [k.key, k]));
  return (
    <div
      className="ipl-env"
      data-testid="launcher-env"
      data-dragging={dragging || undefined}
      onDragOver={onDragOver}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      <p className="ipl-env-lead">
        {missing.length
          ? `This project reads ${count(missing.length, "setting", "settings")} from a private file that is not shared with the code. Paste each value, or import the file an engineer sent you. They are saved to ${file} in the project folder, on this computer only.`
          : "Every setting this project needs has a value."}
      </p>

      {refusal ? (
        <div className="ipl-env-refusal" role="alert" data-testid="launcher-env-refusal">
          <p>{refusal.message}</p>
          {refusal.ignoreLine ? (
            <p className="ipl-env-ignore">
              <code className="ipl-env-code">{refusal.ignoreLine}</code>
              <button
                type="button"
                className="ip-link-btn"
                onClick={() => void copy(refusal.ignoreLine!, "Copied the line. Add it to .gitignore, then save again.")}
              >
                Copy the line
              </button>
            </p>
          ) : null}
        </div>
      ) : null}
      {problem ? (
        <p className="ipl-env-refusal" role="alert">
          {problem}
        </p>
      ) : null}

      <form ref={form} className="ipl-env-form" onSubmit={(e) => void save(e)} noValidate autoComplete="off">
        {missing.map((key) => {
          const id = `ipl-env-${key}`;
          const fromExample = named.get(key)?.hasDefault ? `Leave this empty to use the value in ${info.exampleFiles[0] ?? "the example file"}.` : null;
          const comment = [named.get(key)?.comment, fromExample].filter(Boolean).join("\n") || null;
          return (
            <div key={key} className="ipl-env-field" data-key={key}>
              <label className="ipl-env-key" htmlFor={id}>
                {key}
              </label>
              {comment ? (
                <p className="ipl-env-comment" id={`${id}-about`}>
                  {comment}
                </p>
              ) : null}
              <div className="ipl-env-row">
                <input
                  id={id}
                  className="st-in ipl-env-value"
                  type={shown[key] ? "text" : "password"}
                  value={values[key] ?? ""}
                  onChange={(e) => setValues((old) => ({ ...old, [key]: e.target.value }))}
                  autoComplete="off"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  data-1p-ignore
                  data-lpignore="true"
                  aria-describedby={comment ? `${id}-about` : undefined}
                />
                <button
                  type="button"
                  className="st-btn"
                  aria-pressed={Boolean(shown[key])}
                  aria-label={`Show ${key}`}
                  onClick={() => setShown((old) => ({ ...old, [key]: !old[key] }))}
                >
                  {shown[key] ? "Hide" : "Show"}
                </button>
              </div>
            </div>
          );
        })}

        {unknown.length ? (
          <div className="ipl-env-unknown" data-testid="launcher-env-unknown">
            <p>
              The file also has {count(unknown.length, "setting", "settings")} this project's example does not name:{" "}
              <span className="ipl-env-names">{unknown.join(", ")}</span>. They were not saved.
            </p>
            <div className="ipl-env-actions">
              <button type="button" className="st-btn" disabled={busy} onClick={includeUnknown}>
                Save them too
              </button>
              <button type="button" className="st-btn st-btn--ghost" disabled={busy} onClick={dropUnknown}>
                Leave them out
              </button>
            </div>
          </div>
        ) : null}

        <p className="ipl-env-note" role="status" data-testid="launcher-env-note">
          {note}
        </p>

        <div className="ipl-env-actions ipl-env-foot">
          {missing.length ? (
            <button type="submit" className="st-btn st-btn--primary" disabled={busy}>
              Save
            </button>
          ) : null}
          <button type="button" className="st-btn" disabled={busy} onClick={() => picker.current?.click()}>
            Import a file
          </button>
          {missing.length ? (
            <button type="button" className="st-btn" onClick={() => void ask()}>
              Ask an engineer
            </button>
          ) : null}
          <button type="button" className="st-btn" onClick={onDone}>
            {missing.length ? "Skip for now" : "Continue"}
          </button>
        </div>
        <input
          ref={picker}
          className="ipl-env-picker"
          type="file"
          tabIndex={-1}
          aria-label="Env file to import"
          onChange={onPick}
          data-testid="launcher-env-file"
        />
        <p className="ipl-env-drop">You can also drop the file anywhere on this form.</p>
      </form>

      {askText !== null ? (
        <label className="ipl-env-ask">
          <span className="ip-t-label">Copy this message and send it to an engineer</span>
          <textarea
            className="st-in ipl-env-ask-text"
            readOnly
            rows={Math.min(12, askText.split("\n").length)}
            value={askText}
            onFocus={(e) => e.target.select()}
          />
        </label>
      ) : null}
    </div>
  );
}

export const step: LauncherStep = {
  id: "env",
  title: "This project needs a few settings",
  order: 20,
  needed: (path, api) => status(path, api).then((reply) => reply.status === "missing"),
  Component: EnvStep,
};
