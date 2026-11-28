import { useEffect, useState } from "react";
import { FIELDS, matchToken, tokenChange, tokenOf } from "./inspectorModel.js";
import type { ForcedState, StyleChange } from "./protocol.js";
import { loadRecent, RECENT_EVENT, recentChips, type RecentToken } from "./recentTokensModel.js";
import type { Token } from "./tokens.js";

export interface RecentTokensProps {
  /** The session the list belongs to (null: no session API, one local list). */
  sessionId: string | null;
  tokens: readonly Token[];
  computed: Record<string, string> | null;
  /** The selection's pending changes, to tell which tokens it already uses. */
  changes: readonly StyleChange[];
  state?: ForcedState | null;
  disabled?: boolean;
  /** Set the pending change for one property: the same call the token picker makes. */
  onSet: (prop: string, change: StyleChange | null) => void;
}

/**
 * The Inspector's **Recent** row (#392): up to 8 tokens applied in this session,
 * most recent first. A chip sets its token on the property it was last applied to,
 * as a pending change like picking it in the field; **Apply styles** commits it.
 */
export function RecentTokens({ sessionId, tokens, computed, changes, state = null, disabled = false, onSet }: RecentTokensProps) {
  const [list, setList] = useState<RecentToken[]>(() => loadRecent(sessionId));
  useEffect(() => {
    setList(loadRecent(sessionId));
    const reload = () => setList(loadRecent(sessionId));
    window.addEventListener(RECENT_EVENT, reload);
    window.addEventListener("storage", reload);
    return () => {
      window.removeEventListener(RECENT_EVENT, reload);
      window.removeEventListener("storage", reload);
    };
  }, [sessionId]);
  if (!list.length) return null;

  const fontSize = computed?.["font-size"];
  const current = (prop: string): string | undefined => {
    const c = changes.find((x) => x.prop === prop && (x.state ?? null) === state);
    if (c) return c.token ?? tokenOf(c.value);
    const field = FIELDS.find((f) => f.prop === prop);
    const v = computed?.[prop];
    return field && v ? matchToken(field.kind, v, tokens, fontSize ? { fontSize } : {})?.name : undefined;
  };
  const chips = recentChips(list, { tokens, isFlex: /flex/.test(computed?.display ?? ""), current });

  return (
    <div className="ip-insp-states ip-insp-recent" role="group" aria-label="Recent tokens" data-testid="recent-tokens">
      <span className="ip-insp-label">Recent</span>
      {chips.map((c) => {
        const name = c.token.replace(/^--/, "");
        return (
          <button
            key={c.token}
            type="button"
            className="ip-insp-state ip-insp-recent-chip"
            data-token={c.token}
            aria-label={`${c.label} ${c.token}`}
            title={c.disabled ?? `Set ${c.label.toLowerCase()} to ${c.token}${c.value ? ` (${c.value})` : ""}`}
            disabled={disabled || !!c.disabled}
            onClick={() => onSet(c.prop, tokenChange(c.prop, c.token))}
          >
            {c.color ? (
              <span className="ip-insp-recent-swatch" aria-hidden="true" style={{ background: c.value }} />
            ) : (
              c.value && <span className="ip-insp-recent-value">{c.value}</span>
            )}{" "}
            {name}
          </button>
        );
      })}
    </div>
  );
}
