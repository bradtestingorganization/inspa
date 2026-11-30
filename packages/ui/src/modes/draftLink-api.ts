import { ApiError, readJson, type Http } from "../api/http.js";
import { BLANK_DRAFTS_API } from "./draftCodegen.js";

/**
 * Make it real for a blank draft (FR-19; master doc › Decisions › Words, Context, Wireframe kit; Terms › Make it
 * real: "link it to a repo and choose where it lands"). The client for the daemon's link route (#904,
 * `packages/cli/src/prototypes.ts`):
 *
 *   GET  /api/drafts/<name>/link        → { name, targets: [{ path, name, here }] }   the repo picker's list
 *   POST /api/drafts/<name>/link { to } → { ok, root, file, context, swapped, kept }   one session step
 *
 * Linking never converts or moves the canvas: the wireframe kit's parts become the repo's components and the draft's
 * own context moves into the repo's `inspa/context/`. A refusal rejects with the server's plain sentence.
 */

/** One project the draft can be linked to: this project first (`here`), then the projects this computer has opened. */
export interface DraftLinkTarget {
  /** The project's folder, absolute: what `link` sends back as `to`. */
  path: string;
  /** Its folder's name, what the picker shows. */
  name: string;
  here: boolean;
}

/** What linking did, in the words the chip says back. */
export interface DraftLinked {
  /** The project the draft is now linked to. */
  root: string;
  /** The draft's take in that project (`inspa/drafts/<name>/A.tsx`). */
  file: string;
  /** Wireframe parts now the project's components. */
  swapped: number;
  /** Wireframe parts the project has nothing like (they stay wireframe parts). */
  kept: number;
  /** Context files that moved into the project's `inspa/context/`. */
  context: number;
}

export interface DraftLinkApi {
  targets(name: string): Promise<DraftLinkTarget[]>;
  link(name: string, to: string): Promise<DraftLinked>;
}

/** The sentence a failure shows when the server gave none. */
export const DRAFT_LINK_UNREACHABLE = "The draft couldn't be linked: inspa isn't answering.";

const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const count = (v: unknown): number => (Array.isArray(v) ? v.length : 0);

export function draftLinkApi({ base, fetchImpl }: Pick<Http, "base" | "fetchImpl">): DraftLinkApi {
  const route = (name: string) => `${base}${BLANK_DRAFTS_API}${encodeURIComponent(name)}/link`;
  const send = async (url: string, init: RequestInit): Promise<Record<string, unknown>> => {
    let res: Response;
    try {
      res = await fetchImpl(url, init);
    } catch {
      throw new ApiError(DRAFT_LINK_UNREACHABLE, 0);
    }
    const body = (await readJson(res)) as Record<string, unknown>;
    if (res.ok && body.ok !== false) return body;
    const json = (res.headers.get("content-type") ?? "").includes("json");
    throw new ApiError(json && str(body.error) ? body.error : DRAFT_LINK_UNREACHABLE, res.status || 500, str(body.reason) ? body.reason : undefined);
  };
  return {
    async targets(name) {
      const body = await send(route(name), { headers: { accept: "application/json" } });
      const list = Array.isArray(body.targets) ? body.targets : [];
      return list.flatMap((t) => {
        const o = t as Record<string, unknown>;
        return str(o.path) && str(o.name) ? [{ path: o.path, name: o.name, here: o.here === true }] : [];
      });
    },
    async link(name, to) {
      const body = await send(route(name), {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ to }),
      });
      if (!str(body.root) || !str(body.file)) throw new ApiError(DRAFT_LINK_UNREACHABLE, 500);
      return { root: body.root, file: body.file, swapped: count(body.swapped), kept: count(body.kept), context: count(body.context) };
    },
  };
}
