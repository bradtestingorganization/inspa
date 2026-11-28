/**
 * Make token (#409): promote an off-system value to a new design token.
 *
 * Opened from the Inspector's off-system badge. The name is prefilled from the field
 * kind and the value (`--color-ff3366`, `--space-13`), editable, and checked against the
 * project's tokens as you type. **Make token and apply** adds the custom property to the
 * repo's tokens file (next to the tokens of the same kind) and applies the selection's
 * changes with `var(--name)` for this property, as one edit: one History step, one Undo
 * for both files. `GET /api/make-token` says up front which file gets the token, or that
 * the project has no CSS tokens file (then nothing can be written).
 */
import { useEffect, useState } from "react";
import type { Token } from "./tokens.js";

export interface MakeTokenRequest {
  /** The Inspector property (`color`, `padding`, …). */
  prop: string;
  /** The field kind (`color`, `spacing`, …), which picks the name prefix and placement. */
  kind: string;
  name: string;
  value: string;
}

export interface MakeTokenApi {
  /** Dry run: the tokens file the token goes in; rejects with why it can't (e.g. no tokens file). */
  check(q?: Omit<MakeTokenRequest, "prop">): Promise<{ tokensFile: string }>;
  /** Write the token and apply the selection with `var(name)` for `prop` (one step). Resolves false when it didn't run. */
  make(req: MakeTokenRequest): Promise<boolean>;
}

/** The usual name prefix for a field kind (mirrors core's tokens-write.ts). */
const PREFIX: Record<string, string> = {
  color: "--color-",
  spacing: "--space-",
  size: "--size-",
  radius: "--radius-",
  "font-size": "--font-size-",
  "font-weight": "--font-weight-",
  "line-height": "--line-height-",
  "letter-spacing": "--letter-spacing-",
  "font-family": "--font-",
  shadow: "--shadow-",
  opacity: "--opacity-",
  border: "--border-",
};

/** `color` → `--color-`; unknown kinds → `--token-`. */
export function tokenPrefix(kind: string): string {
  return PREFIX[kind] ?? "--token-";
}

/** The part of the name that comes from the value: `#FF3366` → `ff3366`, `13px` → `13`, `1.5` → `1-5`. */
function valueSlug(value: string): string {
  const v = value.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,8})$/.exec(v);
  if (hex) return hex[1]!;
  const num = /^(-?\d*\.?\d+)(px|rem|em|%)?$/.exec(v);
  if (num) return num[1]!.replace(/^-/, "minus-").replace(/^\./, "0.").replace(".", "-");
  return "new";
}

/** A free token name for `value` of `kind`: `--color-ff3366`, or `--color-ff3366-2` when that's taken. */
export function suggestTokenName(kind: string, value: string, tokens: readonly Pick<Token, "name">[]): string {
  const base = `${tokenPrefix(kind)}${valueSlug(value)}`;
  const taken = new Set(tokens.map((t) => t.name));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

/** Why `name` can't be the new token's name, or null. Same rules as the server. */
export function tokenNameError(name: string, tokens: readonly Pick<Token, "name">[]): string | null {
  const n = name.trim();
  if (!n.startsWith("--")) return "A token name starts with -- (e.g. --color-brand-2)";
  if (!/^--[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/.test(n)) return "Use letters, digits, - and _ after the -- (up to 64 characters)";
  if (tokens.some((t) => t.name === n)) return `The design system already has ${n}`;
  return null;
}

export function MakeToken({
  prop,
  kind,
  value,
  tokens,
  api,
  disabled = false,
  onClose,
}: {
  prop: string;
  kind: string;
  value: string;
  tokens: readonly Token[];
  api: MakeTokenApi;
  disabled?: boolean;
  onClose: () => void;
}) {
  const [name, setName] = useState(() => suggestTokenName(kind, value, tokens));
  const [file, setFile] = useState<{ kind: "loading" } | { kind: "ok"; tokensFile: string } | { kind: "error"; message: string }>({ kind: "loading" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    api.check().then(
      (r) => live && setFile({ kind: "ok", tokensFile: r.tokensFile }),
      (e: unknown) => live && setFile({ kind: "error", message: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [api]);

  const problem = tokenNameError(name, tokens);
  const id = `ip-make-token-${prop}`;
  const submit = async () => {
    if (problem || file.kind !== "ok") return;
    setBusy(true);
    setError(null);
    try {
      if (await api.make({ prop, kind, name: name.trim(), value: value.trim() })) onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="ip-insp-maketoken"
      role="group"
      aria-label={`Make token from ${value}`}
      data-testid={`make-token-${prop}`}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <label htmlFor={id} className="ip-tokens-sub">
        New token for <code>{value}</code>
      </label>
      <input
        id={id}
        className="ip-insp-input"
        value={name}
        onChange={(e) => setName(e.target.value)}
        aria-invalid={problem ? true : undefined}
        aria-describedby={`${id}-help`}
        disabled={disabled || busy}
        spellCheck={false}
        autoFocus
      />
      <p id={`${id}-help`} className={`ip-tokens-note${problem || file.kind === "error" ? " ip-tokens-note--error" : ""}`} role="status">
        {file.kind === "error"
          ? file.message
          : problem
            ? problem
            : file.kind === "ok"
              ? `Design-system change: adds ${name.trim()}: ${value.trim()} to ${file.tokensFile} and uses var(${name.trim()}) here, as one step (one Undo reverts both).`
              : "Finding your tokens file…"}
      </p>
      {error && (
        <p className="ip-tokens-note ip-tokens-note--error" role="alert">
          {error}
        </p>
      )}
      <div className="ip-insp-maketoken-actions">
        <button type="submit" className="ip-submit" disabled={disabled || busy || !!problem || file.kind !== "ok"}>
          Make token and apply
        </button>
        <button type="button" className="ip-cancel" onClick={onClose} disabled={busy}>
          Cancel
        </button>
      </div>
    </form>
  );
}
