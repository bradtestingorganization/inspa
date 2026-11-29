import type { DrawnMark } from "@inspa/editor";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import { type AgentFailureState, describeAgentFailure, failureReportOf, NO_CHANGE_FAILURE, streamErrorKind } from "../AgentFailure.js";
import { ApiError, describeEvent, type EditRequest, type InspaApi, parseDiffs, parseFindings, type ShotView } from "../api.js";
import { type DroppedAsset, uploadRequest } from "../assets.js";
import { groupKey } from "../design.js";
import { parseGroupResults } from "../editGroups.js";
import type { HistoryNote } from "../History.js";
import { type PromptImage, requestImages } from "../images.js";
import {
  type A11yFacts,
  type EditSelection,
  type MatchingResult,
  type MultiEditSelection,
  PROTOCOL_VERSION,
  type Selection,
  type UiToOverlayMessage,
} from "../protocol.js";
import { eventAction, type ThreadAction, type ThreadEntry, type ThreadSelection } from "../threadModel.js";
import type { ApprovedPlan } from "../variantsApi.js";
import type { EditState, RunEdit } from "./types.js";
import type { SignInGate } from "./useSignInGate.js";

/**
 * Run one agent edit and show its outcome (and in the thread). Moved out of App.tsx (#558) with
 * no behaviour change. It holds no React state of its own: `runEdit` closes over this render's
 * selection, thread and setters, as it did when it was declared in Editor's body.
 */
export function useRunEdit({
  api,
  signInGate,
  agentFailure,
  setEdit,
  editingRef,
  setRunningSel,
  a11yTimers,
  selectionRef,
  setEditA11y,
  a11yBase,
  historyAt,
  localIds,
  dispatchThread,
  multiOn,
  matching,
  multi,
  chain,
  routeField,
  viewField,
  refreshThread,
  setAnchor,
  send,
  setUndoable,
  setChain,
  setHistoryNote,
  refreshSession,
}: {
  api: InspaApi;
  signInGate: SignInGate;
  agentFailure: AgentFailureState<Pick<ThreadEntry, "selection" | "prompt" | "images">>;
  setEdit: Dispatch<SetStateAction<EditState>>;
  /** True while an agent edit runs. */
  editingRef: MutableRefObject<boolean>;
  /** The selection of the edit runEdit is running (null otherwise). */
  setRunningSel: (sel: ThreadSelection | null) => void;
  /** The contrast guardrail's re-reads once hot reload has landed (#281). */
  a11yTimers: MutableRefObject<Array<ReturnType<typeof setTimeout>>>;
  selectionRef: MutableRefObject<Selection | null>;
  setEditA11y: (facts: A11yFacts | undefined) => void;
  /** Each element's facts before the edit, by group key. */
  a11yBase: MutableRefObject<Map<string, A11yFacts>>;
  /** The composer's place in the prompt history (Up/Down); a send resets it. */
  historyAt: MutableRefObject<number | null>;
  /** The counter behind a thread entry's local id until the server names it. */
  localIds: MutableRefObject<number>;
  dispatchThread: (action: ThreadAction) => void;
  multiOn: boolean;
  matching: MatchingResult | null;
  multi: Selection[];
  chain: string[];
  routeField: () => { route?: string };
  viewField: () => { view?: ShotView };
  refreshThread: () => Promise<void>;
  setAnchor: (src: string | undefined) => void;
  send: (msg: UiToOverlayMessage) => void;
  setUndoable: (on: boolean) => void;
  setChain: Dispatch<SetStateAction<string[]>>;
  setHistoryNote: (note: HistoryNote | null) => void;
  refreshSession: (withChain?: boolean) => Promise<void>;
}): { runEdit: RunEdit } {
  const runEdit = async (
    editSel: MultiEditSelection | ThreadSelection,
    text: string,
    replaces?: string,
    images: PromptImage[] = [],
    asset?: DroppedAsset,
    token?: EditRequest["token"],
    /** Add variant (#455): receives the agent's summary or the error message. */
    out?: { message?: string },
    /** Draw on the page (#734): the marks drawn over the screen. */
    marks?: DrawnMark[],
    /** Plan first (#736): the approved plan this edit carries out. */
    plan?: ApprovedPlan,
    /**
     * Gets the reason of a failure (#1754: `stale-source`). `onFail` puts back what the caller cleared as the
     * edit started (the composer's text, the pending changes): it runs with the failure's own state updates,
     * so the error never renders without them (#584).
     */
    failure?: { reason?: string; onFail?: () => void },
  ): Promise<boolean> => {
    const signedOut = signInGate.pending() ? await signInGate.check() : null;
    if (signedOut) {
      // Not sent: the banner (#1509) names the fix, and its "Check again" runs this same edit.
      agentFailure.report(signedOut, { selection: editSel, prompt: text, images });
      failure?.onFail?.();
      setEdit({ kind: "error", message: signedOut.title, reason: "signed-out", ...(signedOut.fix ? { hint: signedOut.fix } : {}) });
      if (out) out.message = signedOut.title;
      return false;
    }
    setEdit({ kind: "pending" });
    editingRef.current = true;
    setRunningSel(editSel);
    for (const t of a11yTimers.current) clearTimeout(t);
    a11yTimers.current = [];
    {
      const sel = selectionRef.current;
      setEditA11y(sel ? a11yBase.current.get(groupKey(sel)) : undefined);
    }
    historyAt.current = null;
    let failKind: string | undefined;
    let tid = `local-${++localIds.current}`;
    dispatchThread({
      type: "start",
      id: tid,
      prompt: text,
      selection: editSel,
      ...(replaces ? { replaces } : {}),
      ...(images.length ? { images } : {}),
    });
    try {
      const res = await api.edit(
        {
          // Select matching (#445): the History step names how many elements it covered.
          selection: (multiOn && matching ? { ...editSel, count: multi.length } : editSel) as EditSelection,
          prompt: text,
          ...(chain.length ? {} : { fresh: true }),
          ...(replaces ? { replaces } : {}),
          ...(images.length ? { images: requestImages(images) } : {}),
          ...(asset ? { asset: uploadRequest(asset) } : {}),
          ...(token ? { token } : {}),
          ...(marks?.length ? { marks } : {}),
          ...(plan ? { plan } : {}),
          ...routeField(),
          ...viewField(),
        },
        {
          onEvent: (ev) => {
            const action = eventAction(tid, ev, describeEvent);
            failKind = streamErrorKind(ev) ?? failKind;
            if (action) dispatchThread(action);
            if (action?.type === "assign") tid = action.serverId;
            const progress = describeEvent(ev);
            if (progress) setEdit((cur) => (cur.kind === "pending" ? { kind: "pending", progress } : cur));
          },
        },
      );
      const findings = parseFindings(res.findings);
      const files = Array.isArray(res.files) ? res.files.filter((f): f is string => typeof f === "string") : [];
      if (typeof res.thread === "string" && res.thread !== tid) {
        dispatchThread({ type: "assign", id: tid, serverId: res.thread });
        tid = res.thread;
      }
      // Parallel multi-select (#1367): what each file's call did; a failed one makes the result partial.
      const groups = parseGroupResults(res.groups);
      dispatchThread({
        type: "done",
        id: tid,
        ...(typeof res.message === "string" ? { summary: res.message } : {}),
        ...(typeof res.headline === "string" ? { headline: res.headline } : {}),
        files,
        diffs: parseDiffs(res.diffs),
        ...(findings ? { findings } : {}),
        ...(typeof res.durationMs === "number" ? { durationMs: res.durationMs } : {}),
        ...(groups ? { groups } : {}),
      });
      void refreshThread();
      if (out && typeof res.message === "string") out.message = res.message;
      setEdit({
        kind: "done",
        ...(typeof res.message === "string" ? { summary: res.message } : {}),
        files,
        diffs: parseDiffs(res.diffs),
        ...(findings ? { findings } : {}),
        ...(typeof res.durationMs === "number" ? { durationMs: res.durationMs } : {}),
      });
      setAnchor(editSel.src);
      // Contrast guardrail (#281): read the edited element's facts again once hot reload has landed
      // (up to 15s: a busy machine can take several seconds to hot-reload).
      if (files.length) {
        a11yTimers.current = [300, 1000, 2500, 5000, 9000, 15000].map((ms) =>
          setTimeout(() => send({ type: "inspa:get-a11y", version: PROTOCOL_VERSION }), ms),
        );
      }
      setUndoable(files.length > 0 && !!api.undo);
      // #1509: a successful edit clears the failed mark and the banner; one that changed nothing is a failure too.
      if (files.length) agentFailure.clear();
      else agentFailure.report(NO_CHANGE_FAILURE, { selection: editSel, prompt: text, images });
      if (files.length) setChain((c) => [...c, text]);
      if (files.length) {
        setHistoryNote(null);
        void refreshSession();
      }
      setRunningSel(null);
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const reason = err instanceof ApiError ? err.reason : undefined;
      const hint = err instanceof ApiError ? err.hint : undefined;
      if (failure && reason) failure.reason = reason;
      failure?.onFail?.();
      dispatchThread({ type: "failed", id: tid, message, ...(reason ? { reason } : {}) });
      void refreshThread();
      agentFailure.report(describeAgentFailure(failureReportOf(err, failKind)), { selection: editSel, prompt: text, images });
      setEdit({ kind: "error", message, ...(reason ? { reason } : {}), ...(hint ? { hint } : {}) });
      if (out) out.message = message;
      setRunningSel(null);
      return false;
    }
  };
  return { runEdit };
}
