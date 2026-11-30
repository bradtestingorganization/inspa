/**
 * Where this folder's surfaces mount, once per editor: the tool sheets (Crit deck, Export as PNG, Flow report: one at a
 * time, from the view store's `tool`), hold-B Peek before, the watcher that reads the session's before shots, and the
 * Changed chip (registered when ChangedChip loads). Closing gives focus back to what opened the sheet at once, while the
 * sheet fades out (SF-1).
 */
import { useEffect, useRef } from "react";
import { registerCommand } from "../composer/commands.js";
import { CritSheet } from "../crit/CritSheet.js";
import { ExportSheet } from "../export/ExportSheet.js";
import { usePresence } from "../sheets/Sheet.js";
import { useCommands, useDocApi, useView, useViewApi } from "../stores.js";
import { ChangedWatcher } from "./changed.js";
import "./ChangedChip.js";
import { Peek } from "./Peek.js";
import { ReportSheet } from "./ReportSheet.js";
import { targetsNow } from "./targets.js";

export function Tools() {
  const tool = useView((s) => s.tool);
  const reduced = useView((s) => s.reducedMotion);
  const view = useViewApi();
  const { shown, closing } = usePresence(tool, reduced);
  const opener = useRef<HTMLElement | null>(null);
  const doc = useDocApi();
  const canExport = !!useCommands().tools?.exportImage;

  // The composer's /crit, /export and /present (E10 CM-3b): the same verbs as the menus, on the same targets.
  useEffect(() => {
    const offs = [
      registerCommand({
        name: "crit",
        description: "a review page of the selected screens or the picked flow",
        run: () => view.getState().openTool({ kind: "crit", ids: targetsNow(view, doc) }),
      }),
      registerCommand({
        name: "present",
        description: "play the picked flow, full window",
        run: () => {
          const v = view.getState();
          const flow = v.flow ?? doc.getState().flows[0]?.id;
          if (flow) v.play({ flow, at: 0 });
        },
      }),
      ...(canExport
        ? [
            registerCommand({
              name: "export",
              description: "the selected screens or element as a PNG",
              run: () => view.getState().openTool({ kind: "export", ids: targetsNow(view, doc) }),
            }),
          ]
        : []),
    ];
    return () => offs.forEach((off) => off());
  }, [view, doc, canExport]);

  useEffect(() => {
    if (tool) {
      // The button or menu row that opened it is read before the sheet takes focus.
      if (!opener.current)
        opener.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
      return;
    }
    const back = opener.current;
    opener.current = null;
    if (back?.isConnected) back.focus();
  }, [tool]);

  const close = () => view.getState().openTool(null);
  return (
    <>
      <ChangedWatcher />
      <Peek />
      {shown?.kind === "crit" && <CritSheet ids={shown.ids} title={shown.title} onClose={close} closing={closing} />}
      {shown?.kind === "export" && <ExportSheet ids={shown.ids} onClose={close} closing={closing} />}
      {shown?.kind === "report" && <ReportSheet flow={shown.flow} onClose={close} closing={closing} />}
    </>
  );
}
