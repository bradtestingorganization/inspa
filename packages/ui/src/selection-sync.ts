/**
 * MCP "read selection" (#591): share the designer's selection with the local Inspa server
 * (`PUT /api/selection`) so a coding agent's `get_selection` MCP tool knows which JSX element
 * "this" is. Debounced and fire-and-forget: failures (no server, a hosted viewer) are ignored.
 *
 * A location goes with the selection token the page made for it when it made one (a project
 * without the build plugin, #1422), and the selection with the text of each file the page's stamps
 * are true of (`revs`; the build plugin's modules say it too): the server holds the selection to
 * them, and answers an agent that the preview is behind once a file no longer has that text (#1586).
 * When the page moves on to a new text (a hot update it applied), it says so with
 * `inspa:selection-proof`, and the selection is shared again with the new proof.
 */
import { useEffect, useState } from "react";
import type { Selection, SelectionProofItem, SelectionProofMessage } from "./protocol.js";

export const SELECTION_SYNC_DELAY_MS = 150;

/** The body `PUT /api/selection` takes: null when nothing is selected. */
export interface SharedSelectionBody {
  src: string;
  component?: string;
  usage?: string;
  also: string[];
  page?: string;
  /** The text of each file the page's stamps are true of: `{ "src/A.tsx": "<hash>" }`. */
  revs?: Record<string, string>;
}

type Proof = Pick<SelectionProofItem, "rev" | "tokens">;

/** `location` as the page's selection token for it, when the page gave one with `proof`. */
function withToken(proof: Proof, location: string): string {
  const token = proof.tokens?.[location];
  return typeof token === "string" && token.startsWith(`${location}#`) ? token : location;
}

/** The page's latest proof for `sel`: from `inspa:selection-proof` when it is about the same locations, else the selection's own. */
function proofFor(sel: Selection, items: readonly SelectionProofItem[]): Proof {
  const later = items.find((item) => item.src === sel.src && (item.usage ?? "") === (sel.usage ?? ""));
  return later ?? sel;
}

/** `multi` is oldest first with the primary last (App's multi-select state). `proof`: the page's latest `inspa:selection-proof`. */
export function selectionBody(
  selection: Selection | null,
  multi: readonly Selection[] = [],
  page?: string | null,
  proof?: Pick<SelectionProofMessage, "element" | "extras"> | null,
): SharedSelectionBody | null {
  if (!selection?.src) return null;
  const items = proof ? [proof.element, ...proof.extras] : [];
  const revs: Record<string, string> = {};
  const take = (sel: Selection): Proof => {
    const found = proofFor(sel, items);
    for (const [file, rev] of Object.entries(found.rev ?? {})) if (typeof rev === "string") revs[file] = rev;
    return found;
  };
  const own = take(selection);
  const body: SharedSelectionBody = {
    src: withToken(own, selection.src),
    also: multi.filter((m) => !!m.src && m.src !== selection.src).map((m) => withToken(take(m), m.src)),
  };
  if (selection.component) body.component = selection.component;
  if (selection.usage) body.usage = withToken(own, selection.usage);
  if (page) body.page = page;
  if (Object.keys(revs).length) body.revs = revs;
  return body;
}

/** PUT the body; never throws. */
export function putSelection(body: SharedSelectionBody | null, fetchImpl: typeof fetch | undefined = globalThis.fetch): void {
  if (typeof fetchImpl !== "function") return;
  try {
    void fetchImpl("/api/selection", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => undefined);
  } catch {
    /* e.g. a relative URL outside a browser */
  }
}

/** The page's `inspa:selection-proof` (#1586), or null for any other message. */
export function proofMessage(data: unknown): SelectionProofMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const msg = data as Partial<SelectionProofMessage>;
  if (msg.type !== "inspa:selection-proof" || typeof msg.element?.src !== "string" || !Array.isArray(msg.extras)) return null;
  return msg as SelectionProofMessage;
}

/** Keep the server's copy of the selection in step with the UI (debounced). */
export function useSelectionSync(selection: Selection | null, multi: readonly Selection[], page?: string | null): void {
  // The page's later proof of the same selection; a new selection starts without one.
  const [proof, setProof] = useState<SelectionProofMessage | null>(null);
  useEffect(() => setProof(null), [selection]);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return;
    const onMessage = (event: MessageEvent) => {
      if (event.source === window) return;
      const msg = proofMessage(event.data);
      if (msg) setProof(msg);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);
  const body = selectionBody(selection, multi, page, proof);
  const key = JSON.stringify(body);
  useEffect(() => {
    const timer = setTimeout(() => putSelection(JSON.parse(key) as SharedSelectionBody | null), SELECTION_SYNC_DELAY_MS);
    return () => clearTimeout(timer);
  }, [key]);
}
