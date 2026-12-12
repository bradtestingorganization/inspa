import { type ExploreDraftRecord, exploreDesignSystemCommand, listExploreDraftsCommand } from "@inspa/protocol";
import { ApiError, readJson, type Http } from "../api/http.js";

/** The daemon's explore route (#448): `GET /api/explore` → `{ designSystem }`, read-only. */
export const EXPLORE_API_PATH = exploreDesignSystemCommand.path;
/** The daemon's explore-drafts listing (#446, FR-19): `GET /api/explore-drafts` → `{ drafts }`, oldest first. */
export const EXPLORE_DRAFTS_API_PATH = listExploreDraftsCommand.path;

/**
 * What an explore project starts from, as the daemon answers it (`ExploreDesignSystemSchema` in `@inspa/protocol`,
 * built by `exploreDesignSystem` in `@inspa/core`, #448): the repo's components and tokens, or `source: "starter"`
 * with the inspa starter kit. Feeds the `ExploreProject` card as is.
 */
export type ExploreDesignSystemInfo = ReturnType<typeof exploreDesignSystemCommand.response.parse>["designSystem"];

export interface ExploreApi {
  /** The design system an explore project starts from. Writes nothing in the project. */
  exploreDesignSystem(): Promise<ExploreDesignSystemInfo>;
  /** The design's explore drafts, oldest first, rejected options among them (`draftFrames.ts` makes them frames). */
  listExploreDrafts(): Promise<ExploreDraftRecord[]>;
  /**
   * DX-12: every session's explore drafts (`?sessions=all`), each tagged with the session whose explore ref keeps it,
   * the most recently changed session first, and the current session's id. Thrown-away drafts are left out.
   */
  listAllExploreDrafts(): Promise<{ session: string | null; drafts: SessionExploreDraft[] }>;
  /**
   * The app page an explore draft's first take renders at (`pages` in `GET /api/explore-drafts/<id>/render`, a
   * root-relative harness path), or null when it has none. Rendering copies the draft into a git-ignored folder only.
   */
  exploreDraftPage(id: string, session?: string): Promise<string | null>;
}

/** An explore draft with the session whose explore ref keeps it (DX-12); none means the current session. */
export type SessionExploreDraft = ExploreDraftRecord & { session?: string };

const str = (v: unknown): v is string => typeof v === "string";

/** The explore project's client (#448), built on the UI's shared `Http` like every feature client. */
export function exploreApi({ base, fetchImpl }: Pick<Http, "base" | "fetchImpl">): ExploreApi {
  const get = async (route: string): Promise<Record<string, unknown>> => {
    const res = await fetchImpl(base + route, { headers: { accept: "application/json" } });
    const body = (await readJson(res)) as Record<string, unknown>;
    if (!res.ok || body.ok === false) {
      throw new ApiError(
        str(body.error) ? body.error : `${res.status} ${res.statusText}`.trim(),
        res.ok ? 500 : res.status,
        str(body.reason) ? body.reason : undefined,
      );
    }
    return body;
  };
  return {
    async exploreDesignSystem() {
      const answer = exploreDesignSystemCommand.response.safeParse(await get(EXPLORE_API_PATH));
      if (!answer.success) throw new ApiError("The explore answer has no design system", 500);
      return answer.data.designSystem;
    },
    async listExploreDrafts() {
      const answer = listExploreDraftsCommand.response.safeParse(await get(EXPLORE_DRAFTS_API_PATH));
      if (!answer.success) throw new ApiError("The explore drafts answer has no drafts", 500);
      return answer.data.drafts;
    },
    async listAllExploreDrafts() {
      const answer = listExploreDraftsCommand.response.safeParse(await get(`${EXPLORE_DRAFTS_API_PATH}?sessions=all`));
      if (!answer.success) throw new ApiError("The explore drafts answer has no drafts", 500);
      return { session: answer.data.session ?? null, drafts: answer.data.drafts };
    },
    async exploreDraftPage(id, session) {
      const q = session ? `?${new URLSearchParams({ session })}` : "";
      const body = await get(`${EXPLORE_DRAFTS_API_PATH}/${encodeURIComponent(id)}/render${q}`);
      const pages = body.pages && typeof body.pages === "object" ? (body.pages as Record<string, unknown>) : {};
      const takes = Array.isArray(body.takes) ? body.takes.filter(str) : [];
      for (const take of [...takes, ...Object.keys(pages)]) {
        const page = pages[take];
        if (str(page) && page.startsWith("/")) return page;
      }
      return null;
    },
  };
}
