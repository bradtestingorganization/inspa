import { ApiError, readJson, type Http } from "../api/http.js";
import type { ExploreDesignSystemSummary } from "./ExploreProject.js";

/** The daemon's explore route (#448): `GET /api/explore` → `{ designSystem }`, read-only. */
export const EXPLORE_API_PATH = "/api/explore";

/**
 * What an explore project starts from, as the daemon answers it (`exploreDesignSystem` in `@inspa/core`, #448):
 * the repo's components and tokens, or `source: "starter"` with the inspa starter kit. Feeds the
 * `ExploreProject` card as is.
 */
export interface ExploreDesignSystemInfo extends ExploreDesignSystemSummary {
  /** Set when `source` is `"starter"`: the launcher's starter id (`"kit"`). */
  starterKit?: string;
  components: ReadonlyArray<{ name: string; file: string; line: number }>;
  tokens: ReadonlyArray<{ name: string; value: string; file: string }>;
}

export interface ExploreApi {
  /** The design system an explore project starts from. Writes nothing in the project. */
  exploreDesignSystem(): Promise<ExploreDesignSystemInfo>;
}

const str = (v: unknown): v is string => typeof v === "string";
const rec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The answer's `designSystem`, keeping only well-formed entries; anything else is a 500 ApiError. */
function parseDesignSystem(v: unknown): ExploreDesignSystemInfo {
  if (!rec(v) || (v.source !== "repo" && v.source !== "starter")) throw new ApiError("The explore answer has no design system", 500);
  const components = (Array.isArray(v.components) ? v.components : [])
    .filter(rec)
    .filter((c) => str(c.name) && str(c.file))
    .map((c) => ({ name: c.name as string, file: c.file as string, line: typeof c.line === "number" ? c.line : 1 }));
  const tokens = (Array.isArray(v.tokens) ? v.tokens : [])
    .filter(rec)
    .filter((t) => str(t.name) && str(t.value) && str(t.file))
    .map((t) => ({ name: t.name as string, value: t.value as string, file: t.file as string }));
  return { source: v.source, ...(str(v.starterKit) ? { starterKit: v.starterKit } : {}), components, tokens };
}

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
      return parseDesignSystem(body.designSystem);
    },
  };
}
