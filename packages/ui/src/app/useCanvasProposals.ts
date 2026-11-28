import { type MutableRefObject, useCallback, useEffect, useMemo, useState } from "react";
import type { InspaApi, ProposalInfo } from "../api.js";
import type { MultiEditSelection } from "../protocol.js";
import { addToScratch } from "../canvasGroupsModel.js";
import { boundsOf, SCREEN_GAP, type WorkspaceDoc } from "../canvasModel.js";
import { type ProposalActions, proposalPrompt } from "../CanvasProposals.js";
import { addProposal, PROPOSAL_SIZE, pruneProposals, withScratch } from "../scratchModel.js";

/** `doc` with a sheet in Scratch for `name`, to the right of the screens (or the Scratch section, when there is one). */
export function withProposalSheet(doc: WorkspaceDoc, name: string): WorkspaceDoc {
  const items = doc.scratch ?? [];
  if (items.some((i) => i.kind === "proposal" && i.name === name)) return doc;
  const b = boundsOf(doc.screens);
  const at = b ? { x: b.x + b.w + SCREEN_GAP + PROPOSAL_SIZE.w / 2, y: b.y + PROPOSAL_SIZE.h / 2 } : { x: PROPOSAL_SIZE.w / 2, y: PROPOSAL_SIZE.h / 2 };
  const added = addProposal(items, at, name);
  return addToScratch(withScratch(doc, added.items), added.id);
}

/** The layout kept in step with the proposals on disk: a sheet for each, none for one that is gone. */
export function syncProposalSheets(doc: WorkspaceDoc, proposals: readonly Pick<ProposalInfo, "name">[]): WorkspaceDoc {
  const names = new Set(proposals.map((p) => p.name));
  const kept = pruneProposals(doc.scratch ?? [], names);
  let next = kept.length === (doc.scratch ?? []).length ? doc : withScratch(doc, kept);
  for (const p of proposals) next = withProposalSheet(next, p.name);
  return next;
}

/**
 * Component proposals on the canvas home (Ink's Scratch rule): the list from the server, their sheets
 * kept in the layout, and what a sheet's panel does (rename, discard, promote, prompt the proposal).
 * Each action is one session step on the server, so the session and the frames are refreshed after it.
 */
export function useCanvasProposals({
  api,
  doc,
  docRef,
  change,
  onChanged,
}: {
  api: InspaApi;
  doc: WorkspaceDoc | null;
  docRef: MutableRefObject<WorkspaceDoc | null>;
  change: (doc: WorkspaceDoc) => void;
  /** A step landed (frames reload, the session is read again). */
  onChanged: () => void;
}) {
  const [proposals, setProposals] = useState<ProposalInfo[] | null>(null);
  const refresh = useCallback(async () => {
    if (!api.listProposals) return;
    try {
      setProposals(await api.listProposals());
    } catch {
      /* the list stays as it was */
    }
  }, [api]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  // Sheets follow the files: one made in an editor (or another tab) shows up, a discarded or undone one goes.
  const loaded = !!doc;
  useEffect(() => {
    const cur = docRef.current;
    if (!proposals || !cur) return;
    const next = syncProposalSheets(cur, proposals);
    if (next !== cur) change(next);
  }, [proposals, loaded, docRef, change]);

  const actions = useMemo<ProposalActions | undefined>(() => {
    if (!api.listProposals) return undefined;
    const landed = async () => {
      await refresh();
      onChanged();
    };
    return {
      rename: async (name, to) => {
        await api.renameProposal!({ name, to });
        // The sheet keeps its place under its new name.
        const cur = docRef.current;
        if (cur) change(withScratch(cur, (cur.scratch ?? []).map((i) => (i.kind === "proposal" && i.name === name ? { ...i, name: to } : i))));
        await landed();
      },
      discard: async (name) => {
        await api.discardProposal!(name);
        await landed();
      },
      matches: (name) => api.proposalMatches!(name),
      promote: async (name, also) => {
        await api.promoteProposal!({ name, also });
        await landed();
      },
      prompt: async (name, text) => {
        const p = (proposals ?? []).find((x) => x.name === name);
        if (!p?.rootSrc) throw new Error(`${name} has no element to edit yet.`);
        const selection = { src: p.rootSrc, source: null, component: name, tag: p.tag, props: {} } as unknown as MultiEditSelection;
        const res = await api.edit({ selection, prompt: proposalPrompt(p, text) });
        if (res.ok === false) throw new Error(typeof res.message === "string" && res.message ? res.message : "The agent couldn't change the proposal.");
        await landed();
      },
    };
  }, [api, proposals, refresh, onChanged, change, docRef]);

  return { proposals, refresh, actions };
}
