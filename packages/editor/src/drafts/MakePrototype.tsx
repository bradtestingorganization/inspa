/** New prototype: what to try and the page it starts from. It is made in a chat of its own, which opens. */
import { useState } from "react";
import type { ComposerCommands } from "../composer/Composer.js";
import { compose } from "../composer/compose.js";
import { asksForVersions } from "../composer/store.js";
import { Sheet } from "../sheets/Sheet.js";
import { useCommands, useDoc, useView, type EditorCommands } from "../stores.js";
import { appPages, prototypeIdeas } from "./PrototypeCard.js";
import "../designs/designs.css";
import "./prototypes.css";

export function MakePrototype({ onClose, closing }: { onClose: () => void; closing: boolean }) {
  const { prompt, agent, signedOut, offline } = useCommands() as EditorCommands & ComposerCommands;
  const pages = appPages(useDoc((s) => s.frames));
  const looking = useView((s) => s.historyViewing !== null);
  const at = useView((s) => s.focusedFrame ?? s.selected);
  const [text, setText] = useState("");
  const [from, setFrom] = useState(() => pages.find((p) => p.id === at)?.id ?? "");
  const words = text.trim();

  const make = (e: { preventDefault: () => void }) => {
    e.preventDefault();
    if (!words) return;
    const page = pages.find((p) => p.id === from);
    const target = { frameId: page?.id ?? null, name: page?.name ?? "" };
    onClose();
    // It can't go right now: it waits in the message box, which says why and what to do.
    if (!prompt || signedOut || offline || looking) return void compose({ text: words, where: "prototype", newChat: true, ...(page ? { target } : {}) });
    // A chat keeps changing the prototype it made, so a new one gets its own.
    compose({ where: "prototype", newChat: true });
    void prompt({ text: words, target, mode: "auto", x3: asksForVersions(words), agent: agent ?? "claude", mentions: [], prototype: true });
  };

  return (
    <Sheet
      size="md"
      title="New prototype"
      subtitle="Try an idea on top of your real pages, with your own components."
      onClose={onClose}
      closing={closing}
      testId="make-prototype"
      footer={
        <>
          <span className="ds-note">Stays out of your app until you add it.</span>
          <button type="button" className="ip-kit-btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="pt-make" className="ip-kit-btn ip-kit-btn--primary" disabled={!words} data-testid="make-prototype-go">
            Make prototype
          </button>
        </>
      }
    >
      <form id="pt-make" className="ds-form" onSubmit={make}>
        <label className="ds-lab">
          What should people be able to do?
          <textarea
            className="ds-in"
            value={text}
            placeholder="Invite a teammate without leaving the page"
            data-testid="make-prototype-text"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              // As in the message box: ↵ sends, ⇧↵ is a new line.
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) make(e);
            }}
          />
        </label>
        {pages.length > 0 && (
          <label className="ds-lab">
            Starts from
            <select className="ds-in" value={from} onChange={(e) => setFrom(e.target.value)} data-testid="make-prototype-from">
              <option value="">Whichever page fits</option>
              {pages.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {pages.length > 0 && (
          <div className="ds-lab">
            Ideas for your app
            <div className="pt-ideas">
              {prototypeIdeas(pages).map((idea) => (
                <button
                  key={idea.text}
                  type="button"
                  data-testid="make-prototype-idea"
                  onClick={() => {
                    setText(idea.text);
                    setFrom(idea.page.id);
                  }}
                >
                  {idea.text}
                </button>
              ))}
            </div>
          </div>
        )}
      </form>
    </Sheet>
  );
}
