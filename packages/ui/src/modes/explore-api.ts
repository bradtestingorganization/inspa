import { exploreDesignSystemCommand } from "@inspa/protocol";
import { ApiError, readJson, type Http } from "../api/http.js";

/** The daemon's explore route (#448): `GET /api/explore` → `{ designSystem }`, read-only. */
export const EXPLORE_API_PATH = exploreDesignSystemCommand.path;

/**
 * What an explore project starts from, as the daemon answers it (`ExploreDesignSystemSchema` in `@inspa/protocol`,
 * built by `exploreDesignSystem` in `@inspa/core`, #448): the repo's components and tokens, or `source: "starter"`
 * with the inspa starter kit. Feeds the `ExploreProject` card as is.
 */
export type ExploreDesignSystemInfo = ReturnType<typeof exploreDesignSystemCommand.response.parse>["designSystem"];

export interface ExploreApi {
  /** The design system an explore project starts from. Writes nothing in the project. */
  exploreDesignSystem(): Promise<ExploreDesignSystemInfo>;
}

const str = (v: unknown): v is string => typeof v === "string";

/** The explore project's client (#448), built on the UI's shared `Http` like every feature client. */
export function exploreApi({ base, fetchImpl }: Pick<Http, "base" | "fetchImpl">): ExploreApi {
  return {
    async exploreDesignSystem() {
      const res = await fetchImpl(base + EXPLORE_API_PATH, { headers: { accept: "application/json" } });
      const body = (await readJson(res)) as Record<string, unknown>;
      if (!res.ok || body.ok === false) {
        throw new ApiError(
          str(body.error) ? body.error : `${res.status} ${res.statusText}`.trim(),
          res.ok ? 500 : res.status,
          str(body.reason) ? body.reason : undefined,
        );
      }
      const answer = exploreDesignSystemCommand.response.safeParse(body);
      if (!answer.success) throw new ApiError("The explore answer has no design system", 500);
      return answer.data.designSystem;
    },
  };
}
