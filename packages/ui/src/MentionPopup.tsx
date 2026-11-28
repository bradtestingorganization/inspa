/**
 * Prompt @ mentions (#424): the popup under the prompt input listing matching tokens
 * (with a colour swatch or their value) and Library components (with their file).
 * The input keeps focus; it drives the active row with ↑/↓, Enter/Tab picks, Esc closes.
 */
import type { MentionItem } from "./mentions.js";

export const MENTION_LIST_ID = "ip-mention-list";
export const mentionOptionId = (i: number) => `ip-mention-${i}`;

export function MentionPopup(props: {
  items: MentionItem[];
  active: number;
  /** Still loading tokens or components (shows a hint instead of "No matches"). */
  loading?: boolean;
  onPick: (item: MentionItem) => void;
  onHover: (i: number) => void;
}) {
  const { items, active, loading, onPick, onHover } = props;
  return (
    <div className="ip-mention" data-testid="mention-popup">
      {items.length === 0 ? (
        <p className="ip-mention-empty">{loading ? "Loading tokens and components…" : "No matching token or component"}</p>
      ) : (
        <ul id={MENTION_LIST_ID} role="listbox" aria-label="Tokens and components" className="ip-mention-list">
          {items.map((item, i) => (
            <li
              key={`${item.kind}:${item.name}`}
              id={mentionOptionId(i)}
              role="option"
              aria-selected={i === active}
              className={`ip-mention-item${i === active ? " ip-mention-item--active" : ""}`}
              // Keep focus in the prompt input: pick on mousedown, before it blurs.
              onMouseDown={(ev) => {
                ev.preventDefault();
                onPick(item);
              }}
              onMouseEnter={() => onHover(i)}
            >
              {item.kind === "token" ? (
                <>
                  {item.color ? (
                    <span className="ip-mention-swatch" style={{ background: item.value }} aria-hidden="true" />
                  ) : (
                    <span className="ip-mention-icon" aria-hidden="true">
                      #
                    </span>
                  )}
                  <span className="ip-mention-name">@{item.name}</span>
                  <span className="ip-mention-meta">{item.value}</span>
                </>
              ) : (
                <>
                  <span className="ip-mention-icon" aria-hidden="true">
                    ◇
                  </span>
                  <span className="ip-mention-name">@{item.name}</span>
                  <span className="ip-mention-meta">{item.file}</span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
