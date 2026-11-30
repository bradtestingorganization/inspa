/**
 * Where the editor's sheets mount (SF-1): one at a time, from the view store's `sheet`. Closing gives focus back to
 * whatever opened it at once (Esc is never delayed) while the sheet fades out.
 */
import { useEffect, useRef } from "react";
import { HandoffSheet } from "./HandoffSheet.js";
import { SystemSheet } from "../system/SystemSheet.js";
import { SessionsSheet } from "../sessions/SessionsSheet.js";
import { ImportSheet } from "../import/ImportSheet.js";
import { PreviewUrlSheet, RouteSheet } from "../import/StartSheets.js";
import { ShortcutsSheet } from "./ShortcutsSheet.js";
import { HistorySheet } from "../history/HistorySheet.js";
import { HomeSheet } from "../home/HomeSheet.js";
import { SettingsSheet, type ExtraSettingsSection } from "../settings/SettingsSheet.js";
import { useView, useViewApi } from "../stores.js";
import { usePresence } from "./Sheet.js";

export function Sheets({ settingsSections }: { settingsSections?: ExtraSettingsSection[] }) {
  const sheet = useView((s) => s.sheet);
  const reduced = useView((s) => s.reducedMotion);
  const view = useViewApi();
  const opener = useRef<HTMLElement | null>(null);
  const { shown, closing } = usePresence(sheet, reduced);

  /** The last element outside a sheet that had focus: the opener, read before the sheet takes focus. */
  const lastFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const onFocus = (e: FocusEvent) => {
      const t = e.target;
      if (t instanceof HTMLElement && !t.closest(".e-sheet")) lastFocus.current = t;
    };
    document.addEventListener("focusin", onFocus);
    return () => document.removeEventListener("focusin", onFocus);
  }, []);

  useEffect(() => {
    if (sheet) {
      if (!opener.current) {
        const a = lastFocus.current;
        // History (C11) gives focus back to the History button, however it was opened (⇧H, a run card, a toast).
        const history = sheet === "history" ? document.querySelector<HTMLElement>('[data-testid="editor-steps"]') : null;
        if (history) {
          opener.current = history;
          return;
        }
        // Opened from the mark's menu, which closes as the sheet opens: focus goes back to the mark.
        opener.current = a && a.isConnected && !a.closest(".ed-pop") ? a : document.querySelector<HTMLElement>('[data-testid="editor-mark"]');
      }
      return;
    }
    const back = opener.current;
    opener.current = null;
    if (back && back.isConnected) back.focus();
  }, [sheet]);

  const close = () => view.getState().openSheet(null);
  if (shown === "home") return <HomeSheet onClose={close} closing={closing} />;
  if (shown === "settings") return <SettingsSheet onClose={close} closing={closing} extra={settingsSections} />;
  if (shown === "shortcuts") return <ShortcutsSheet onClose={close} closing={closing} />;
  if (shown === "handoff") return <HandoffSheet onClose={close} closing={closing} />;
  if (shown === "sessions") return <SessionsSheet onClose={close} closing={closing} />;
  if (shown === "import") return <ImportSheet onClose={close} closing={closing} />;
  if (shown === "route") return <RouteSheet onClose={close} closing={closing} />;
  if (shown === "preview") return <PreviewUrlSheet onClose={close} closing={closing} />;
  if (shown === "system") return <SystemSheet onClose={close} closing={closing} />;
  if (shown === "history") return <HistorySheet onClose={close} closing={closing} />;
  return null;
}
