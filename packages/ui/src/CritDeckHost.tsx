/**
 * The crit deck on the canvas (P1-6): what the canvas's **Crit deck** (a screen's ⋯ menu, ⌘K) opens. It builds the deck
 * from the screens asked for, their options boards and the session's designer notes (./critDeckInputs.ts,
 * ./critDeckModel.ts), and gives the sheet (./CritDeck.tsx) its I/O:
 *
 * - shots: each screen's cached canvas shot (the one the canvas shows, from stores/screenSrcs.tsx), else a fresh
 *   `POST /api/export-image` of its route, inlined as a `data:` URI. Options have none yet: no endpoint shoots an
 *   option's own dev server (an engine follow-up), so their tiles say so.
 * - download: the review page as a file.
 * - paste back: each comment becomes a designer note (`POST /api/session/notes`) on its screen's page, pinned to an
 *   element that page reported (`critNoteSrc`), so it shows on the canvas, in the editor's Review tab and in the hand-off.
 * - focus: the button that opened the sheet (the screen's ⋯ for its menu item; else what had focus) is noted when
 *   `open` is called, before the menu closes, and gets focus back when the sheet closes.
 */
import { useCallback, useRef, useState } from "react";
import type { BoardState } from "./App.js";
import type { InspaApi } from "./api.js";
import type { WorkspaceDoc } from "./canvasModel.js";
import { CritDeck, type CritPasteResult } from "./CritDeck.js";
import { critNoteSrc, critOptionSets } from "./critDeckInputs.js";
import { buildCritDeck, type CritDeck as Deck, type CritNoteBack, type CritShots } from "./critDeckModel.js";
import { downloadBlob } from "./ExportImage.js";
import { useScreenSrcsApi } from "./stores/screenSrcs.js";
import { dialogOpener } from "./useDialogFocus.js";

type CritApi = Pick<InspaApi, "listNotes" | "addNote" | "exportImage">;

/** A Blob as a `data:image/…` URI; an image served without its type is taken as a PNG (the shots are PNGs). */
export function blobDataUri(blob: Blob): Promise<string> {
  const typed = blob.type.startsWith("image/") ? blob : new Blob([blob], { type: "image/png" });
  return new Promise((ok, fail) => {
    const r = new FileReader();
    r.onerror = () => fail(r.error ?? new Error("Couldn't read the screenshot"));
    r.onload = () => ok(String(r.result));
    r.readAsDataURL(typed);
  });
}

/** `{ open(ids, title?) , sheet }`: call `open` from the canvas's Crit deck; render `sheet` over the canvas. */
export function useCritDeck({
  api,
  doc,
  boards,
  fetchImpl = (u) => fetch(u),
}: {
  api: CritApi;
  doc: WorkspaceDoc | null;
  boards: Readonly<Record<string, BoardState>>;
  fetchImpl?: (url: string) => Promise<Response>;
}) {
  const [deck, setDeck] = useState<Deck | null>(null);
  const store = useScreenSrcsApi();
  const live = useRef({ doc, boards });
  live.current = { doc, boards };
  /** Each open is a new request: a slow notes load never opens an older deck over a newer one. */
  const asked = useRef(0);
  /** The button that opened the sheet, noted before the menu it was picked from closes. */
  const opener = useRef<HTMLElement | null>(null);

  const open = useCallback(
    async (ids: string[], title?: string) => {
      const n = ++asked.current;
      // From ⌘K the palette's own field had focus; it is gone by the time the sheet opens, and the palette hands focus
      // back to where it came from. Leave the opener unset then: the sheet notes what has focus when it opens.
      const from = dialogOpener();
      opener.current = from?.closest("[data-testid=command-palette]") ? null : from;
      // In the order asked (the canvas's order of the selection, or the flow's).
      const screens = ids.flatMap((id) => (live.current.doc?.screens ?? []).filter((s) => s.id === id));
      if (!screens.length) return;
      const notes = api.listNotes ? await api.listNotes().catch(() => []) : [];
      if (n !== asked.current) return;
      setDeck(buildCritDeck({ screens, options: critOptionSets(live.current.boards), notes, ...(title ? { title } : {}) }));
    },
    [api],
  );

  const shotOf = async (screenId: string): Promise<string | null> => {
    const url = store?.getState().screens.find((s) => s.id === screenId)?.shot;
    if (url) {
      try {
        const res = await fetchImpl(url);
        if (res.ok) return await blobDataUri(await res.blob());
      } catch {
        /* fall back to a fresh export below */
      }
    }
    const s = live.current.doc?.screens.find((x) => x.id === screenId);
    if (!s || s.branch === "main" || !api.exportImage) return null;
    try {
      return await blobDataUri(await api.exportImage({ scale: 1, route: s.route, width: s.w, height: s.h }));
    } catch {
      return null;
    }
  };

  const loadShots = async (d: Deck): Promise<CritShots> => {
    const ids = [...new Set(d.slides.map((s) => s.screenId))];
    const shots = await Promise.all(ids.map(shotOf));
    return Object.fromEntries(ids.map((id, i) => [id, shots[i] ?? null]));
  };

  const pasteBack = async (notes: CritNoteBack[]): Promise<CritPasteResult> => {
    const srcs = store?.getState().srcs ?? {};
    if (!api.addNote) return { added: 0, skipped: notes, reason: "notes need the Inspa CLI" };
    const skipped: CritNoteBack[] = [];
    let reason = "their screen hasn't loaded on the canvas yet";
    let added = 0;
    for (const c of notes) {
      const src = critNoteSrc(c.screenId, srcs);
      if (!src) {
        skipped.push(c);
        continue;
      }
      try {
        await api.addNote({ src, text: c.text, route: c.route });
        added++;
      } catch (e) {
        // The ones added stay added; this one stays in the box with the server's words.
        skipped.push(c);
        reason = e instanceof Error ? e.message : String(e);
      }
    }
    return { added, ...(skipped.length ? { skipped, reason } : {}) };
  };

  const sheet = deck ? (
    <CritDeck
      key={deck.slides.map((s) => s.key).join("|") + deck.title}
      deck={deck}
      loadShots={loadShots}
      onDownload={(html, filename) => downloadBlob(new Blob([html], { type: "text/html" }), filename)}
      onPasteBack={pasteBack}
      onClose={() => setDeck(null)}
      returnFocus={opener.current}
    />
  ) : null;

  return { open, sheet, isOpen: deck !== null };
}
