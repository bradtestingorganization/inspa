import { type Dispatch, type SetStateAction, useEffect, useState } from "react";
import { ApiError, type InspaApi, parseDiffs, STALE_SOURCE, type TailwindEditRequest, type TailwindInfo, tailwindNeedsAgent } from "../api.js";
import type { PendingGroup } from "../design.js";
import type { HistoryNote } from "../History.js";
import { recordRecent } from "../recentTokensModel.js";
import type { EditState } from "./types.js";

/**
 * Tailwind (#732): when the project uses it, Apply writes classes itself (POST /api/tailwind-edit).
 * Moved out of App.tsx (#558) with no behaviour change; call it where the block sat, so its effect keeps its order.
 */
export function useTailwind({
  api,
  sessionId,
  routeField,
  setEdit,
  setUndoable,
  setChain,
  setHistoryNote,
  refreshSession,
  setPendingDesign,
}: {
  api: InspaApi;
  sessionId: string | null;
  routeField: () => { route?: string };
  setEdit: Dispatch<SetStateAction<EditState>>;
  setUndoable: (on: boolean) => void;
  setChain: Dispatch<SetStateAction<string[]>>;
  setHistoryNote: (note: HistoryNote | null) => void;
  refreshSession: () => Promise<void>;
  setPendingDesign: (groups: PendingGroup[]) => void;
}) {
  const [tailwind, setTailwind] = useState<TailwindInfo | null>(null);
  useEffect(() => {
    if (!api.getTailwind) return;
    let live = true;
    api.getTailwind().then(
      (t) => live && setTailwind(t),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api]);

  /**
   * Tailwind (#732): the pending groups as class edits. `done`: written (one step); `failed`: the
   * error is shown and the changes are pending again; `skip`: not for here (a move); `{ agent }`:
   * why the agent should do it instead.
   */
  const applyTailwind = async (groups: PendingGroup[], componentKey: string | false): Promise<"done" | "failed" | "skip" | { agent: string }> => {
    if (groups.some((g) => g.move)) return "skip";
    const items: TailwindEditRequest["items"] = [];
    for (const g of groups) {
      if (!g.changes.length) continue;
      // A component instance's classes live in the component: only the component scope edits them.
      if (g.usage && componentKey !== g.key) return { agent: `<${g.component || g.tag}> is a component instance, and its classes are shared by every use.` };
      items.push({
        src: g.src,
        changes: g.changes.map((c) => ({ prop: c.prop, value: c.value, ...(c.token ? { token: c.token } : {}), ...(c.state ? { state: c.state } : {}) })),
      });
    }
    if (!items.length || !api.tailwindEdit) return "skip";
    setEdit({ kind: "pending", progress: "Writing Tailwind classes…" });
    try {
      const res = await api.tailwindEdit({ items, ...routeField() });
      setEdit({ kind: "done", summary: res.message, files: res.files, diffs: parseDiffs(res.diffs) });
      setUndoable(res.files.length > 0 && !!api.undo);
      if (res.files.length) {
        setChain((c) => [...c, res.message]);
        setHistoryNote(null);
        void refreshSession();
      }
      recordRecent(
        sessionId,
        groups.flatMap((g) => g.changes),
      ); // Recent tokens (#392)
      return "done";
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const reason = err instanceof ApiError ? err.reason : undefined;
      if (tailwindNeedsAgent(reason)) {
        setEdit({ kind: "idle" });
        return { agent: message };
      }
      if (reason === "unchanged") {
        setEdit({ kind: "idle" });
        return "done";
      }
      setEdit({ kind: "error", message: `Couldn't write the Tailwind classes: ${message}`, ...(reason ? { reason } : {}) });
      // #1754: a change whose element's location no longer holds is not kept for that location.
      if (reason !== STALE_SOURCE) setPendingDesign(groups);
      return "failed";
    }
  };

  return { tailwind, applyTailwind };
}
