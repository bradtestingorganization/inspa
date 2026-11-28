import { type KeyboardEvent, useEffect, useState } from "react";
import type { TokenRenamePlan } from "./api.js";
import type { Token } from "./tokens.js";

/** Same rule as a new token's name (core `tokenNameProblem`). */
export function renameNameProblem(name: string): string | null {
  if (!name.startsWith("--")) return "A token name starts with -- (e.g. --color-brand-2)";
  if (!/^--[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/.test(name)) return "Use letters, digits, - and _ after the -- (up to 64 characters)";
  return null;
}

type Preview = { kind: "idle" } | { kind: "loading" } | { kind: "ok"; plan: TokenRenamePlan } | { kind: "error"; message: string };

/**
 * Rename a token across the repo (#454): type a new name, see every file and line that will
 * change (the server's dry run), then **Rename** writes them all as one *Design system* step.
 */
export function TokenRename({
  token,
  plan,
  onRename,
  onDone,
}: {
  token: Token;
  plan: (from: string, to: string) => Promise<TokenRenamePlan>;
  onRename: (from: string, to: string) => Promise<void>;
  onDone: (renamed: boolean) => void;
}) {
  const [name, setName] = useState(token.name);
  const [preview, setPreview] = useState<Preview>({ kind: "idle" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const to = name.trim();
  const problem = to === token.name ? null : renameNameProblem(to);

  // The dry run, debounced as you type.
  useEffect(() => {
    if (to === token.name || problem) {
      setPreview({ kind: "idle" });
      return;
    }
    let live = true;
    setPreview({ kind: "loading" });
    const t = setTimeout(() => {
      plan(token.name, to).then(
        (p) => live && setPreview({ kind: "ok", plan: p }),
        (e: unknown) => live && setPreview({ kind: "error", message: e instanceof Error ? e.message : String(e) }),
      );
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [to, problem, token.name, plan]);

  const ready = preview.kind === "ok" && !preview.plan.truncated && preview.plan.to === to && !saving;
  const rename = () => {
    if (!ready) return;
    setSaving(true);
    setError(null);
    onRename(token.name, to).then(
      () => onDone(true),
      (e: unknown) => {
        setSaving(false);
        setError(e instanceof Error ? e.message : String(e));
      },
    );
  };
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      rename();
    } else if (e.key === "Escape") {
      e.preventDefault();
      onDone(false);
    }
  };

  return (
    <div className="ip-token-edit" role="group" aria-label={`Rename ${token.name}`} data-testid="token-rename" onKeyDown={keys}>
      <div className="ip-token-edit-fields">
        <input
          type="text"
          className="ip-input"
          aria-label={`New name for ${token.name}`}
          spellCheck={false}
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      {to === token.name && <p className="ip-tokens-note">Type a new name. Every file that uses {token.name} changes with it (one Undo).</p>}
      {problem && (
        <p className="ip-tokens-note ip-tokens-note--error" role="alert">
          {problem}
        </p>
      )}
      {preview.kind === "loading" && <p className="ip-tokens-note">Finding every reference…</p>}
      {preview.kind === "error" && (
        <p className="ip-tokens-note ip-tokens-note--error" role="alert">
          {preview.message}
        </p>
      )}
      {preview.kind === "ok" && (
        <div className="ip-token-usage-files" data-testid="token-rename-preview">
          <h4 role="status">
            {preview.plan.truncated
              ? `More than ${preview.plan.changes.length} lines use ${token.name}, so Inspa won't rename it partly. Ask your agent to rename it.`
              : `${preview.plan.changes.length} ${preview.plan.changes.length === 1 ? "line" : "lines"} in ${preview.plan.files.length} ${preview.plan.files.length === 1 ? "file" : "files"} will change`}
          </h4>
          <ul>
            {preview.plan.changes.map((c) => (
              <li key={`${c.file}:${c.line}`} className="ip-token-ref" data-testid="token-rename-change" title={`${c.before}\n→ ${c.after}`}>
                <span className="ip-token-ref-loc">
                  {c.file}:{c.line}
                </span>
                <span className="ip-token-ref-text">{c.after}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {error && (
        <p className="ip-tokens-note ip-tokens-note--error" role="alert">
          Couldn't rename it: {error}
        </p>
      )}
      <div className="ip-token-edit-actions">
        <button type="button" className="ip-submit" disabled={!ready} onClick={rename}>
          {saving ? "Renaming…" : "Rename"}
        </button>
        <button type="button" className="ip-cancel" disabled={saving} onClick={() => onDone(false)}>
          Cancel
        </button>
      </div>
    </div>
  );
}
