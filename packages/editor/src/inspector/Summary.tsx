/**
 * IN-15 Nothing selected (master doc › E09 Inspector, #146): what the project is and how healthy it is. A Project grid
 * (Framework, Styling, Tokens, Components, Agent: a row whose value isn't known is left out, never guessed) and the
 * Design check card: how many values bypass the tokens, counted by kind, with Review opening the Checks panel; at zero
 * it says so and has no badge. It shows when the inspector is pinned open with nothing selected.
 */
import { useEffect, useState } from "react";
import { panelLink } from "../panels/panelLink.js";
import { useCommands, useSession, useViewApi } from "../stores.js";

const KIND_WORDS: Record<string, [string, string]> = {
  color: ["colour", "colours"],
  spacing: ["spacing value", "spacing values"],
  radius: ["radius", "radii"],
  "font-size": ["font size", "font sizes"],
};

/** "3 colours and 1 spacing value bypass your tokens". */
export function checkSentence(raw: ReadonlyArray<{ kind: string }>): string {
  const n = new Map<string, number>();
  for (const r of raw) n.set(r.kind, (n.get(r.kind) ?? 0) + 1);
  const parts = [...n].map(([k, c]) => `${c} ${(KIND_WORDS[k] ?? [k, k])[c === 1 ? 0 : 1]}`);
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : (parts[0] ?? "");
  return `${list} ${raw.length === 1 ? "bypasses" : "bypass"} your tokens`;
}

export function Summary() {
  const c = useCommands();
  const facts = useSession((s) => s.facts);
  const view = useViewApi();
  const [components, setComponents] = useState<number | null>(null);
  const [raw, setRaw] = useState<ReadonlyArray<{ kind: string }> | null>(null);
  useEffect(() => {
    let live = true;
    c.panels?.loadComponents?.().then(
      (r) => live && setComponents(r.components.length),
      () => undefined,
    );
    c.panels?.loadAudit?.().then(
      (a) => live && setRaw(a.raw),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [c]);
  const rows: Array<[string, string | null]> = [
    ["Framework", facts.framework],
    ["Styling", facts.styling],
    ["Tokens", facts.tokens],
    ["Components", components === null ? null : String(components)],
    ["Agent", facts.agent],
  ];
  const known = rows.filter((r): r is [string, string] => !!r[1]);
  return (
    <div data-testid="editor-inspector-summary">
      <div className="v-sec">
        <span className="v-sh">Nothing selected</span>
        <p className="ed-insp-note">Click anything in your app to see its styles and the tokens behind them. Press F to focus a screen.</p>
      </div>
      {known.length > 0 && (
        <div className="v-sec" data-testid="editor-summary-project">
          <span className="v-sh">Project</span>
          <dl className="ed-insp-grid">
            {known.map(([k, v]) => (
              <div key={k} style={{ display: "contents" }}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      {raw && (
        <div className="v-sec" data-testid="editor-summary-check">
          <span className="v-sh">
            Design check
            {raw.length > 0 && <span className="n">{raw.length}</span>}
          </span>
          <div className="ed-insp-check">
            <p className="ed-insp-note">{raw.length ? checkSentence(raw) : "Every value in your app uses your tokens."}</p>
            {raw.length > 0 && (
              <button
                type="button"
                className="ip-kit-btn ip-kit-btn--sm"
                data-testid="editor-summary-review"
                onClick={() => panelLink(view)?.getState().setOpen("checks")}
              >
                Review
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
