/**
 * C07's canvas note (#1413, master doc › C07-HtmlCss): the first time a shared section is selected in a project, a
 * quiet note (SF-6, `.v-banner--quiet`, top centre like the Interact banner) says it is a shared section and that an
 * edit changes every page that has it. It shows once per project (sectionNoteModel.ts remembers it) and goes when the
 * selection leaves the section or on Got it.
 */
import { useEffect, useState } from "react";
import { useStore } from "zustand";
import { useDoc, useSession } from "../stores.js";
import type { OverlayStore } from "./selection.js";
import { markNoteSeen, noteSeen, sectionNoteText } from "./sectionNoteModel.js";

export function SectionNote({ store }: { store: OverlayStore }) {
  const name = useStore(store, (s) => s.selection[0]?.section ?? null);
  const sections = useDoc((s) => s.sections);
  const project = useSession((s) => s.project);
  const section = (name && sections?.find((x) => x.name === name)) || null;
  const [shown, setShown] = useState<string | null>(null);
  useEffect(() => {
    if (!section) {
      setShown(null);
      return;
    }
    if (shown === section.name || noteSeen(project)) return;
    markNoteSeen(project);
    setShown(section.name);
  }, [section, project, shown]);
  if (!section || shown !== section.name) return null;
  return (
    <div className="v-banner v-banner--quiet ed-section-note" role="status" data-testid="editor-section-note">
      {sectionNoteText(section)}
      <button type="button" onClick={() => setShown(null)} data-testid="editor-section-note-ok">
        Got it
      </button>
    </div>
  );
}
