// Prototype screens (`/api/prototypes`).
import { ApiError, readJson, type Http } from "./http.js";

export interface PrototypeInfo {
  slug: string;
  file: string;
  route: string;
  /** Handoff (#437): where the page goes by default when it's promoted, and its route in the app. */
  promote?: { file: string; route: string };
  /** Its takes' letters, A first (#138); `picked` is the one `intent.md` says was picked (#838). */
  takes?: string[];
  picked?: string;
}

/** Handoff (#437): a prototype screen to promote to a real page file in the branch. */
export interface PrototypePromotion {
  slug: string;
  file: string;
  route: string;
}

/**
 * A sketch sent with Build (change list H3): its picture (PNG, or JPEG when big) as base64, and its closed shapes as
 * structured text, numbered as on the picture (`n`; `x`/`y`/`w`/`h` are % of the sketch).
 */
export interface NewScreenSketch {
  mediaType: "image/png" | "image/jpeg" | "image/webp";
  data: string;
  name?: string;
  blocks?: Array<{ n: number; label: string; x: number; y: number; w: number; h: number }>;
}

export interface NewPrototypeRequest {
  prompt: string;
  name?: string;
  /** The chat it is a message of. */
  chat?: string;
  sketch?: NewScreenSketch;
}

export interface PrototypesApi {
  /**
   * + New screen (#436): the agent writes `.inspa/prototypes/<slug>.tsx` from the description (and the sketch's
   * picture, when Build sent one); resolves with the prototype once it's written. `route` is the screen URL
   * (`/__inspa/proto/<slug>`).
   */
  newPrototype?(req: NewPrototypeRequest): Promise<PrototypeInfo>;
  /** Prototype screens in the project (#436). */
  listPrototypes?(): Promise<PrototypeInfo[]>;
  /** Pick a take of a screen draft (`POST /api/prototypes/pick`, #838); never removes the others. */
  pickPrototypeTake?(req: { slug: string; take: string }): Promise<void>;
}

export function prototypesApi({ base, fetchImpl, call }: Http): PrototypesApi {
  return {
    async newPrototype(req) {
      const res = await fetchImpl(base + "/api/prototypes", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(req),
      });
      const body = (await readJson(res)) as { ok?: boolean; error?: string; reason?: string; files?: string[]; prototype?: PrototypeInfo };
      if (!res.ok || body.ok === false || !body.prototype) {
        throw new ApiError(body.error ?? `${res.status} ${res.statusText}`.trim(), res.ok ? 500 : res.status, body.reason, body.files);
      }
      return body.prototype;
    },
    async listPrototypes() {
      const body = await call<{ prototypes?: PrototypeInfo[] }>("/api/prototypes");
      return Array.isArray(body.prototypes) ? body.prototypes : [];
    },
    async pickPrototypeTake(req) {
      await call("/api/prototypes/pick", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(req) });
    },
  };
}
