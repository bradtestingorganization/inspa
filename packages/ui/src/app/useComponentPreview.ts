import { type Dispatch, type MutableRefObject, type SetStateAction, useState } from "react";
import { ApiError } from "../api.js";
import type { PreviewState } from "../ComponentPreview.js";
import type { HistoryNote } from "../History.js";
import { targetComponents } from "../multiScope.js";
import type { EditScope, EditSelection, MultiEditSelection, Selection } from "../protocol.js";
import type { VariantsClient } from "../variantsApi.js";
import type { EditState } from "./types.js";

/**
 * Component scope (#260): run the edit in a scratch worktree, then Keep (one step) or Discard.
 * Several elements (#1368): the preview covers every selected component and the usages of each.
 * Moved out of App.tsx (#558) with no behaviour change.
 */
export function useComponentPreview({
  variantsClient,
  multiOn,
  multiByComponent,
  target,
  scope,
  shared,
  optionCount,
  canSubmit,
  pending,
  prompt,
  appHref,
  setPrompt,
  setEdit,
  setUndoable,
  setUndoNote,
  setChain,
  setHistoryNote,
  refreshSession,
}: {
  variantsClient: VariantsClient;
  multiOn: boolean;
  /** Several elements with "Their components" chosen. */
  multiByComponent: boolean;
  target: EditSelection | MultiEditSelection | null;
  scope: EditScope;
  /** The selection when it is a shared component (it has a call site), else null. */
  shared: Selection | null;
  optionCount: number;
  canSubmit: boolean;
  /** An edit is running. */
  pending: boolean;
  prompt: string;
  /** `location.href` of the app on the canvas (from the overlay), for the preview's usage close-ups. */
  appHref: MutableRefObject<string | null>;
  setPrompt: (text: string) => void;
  setEdit: Dispatch<SetStateAction<EditState>>;
  setUndoable: (on: boolean) => void;
  setUndoNote: (note: string | null) => void;
  setChain: Dispatch<SetStateAction<string[]>>;
  setHistoryNote: (note: HistoryNote | null) => void;
  refreshSession: () => Promise<void>;
}) {
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const previewNames = multiOn
    ? multiByComponent && target
      ? targetComponents(target)
      : []
    : scope === "component" && shared?.usage
      ? [shared.component]
      : [];
  const previewLabel = previewNames.map((n) => `<${n}>`).join(", ");
  const canPreview = !!variantsClient.previewComponent && previewNames.length > 0 && optionCount === 1 && canSubmit && !pending && !!target;
  const runPreview = async () => {
    if (!canPreview || !target) return;
    const text = prompt.trim();
    let pagePath: string | undefined;
    try {
      if (appHref.current) {
        const u = new URL(appHref.current);
        pagePath = `${u.pathname}${u.search}`;
      }
    } catch {
      pagePath = undefined;
    }
    setUndoable(false);
    setUndoNote(null);
    setPreview({ kind: "pending", component: previewNames[0]!, ...(previewNames.length > 1 ? { components: previewNames } : {}), prompt: text });
    setEdit({ kind: "pending", progress: `Previewing the ${previewLabel} change across ${previewNames.length > 1 ? "their" : "its"} usages…` });
    try {
      const p = await variantsClient.previewComponent!({ prompt: text, selection: target, ...(pagePath ? { pagePath } : {}) });
      setPreview({ kind: "ready", preview: p });
      setEdit({ kind: "idle" });
    } catch (err) {
      setPreview(null);
      setEdit({ kind: "error", message: `Couldn't preview the change: ${err instanceof Error ? err.message : String(err)}` });
    }
  };
  const keepPreview = async () => {
    if (preview?.kind !== "ready" || preview.busy || !variantsClient.keepPreview) return;
    const p = preview.preview;
    setPreview({ kind: "ready", preview: p, busy: "keep" });
    try {
      const res = await variantsClient.keepPreview();
      setPreview(null);
      setPrompt("");
      setEdit({ kind: "done", summary: res.step.summary ?? p.summary ?? "Kept the component change", files: p.changedFiles, diffs: p.diffs });
      setChain((c) => [...c, p.prompt]);
      setHistoryNote(null);
      void refreshSession();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const reason = err instanceof ApiError ? err.reason : undefined;
      const files = err instanceof ApiError ? err.files : undefined;
      setPreview({ kind: "ready", preview: p, error: { message, ...(files?.length ? { files } : {}), conflict: reason === "conflict" } });
    }
  };
  const discardPreview = async () => {
    if (preview?.kind !== "ready" || preview.busy) return;
    setPreview({ kind: "ready", preview: preview.preview, busy: "discard" });
    try {
      await variantsClient.discardPreview?.();
      setPreview(null);
    } catch (err) {
      setPreview({ kind: "ready", preview: preview.preview, error: { message: `Couldn't discard: ${err instanceof Error ? err.message : String(err)}` } });
    }
  };
  /** The composer's "Preview across usages" button shows (it is enabled when `canPreview`). */
  const showButton = !!variantsClient.previewComponent && previewNames.length > 0 && optionCount === 1;
  return { preview, canPreview, showButton, runPreview, keepPreview, discardPreview };
}
