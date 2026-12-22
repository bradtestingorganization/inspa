/**
 * The Crit deck (master doc › P1-6; E12 SF-1, a Medium sheet; classic CritDeck.tsx and CritDeckHost.tsx): the selected
 * screens, or a flow's, and the options asked on them, become one offline review page with a comment box per slide.
 * Here you order the slides, untick one to leave it out, name the deck and say what you want feedback on; **Download
 * review page** writes the self-contained `.html` (model.ts). The reviewers' Markdown comes back through **Paste
 * comments back**: each comment becomes a canvas note on its screen (E05 FR-16), so it shows on the canvas and in the
 * hand-off. Each screen's shot is the engine's `POST /api/export-image` of its route; the designer's notes on the slide
 * are the canvas notes already on that screen.
 */
import { useMemo, useRef, useState } from "react";
import type { Frame } from "../doc.js";
import { NOTE_W, type CanvasNote } from "../flow/flows.js";

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function blobDataUri(blob: Blob): Promise<string> {
  const typed = blob.type.startsWith("image/") ? blob : new Blob([blob], { type: "image/png" });
  return new Promise((ok, fail) => {
    const r = new FileReader();
    r.onerror = () => fail(r.error ?? new Error("Couldn't read the screenshot"));
    r.onload = () => ok(String(r.result));
    r.readAsDataURL(typed);
  });
}

const errorText = (e: unknown): string => (e instanceof Error && e.message ? e.message : String(e));
import { useCommands, useDoc } from "../stores.js";
import { Sheet } from "../sheets/Sheet.js";
import { buildCritDeck, critCommentsMarkdown, parseCritComments, reviewPageHtml, type CritDeck, type CritNoteBack, type CritShots } from "./model.js";

/** `Overdue polish` → `overdue-polish-crit.html`. */
export function critFilename(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${slug || "crit"}-crit.html`;
}

/** Where the n-th pasted comment's note goes on its frame: down the frame's left edge, clear of the header. */
function noteFor(frame: Frame, n: number, text: string): CanvasNote {
  const dx = 16;
  const dy = 16 + n * 140;
  return { id: `crit-${Date.now().toString(36)}-${frame.id}-${n}`, text, x: frame.x + dx, y: frame.y + dy, w: NOTE_W, anchor: { frame: frame.id, dx, dy } };
}

export function CritSheet({
  ids,
  title: given,
  onClose,
  closing,
}: {
  ids: readonly string[];
  title?: string | undefined;
  onClose: () => void;
  closing: boolean;
}) {
  const commands = useCommands();
  const tools = commands.tools;
  const frames = useDoc((s) => s.frames);
  const notes = useDoc((s) => s.notes);
  const screens = useMemo(() => ids.flatMap((id) => frames.filter((f) => f.id === id && !f.draft)), [ids, frames]);
  const deck = useMemo<CritDeck>(() => {
    const byFrame = (id: string) => notes.filter((n) => n.anchor?.frame === id);
    const slideNotes = screens.flatMap((s) => byFrame(s.id).map((n) => ({ route: s.route, text: n.text })));
    return buildCritDeck({
      screens: screens.map((s) => ({ id: s.id, route: s.route, label: s.name })),
      options: tools?.critOptions?.(screens.map((s) => s.id)) ?? {},
      notes: slideNotes,
      ...(given ? { title: given } : {}),
    });
  }, [screens, notes, tools, given]);

  const [title, setTitle] = useState(deck.title);
  const [order, setOrder] = useState(() => deck.slides.map((s) => s.key));
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [asks, setAsks] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pasted, setPasted] = useState("");
  const [pasteResult, setPasteResult] = useState<string | null>(null);
  const byKey = new Map(deck.slides.map((s) => [s.key, s]));
  const slides = order.map((k) => byKey.get(k)).filter((s) => !!s);
  const kept = slides.filter((s) => !off.has(s.key));
  const close = useRef(onClose);
  close.current = () => !busy && onClose();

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

  /** Each screen's shot as a data URI, or null (no screenshot browser, a stopped app): the page says so on its slide. */
  const loadShots = async (d: CritDeck): Promise<CritShots> => {
    const want = [...new Set(d.slides.map((s) => s.screenId))];
    const shot = async (id: string): Promise<string | null> => {
      const f = screens.find((s) => s.id === id);
      if (!f || !tools?.exportImage) return null;
      try {
        return await blobDataUri(await tools.exportImage({ scale: 1, route: f.route, width: f.w, height: f.h }));
      } catch {
        return null;
      }
    };
    const got = await Promise.all(want.map(shot));
    return Object.fromEntries(want.map((id, i) => [id, got[i] ?? null]));
  };

  const download = async () => {
    setBusy(true);
    setError(null);
    const out: CritDeck = { title: title.trim() || deck.title, slides: kept };
    try {
      downloadBlob(new Blob([reviewPageHtml(out, await loadShots(out), asks)], { type: "text/html" }), critFilename(out.title));
    } catch (e) {
      setError(`Couldn't make the review page: ${errorText(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const pasteBack = () => {
    // Titles come back as the reviewer saw them: the slides of this deck, by title.
    const { notes: back, unmatched } = parseCritComments(pasted, deck);
    if (!back.length) {
      setPasteResult(
        unmatched.length ? `No slide here is called ${unmatched.map((t) => `“${t}”`).join(", ")}.` : "No comments found. Paste what Copy comments gave you.",
      );
      return;
    }
    if (!commands.addNote) {
      setPasteResult("Notes can't be added here yet.");
      return;
    }
    const placed = new Map<string, number>();
    const skipped: CritNoteBack[] = [];
    for (const c of back) {
      const f = screens.find((s) => s.id === c.screenId);
      if (!f) {
        skipped.push(c);
        continue;
      }
      const n = placed.get(f.id) ?? notes.filter((x) => x.anchor?.frame === f.id).length;
      placed.set(f.id, n + 1);
      commands.addNote(noteFor(f, n, c.text));
    }
    const added = back.length - skipped.length;
    const parts = [`Added ${added} note${added === 1 ? "" : "s"} to the canvas`];
    if (unmatched.length) parts.push(`${unmatched.length} comment${unmatched.length === 1 ? "" : "s"} matched no slide`);
    if (skipped.length) parts.push(`${skipped.length} couldn't be placed and ${skipped.length === 1 ? "is" : "are"} still below`);
    setPasteResult(parts.join("; ") + ".");
    // What could not be placed stays in the box, alone, so a second Add never adds the others twice.
    setPasted(
      skipped.length
        ? critCommentsMarkdown(
            deck.title,
            skipped.map((c) => ({ title: c.slideTitle, text: c.text })),
          )
        : "",
    );
  };

  return (
    <Sheet
      size="md"
      title="Crit deck"
      subtitle={`${kept.length} of ${slides.length} slide${slides.length === 1 ? "" : "s"}. A page to send, with a comment box on each.`}
      onClose={() => close.current()}
      closing={closing}
      testId="crit-deck"
      footer={
        <>
          <button type="button" className="ip-kit-btn" onClick={onClose} disabled={busy}>
            Close
          </button>
          <button
            type="button"
            className="ip-kit-btn ip-kit-btn--primary"
            disabled={busy || kept.length === 0}
            onClick={() => void download()}
            data-testid="crit-download"
          >
            {busy ? "Making the page…" : "Download review page"}
          </button>
        </>
      }
    >
      {slides.length === 0 ? (
        <p className="ed-empty" data-testid="crit-empty">
          Select a screen, or play a flow, to make a deck from.
        </p>
      ) : (
        <div className="ed-col ed-tool">
          <label className="ed-tool-label">
            Deck title
            <input className="ip-kit-input" value={title} onChange={(e) => setTitle(e.target.value)} data-testid="crit-title" />
          </label>
          <ol className="ed-tool-list" aria-label="Slides" data-testid="crit-slides">
            {slides.map((s, i) => (
              <li key={s.key} className="ed-tool-slide" data-testid={`crit-slide-${s.key}`} data-off={off.has(s.key) ? "" : undefined}>
                <div className="ed-row">
                  <label className="ed-row ed-tool-grow">
                    <input type="checkbox" checked={!off.has(s.key)} onChange={() => toggle(s.key)} aria-label={`Include ${s.title}`} />
                    <span className="ed-mono ed-quiet">{i + 1}</span>
                    <span>{s.title}</span>
                    {s.kind === "options" && (
                      <span className="ed-quiet">
                        original + {s.options?.length ?? 0} option{s.options?.length === 1 ? "" : "s"}
                        {s.leftOut ? ` (${s.leftOut} not ready, left out)` : ""}
                      </span>
                    )}
                  </label>
                  <button
                    type="button"
                    className="ip-kit-btn ip-kit-btn--ghost"
                    onClick={() => move(s.key, i - 1)}
                    disabled={i === 0}
                    aria-label={`Move ${s.title} up`}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="ip-kit-btn ip-kit-btn--ghost"
                    onClick={() => move(s.key, i + 1)}
                    disabled={i === slides.length - 1}
                    aria-label={`Move ${s.title} down`}
                  >
                    ↓
                  </button>
                </div>
                {!off.has(s.key) && (
                  <input
                    className="ip-kit-input"
                    value={asks[s.key] ?? ""}
                    onChange={(e) => setAsks((a) => ({ ...a, [s.key]: e.target.value }))}
                    placeholder="What I want feedback on (optional)"
                    aria-label={`What I want feedback on: ${s.title}`}
                  />
                )}
              </li>
            ))}
          </ol>
          {!tools?.exportImage && <span className="ed-quiet">Screenshots need the inspa CLI: the page will say so on each slide.</span>}
          {error && (
            <p className="ip-tile-error" role="alert" data-testid="crit-error">
              {error}
            </p>
          )}
          <label className="ed-tool-label">
            Paste comments back
            <textarea
              className="ip-kit-input"
              rows={4}
              value={pasted}
              onChange={(e) => setPasted(e.target.value)}
              placeholder="Paste what the reviewer copied with Copy comments"
              data-testid="crit-paste"
            />
          </label>
          <div className="ed-row">
            <button type="button" className="ip-kit-btn" disabled={busy || !pasted.trim()} onClick={pasteBack} data-testid="crit-paste-add">
              Add as notes
            </button>
            {pasteResult && (
              <span className="ed-quiet" role="status" data-testid="crit-paste-result">
                {pasteResult}
              </span>
            )}
          </div>
        </div>
      )}
    </Sheet>
  );
}
