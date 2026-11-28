import { type Dispatch, type KeyboardEvent as ReactKeyboardEvent, type MutableRefObject, type RefObject, type SetStateAction, useEffect, useMemo, useRef, useState } from "react";
import type { CatalogComponent } from "../components.js";
import { applyMention, mentionQuery, moveActive, rankMentions, type MentionItem } from "../mentions.js";
import type { AppCommandContext } from "../palette/index.js";
import { loadRecent } from "../recentTokensModel.js";
import { useViewEffect } from "../stores/viewStore.js";
import type { Token } from "../tokens.js";

/** Prompt @ mentions (#424): the `@query` at the caret, the popup's active row, and what it offers. */
export function useMentions({
  loadTokens,
  catalog,
  sessionId,
  prompt,
  setPrompt,
  inputRef,
  historyAt,
  caretAfter,
}: {
  loadTokens: () => Promise<{ tokens: Token[] }>;
  catalog: CatalogComponent[] | null;
  sessionId: string | null;
  prompt: string;
  setPrompt: Dispatch<SetStateAction<string>>;
  inputRef: RefObject<HTMLInputElement | null>;
  /** ↑ / ↓ prompt history: the index being shown, or null. A pick ends the walk. */
  historyAt: MutableRefObject<number | null>;
  /** Where the caret goes once the prompt has the picked mention (#514). */
  caretAfter: MutableRefObject<{ value: string; at: number } | null>;
}) {
  // Prompt @ mentions (#424): the `@query` at the caret, the active row, and the tokens (loaded on first use).
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
  const [mentionActive, setMentionActive] = useState(0);
  const [mentionTokens, setMentionTokens] = useState<Token[] | null>(null);
  /** Where the popup was closed with Esc, so moving the caret inside that mention doesn't reopen it. */
  const mentionDismissed = useRef<number | null>(null);
  // A token added, edited or renamed (#494) reloads the list on the next @.
  useEffect(() => setMentionTokens(null), [loadTokens]);
  // The omnibar's Find lists the tokens too (#1357): they load when it first opens. The view store's open menu is
  // watched without rendering the editor again (#15).
  const mentionOn = !!mention;
  useViewEffect(
    (s) => !mentionTokens && (mentionOn || s.menu === "palette"),
    () => {
      let live = true;
      loadTokens().then(
        (r) => live && setMentionTokens(r.tokens),
        () => live && setMentionTokens([]),
      );
      return () => {
        live = false;
      };
    },
    [mentionOn, mentionTokens, loadTokens],
  );
  const mentionItems = useMemo(
    () =>
      mention
        ? rankMentions(mention.query, {
            tokens: mentionTokens ?? [],
            components: catalog ?? [],
            recent: loadRecent(sessionId).map((r) => r.token),
          })
        : [],
    [mention, mentionTokens, catalog, sessionId],
  );
  const syncMention = (value: string, caret: number | null) => {
    const m = mentionQuery(value, caret ?? value.length);
    if (!m) mentionDismissed.current = null;
    const next = m && m.start !== mentionDismissed.current ? m : null;
    if (!next) {
      if (mention) setMention(null);
    } else if (!mention || mention.start !== next.start || mention.query !== next.query) {
      setMention(next);
      setMentionActive(0);
    }
  };
  const pickMention = (item: MentionItem) => {
    if (!mention) return;
    const el = inputRef.current;
    const caret = el && document.activeElement === el ? (el.selectionStart ?? prompt.length) : mention.start + 1 + mention.query.length;
    const { value, caret: at } = applyMention(prompt, mention.start, caret, item);
    historyAt.current = null;
    caretAfter.current = { value, at };
    setPrompt(value);
    setMention(null);
  };
  /** ↑/↓ move, Enter/Tab pick, Esc closes. True when the key was the popup's. */
  const mentionKey = (ev: ReactKeyboardEvent<HTMLInputElement>): boolean => {
    if (!mention) return false;
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      mentionDismissed.current = mention.start;
      setMention(null);
      return true;
    }
    if (mentionItems.length === 0) return false;
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      setMentionActive((a) => moveActive(a, ev.key === "ArrowDown" ? 1 : -1, mentionItems.length));
      return true;
    }
    if ((ev.key === "Enter" || ev.key === "Tab") && !ev.metaKey && !ev.ctrlKey && !ev.shiftKey && !ev.altKey) {
      ev.preventDefault();
      pickMention(mentionItems[Math.min(mentionActive, mentionItems.length - 1)]!);
      return true;
    }
    return false;
  };
  const commands = {
    // Find (#1357): the tokens; their rows are built only while the omnibar is open (app/PaletteLayer.tsx).
    findTokens: mentionTokens,
  } satisfies Partial<AppCommandContext>;
  return { mention, setMention, mentionActive, setMentionActive, mentionTokens, mentionItems, syncMention, pickMention, mentionKey, commands };
}
