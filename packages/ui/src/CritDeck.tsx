/**
 * **Crit deck** sheet (P1-6): the slides of the deck (drag to reorder, untick to leave one out), the deck's title and
 * an optional "What I want feedback on" per slide; **Download review page** writes the self-contained `.html`
 * (`critDeckModel.ts`), and **Paste comments back** turns a reviewer's copied Markdown into designer notes.
 *
 * The sheet does no I/O itself: the caller gives it the screenshots (`loadShots`), saves the file (`onDownload`) and
 * adds the notes (`onPasteBack`). Keyboard and focus follow the master doc's sheets (E12 SF-1, `./useDialogFocus.ts`):
 * focus starts on the deck title and stays inside, Esc closes it (not while it is busy) and nothing else, and focus
 * goes back to what opened it.
 */
import { useRef, useState } from "react";
import { type CritDeck as Deck, critCommentsMarkdown, type CritNoteBack, type CritShots, parseCritComments, reviewPageHtml } from "./critDeckModel.js";
import { useDialogFocus } from "./useDialogFocus.js";

/** What paste back did: how many notes it added, and the comments it could not place (they stay in the box). */
export interface CritPasteResult {
  added: number;
  /** Comments with nowhere to go yet (say, their screen's page has not loaded on the canvas). */
  skipped?: CritNoteBack[];
  /** Why those were skipped, in a few plain words. */
  reason?: string;
}

export interface CritDeckProps {
  deck: Deck;
  /** The slides' screenshots as data URIs (null = none to be had); called when the page is downloaded. */
  loadShots?: (deck: Deck) => Promise<CritShots>;
  /** Save the page (a download of `filename`). */
  onDownload: (html: string, filename: string) => void;
  /** Add the pasted comments as designer notes; resolves with how many were added (and any it could not place). */
  onPasteBack?: (notes: CritNoteBack[]) => Promise<number | CritPasteResult>;
  onClose: () => void;
  /** Where focus goes back to on close (the button that opened the sheet); by default what had focus when it opened. */
  returnFocus?: HTMLElement | null;
}

/** `Overdue polish` → `overdue-polish-crit.html`. */
export function critFilename(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${slug || "crit"}-crit.html`;
}

export function CritDeck({ deck, loadShots, onDownload, onPasteBack, onClose, returnFocus }: CritDeckProps) {
  const [title, setTitle] = useState(deck.title);
  const [order, setOrder] = useState(() => deck.slides.map((s) => s.key));
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [asks, setAsks] = useState<Record<string, string>>({});
  const [dragging, setDragging] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pasted, setPasted] = useState("");
  const [pasteResult, setPasteResult] = useState<string | null>(null);
  const byKey = new Map(deck.slides.map((s) => [s.key, s]));
  const slides = order.map((k) => byKey.get(k)!).filter(Boolean);
  const kept = slides.filter((s) => !off.has(s.key));
  const dialog = useRef<HTMLElement>(null);
  useDialogFocus(dialog, { onClose, canClose: !busy, returnTo: returnFocus ?? null });

  const move = (key: string, to: number) =>
    setOrder((o) => {
      const from = o.indexOf(key);
      if (from < 0 || to < 0 || to >= o.length || from === to) return o;
      const next = o.filter((k) => k !== key);
      next.splice(to, 0, key);
      return next;
    });
  const toggle = (key: string) =>
    setOff((s) => {
      const next = new Set(s);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const download = async () => {
    setBusy(true);
    setError(null);
    const out: Deck = { title: title.trim() || deck.title, slides: kept };
    try {
      const shots = loadShots ? await loadShots(out) : {};
      onDownload(reviewPageHtml(out, shots, asks), critFilename(out.title));
    } catch (e) {
      setError(`Couldn't make the review page: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const pasteBack = async () => {
    if (!onPasteBack) return;
    // Titles come back as the reviewer saw them: the slides of this deck, by title.
    const { notes, unmatched } = parseCritComments(pasted, deck);
    if (!notes.length) {
      setPasteResult(unmatched.length ? `No slide here is called ${unmatched.map((t) => `“${t}”`).join(", ")}.` : "No comments found. Paste what Copy comments gave you.");
      return;
    }
    setBusy(true);
    try {
      const r = await onPasteBack(notes);
      const { added: n, skipped = [], reason } = typeof r === "number" ? { added: r } : r;
      const parts = [`Added ${n} note${n === 1 ? "" : "s"}`];
      if (unmatched.length) parts.push(`${unmatched.length} comment${unmatched.length === 1 ? "" : "s"} matched no slide`);
      if (skipped.length) parts.push(`${skipped.length} couldn't be placed${reason ? ` (${reason})` : ""} and ${skipped.length === 1 ? "is" : "are"} still below`);
      setPasteResult(parts.join("; ") + ".");
      // What could not be placed stays in the box, alone, so a second Add never adds the others twice.
      setPasted(skipped.length ? critCommentsMarkdown(deck.title, skipped.map((c) => ({ title: c.slideTitle, text: c.text }))) : "");
    } catch (e) {
      setPasteResult(`Couldn't add the notes: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ip-compare-backdrop" onClick={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <section ref={dialog} tabIndex={-1} className="ip-compare ip-sheet ip-crit" role="dialog" aria-modal="true" aria-label="Crit deck" data-testid="crit-deck">
        <div className="ip-compare-bar">
          <strong className="ip-compare-title">Crit deck</strong>
          <button type="button" className="ip-compare-close" onClick={onClose} disabled={busy} aria-label="Close">
            Close
          </button>
        </div>
        <label className="ip-tile-noteslabel" htmlFor="ip-crit-title">
          Deck title
        </label>
        <input id="ip-crit-title" className="ip-tile-notes" data-autofocus value={title} onChange={(e) => setTitle(e.target.value)} data-testid="crit-title" />
        <p className="ip-note">
          {kept.length} of {slides.length} slides. Drag to reorder, untick to leave one out.
        </p>
        <ol className="ip-sheet-steps" data-testid="crit-slides">
          {slides.map((s, i) => (
            <li
              key={s.key}
              className="ip-sheet-step"
              draggable
              data-testid={`crit-slide-${s.key}`}
              data-dragging={dragging === s.key ? "true" : undefined}
              onDragStart={(e) => {
                setDragging(s.key);
                e.dataTransfer?.setData("text/plain", s.key);
              }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (dragging) move(dragging, i);
                setDragging(null);
              }}
              onDragEnd={() => setDragging(null)}
            >
              <label>
                <input type="checkbox" checked={!off.has(s.key)} onChange={() => toggle(s.key)} aria-label={`Include ${s.title}`} />
                <span className="ip-sheet-step-n">{i + 1}</span> {s.title}
                {s.kind === "options" && (
                  <span className="ip-note">
                    {" "}
                    · original + {s.options?.length ?? 0} option{s.options?.length === 1 ? "" : "s"}
                    {s.leftOut ? ` (${s.leftOut} not ready, left out)` : ""}
                  </span>
                )}
              </label>
              <button type="button" className="ip-compare-close" onClick={() => move(s.key, i - 1)} disabled={i === 0} aria-label={`Move ${s.title} up`}>
                ↑
              </button>
              <button type="button" className="ip-compare-close" onClick={() => move(s.key, i + 1)} disabled={i === slides.length - 1} aria-label={`Move ${s.title} down`}>
                ↓
              </button>
              {!off.has(s.key) && (
                <input
                  className="ip-tile-notes"
                  value={asks[s.key] ?? ""}
                  onChange={(e) => setAsks((a) => ({ ...a, [s.key]: e.target.value }))}
                  placeholder="What I want feedback on (optional)"
                  aria-label={`What I want feedback on: ${s.title}`}
                />
              )}
            </li>
          ))}
        </ol>
        {error && (
          <p className="ip-tile-error" role="alert" data-testid="crit-error">
            {error}
          </p>
        )}
        <div className="ip-tile-actions">
          <button type="button" className="ip-pick" disabled={busy || kept.length === 0} onClick={() => void download()} data-testid="crit-download">
            {busy ? "Making the page…" : "Download review page"}
          </button>
        </div>
        {onPasteBack && (
          <>
            <label className="ip-tile-noteslabel" htmlFor="ip-crit-paste">
              Paste comments back
            </label>
            <textarea
              id="ip-crit-paste"
              className="ip-tile-notes"
              rows={4}
              value={pasted}
              onChange={(e) => setPasted(e.target.value)}
              placeholder="Paste what the reviewer copied with Copy comments"
              data-testid="crit-paste"
            />
            <div className="ip-tile-actions">
              <button type="button" className="ip-compare-close" disabled={busy || !pasted.trim()} onClick={() => void pasteBack()} data-testid="crit-paste-add">
                Add as notes
              </button>
            </div>
            {pasteResult && (
              <p className="ip-note" role="status" data-testid="crit-paste-result">
                {pasteResult}
              </p>
            )}
          </>
        )}
      </section>
    </div>
  );
}
