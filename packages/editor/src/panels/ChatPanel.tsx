/**
 * Chat, the left panel's first part: what the next message is about, and the composer docked at the bottom. The words
 * follow what is on the canvas (nothing picked, one page open, pages picked, or drawing), so the panel always says what
 * a message will change.
 */
import type { ReactNode } from "react";
import { compose } from "../composer/compose.js";
import type { Frame } from "../doc.js";
import { useDoc, useView } from "../stores.js";
import { PanelHeader } from "./PanelHeader.js";

export interface ChatWords {
  title: string;
  lines: string[];
  suggestions: string[];
}

export function chatWords(s: {
  frames: readonly Pick<Frame, "id" | "name">[];
  focused: string | null;
  selection: readonly string[];
  drawing: boolean;
}): ChatWords {
  if (s.drawing)
    return {
      title: "Show Claude what you mean",
      lines: ["Circle something on a page, or rough out a screen, then say what you want.", "You never have to draw. A message on its own works too."],
      suggestions: [],
    };
  const name = (id: string | null | undefined) => s.frames.find((f) => f.id === id)?.name;
  const focused = name(s.focused);
  if (focused)
    return {
      title: `Only ${focused} is open`,
      lines: ["Your messages, edits and comments are about this page.", "Links still work: follow one and that page opens here instead."],
      suggestions: [],
    };
  const picked = s.selection.map(name).filter((n): n is string => !!n);
  if (picked.length)
    return {
      title: picked.length === 1 ? `Only ${picked[0]}` : `${picked.length} pages picked`,
      lines: [
        `Your next message is about ${picked.length === 1 ? picked[0] : "these pages"}.`,
        "Click a page to pick just that one. Hold Shift, or drag across them, to pick several.",
      ],
      suggestions: [],
    };
  const [first, second] = s.frames;
  return {
    title: "Your app is on the canvas",
    lines: [
      "Every page here is live. Describe what you want changed, pick Edit and change it by hand, or ask for a prototype of something new.",
      "Your changes stay on their own branch. The original stays as it is.",
    ],
    suggestions: first ? [`Try three versions of ${first.name}`, `Tidy the spacing on ${(second ?? first).name}`] : [],
  };
}

export function ChatPanel({ title, composer }: { title: string; composer: ReactNode }) {
  const frames = useDoc((d) => d.frames);
  const focused = useView((v) => v.focusedFrame);
  const selection = useView((v) => v.selection);
  const drawing = useView((v) => v.draw !== null);
  const words = chatWords({ frames, focused, selection, drawing });
  return (
    <>
      <PanelHeader title={title} />
      <div className="ed-chat" data-testid="chat-body">
        <b>{words.title}</b>
        {words.lines.map((l) => (
          <p key={l}>{l}</p>
        ))}
        {words.suggestions.length > 0 && (
          <div className="ed-chat-try">
            {words.suggestions.map((s) => (
              <button key={s} type="button" className="ed-chat-s" data-testid="chat-suggestion" onClick={() => compose({ text: s })}>
                {s}
              </button>
            ))}
          </div>
        )}
      </div>
      {composer}
    </>
  );
}
