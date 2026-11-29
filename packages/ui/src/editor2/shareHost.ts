/**
 * The host side of the new editor's Share link (FR-17, #586): `commands.shareSupport` and `commands.publishSnapshot`
 * over the daemon's `/api/share/snapshot` (protocol `share.snapshot.support` / `share.snapshot.publish`, cli
 * `share-snapshot-api.ts`). It turns the route's replies into the editor's words: the one-time public notice is the
 * route's (remembered per project in `.inspa/share.json`), and a snapshot published while Pages is off comes back
 * with its link still to come and a plain note, never the route's commit or branch.
 */
import type { EditorCommands, ShareSupport, SnapshotRequest, SnapshotResult } from "@inspa/editor";
import { createHttp } from "../api/http.js";

const PATH = "/api/share/snapshot";

interface SupportReply {
  support: { ok: true; siteUrl: string } | { ok: false; reason: string; message: string; canPublish?: boolean };
  publicAcknowledged: boolean;
  publicNotice: string;
}

type PublishReply =
  | { ok: true; url: string | null; pagesSetup?: { message: string; url: string | null } }
  | { ok: false; reason: "public-unacknowledged" | "unsupported" | "scan"; message: string };

/** What a snapshot published while Pages is off says until it is turned on. */
export const PAGES_OFF_NOTE = "The link works once GitHub Pages is turned on for this project.";

export function shareCommands(base = "", fetchImpl: typeof fetch = (...a) => fetch(...a)): Pick<EditorCommands, "shareSupport" | "publishSnapshot"> {
  const http = createHttp(base, fetchImpl);
  let notice = "";
  return {
    shareSupport: async (): Promise<ShareSupport> => {
      const r = await http.call<SupportReply>(PATH);
      notice = r.publicNotice;
      const s = r.support;
      const snapshot = s.ok || s.canPublish === true;
      return { snapshot, ...(!s.ok && !snapshot ? { reason: s.message } : {}), noticeAccepted: r.publicAcknowledged, notice: r.publicNotice };
    },
    publishSnapshot: async (req: SnapshotRequest): Promise<SnapshotResult> => {
      const r = await http.postJson<PublishReply>(PATH, {
        title: req.title,
        frames: req.frames,
        ...(req.acceptNotice ? { publicAcknowledged: true } : {}),
      });
      if (r.ok) {
        const url = r.url ?? r.pagesSetup?.url ?? null;
        return { ok: true, url, ...(r.pagesSetup ? { note: PAGES_OFF_NOTE } : {}) };
      }
      if (r.reason === "public-unacknowledged") return { ok: false, message: r.message, needsNotice: true, notice: notice || r.message };
      return { ok: false, message: r.message };
    },
  };
}
