/**
 * The host side of the new editor's Share link (FR-17, #586): `commands.shareSupport` and `commands.publishSnapshot`
 * over the daemon's `/api/share/snapshot` (protocol `share.snapshot.support` / `share.snapshot.publish`, cli
 * `share-snapshot-api.ts`). It turns the route's replies into the editor's words: the one-time public notice is the
 * route's (remembered per project in `.inspa/share.json`), and a snapshot published while Pages is off comes back
 * with its link still to come and a plain note, never the route's commit or branch.
 */
import type {
  EditorCommands,
  ShareSupport,
  SnapshotRequest,
  SnapshotResult,
} from "@inspa/editor";
import { createHttp } from "../api/http.js";

const PATH = "/api/share/snapshot";

/** Why a snapshot can't be published, in a designer's words (the route's own messages carry git words). */
const WHY: Record<string, string> = {
  "no-remote":
    "This project isn't on GitHub yet, so there is no Pages site to publish to.",
  "not-github": "Snapshot links need the project on GitHub.",
  "private-free": "GitHub Pages needs a paid plan for a private project.",
  "other-source":
    "This project's GitHub Pages site is already used for something else.",
  "lookup-failed": "GitHub couldn't be reached to check this project.",
};

interface SupportReply {
  support:
    | { ok: true; siteUrl: string }
    | { ok: false; reason: string; message: string; canPublish?: boolean };
  publicAcknowledged: boolean;
  publicNotice: string;
}

type PublishReply =
  | {
      ok: true;
      url: string | null;
      pagesSetup?: { message: string; url: string | null };
    }
  | {
      ok: false;
      reason: "public-unacknowledged" | "unsupported" | "scan";
      message: string;
    };

/** What a snapshot published while Pages is off says until it is turned on. */
export const PAGES_OFF_NOTE =
  "The link works once GitHub Pages is turned on for this project.";

export function shareCommands(
  base = "",
  fetchImpl: typeof fetch = (...a) => fetch(...a),
): Pick<EditorCommands, "shareSupport" | "publishSnapshot"> {
  const http = createHttp(base, fetchImpl);
  let notice = "";
  return {
    shareSupport: async (): Promise<ShareSupport> => {
      const r = await http.call<SupportReply>(PATH);
      notice = r.publicNotice;
      const s = r.support;
      const snapshot = s.ok || s.canPublish === true;
      return {
        snapshot,
        ...(!s.ok && !snapshot ? { reason: WHY[s.reason] ?? s.message } : {}),
        noticeAccepted: r.publicAcknowledged,
        notice: r.publicNotice,
      };
    },
    publishSnapshot: async (req: SnapshotRequest): Promise<SnapshotResult> => {
      const r = await http.postJson<PublishReply>(PATH, {
        title: req.title,
        frames: req.frames,
        ...(req.drafts?.length ? { drafts: req.drafts } : {}),
        ...(req.acceptNotice ? { publicAcknowledged: true } : {}),
      });
      if (r.ok) {
        const url = r.url ?? r.pagesSetup?.url ?? null;
        return {
          ok: true,
          url,
          ...(r.pagesSetup ? { note: PAGES_OFF_NOTE } : {}),
        };
      }
      if (r.reason === "public-unacknowledged")
        return {
          ok: false,
          message: r.message,
          needsNotice: true,
          notice: notice || r.message,
        };
      return { ok: false, message: r.message };
    },
  };
}

/**
 * Share › Live link and Private link over `/api/cloud` (the computer's `inspa login`): the link is the workspace's
 * review page, where people comment for free. Signed out, it says how to sign in. There is no daemon route for a
 * Cloud-kept snapshot yet (engine), so Private opens the workspace.
 */
export function cloudShareCommands(api: {
  getCloud?: (
    fresh?: boolean,
  ) => Promise<{
    signedIn: boolean;
    cloud?: string;
    workspaces?: Array<{ slug: string }>;
  }>;
}): Pick<EditorCommands, "liveLink" | "privateLink"> {
  if (!api.getCloud) return {};
  const link = async () => {
    const info = await api.getCloud!();
    const slug = info.workspaces?.[0]?.slug;
    if (!info.signedIn)
      throw new Error(
        "Sign in to inspa Cloud first: run npx inspa login on this computer",
      );
    if (!info.cloud || !slug)
      throw new Error("Create a workspace in inspa Cloud to share a link");
    return `${info.cloud}/w/${encodeURIComponent(slug)}`;
  };
  return {
    liveLink: link,
    privateLink: () =>
      link().then((u) => void window.open(u, "_blank", "noopener")),
  };
}
