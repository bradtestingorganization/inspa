// Prototype screens (`/api/prototypes`).
import type { PrototypeDoc, PrototypePart } from "@inspa/protocol";
import type { EditRequest } from "./edit.js";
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
  /** Its steps and links (`prototype.json`). */
  doc?: PrototypeDoc;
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
  /** The prototype (its slug) the message keeps changing. */
  change?: string;
  /** One more version of this prototype (its slug). */
  slug?: string;
  /** The page it starts from. */
  over?: string;
  /** What was attached, and drawn over the pages. */
  images?: EditRequest["images"];
  marks?: EditRequest["marks"];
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
  /** Save its steps and links. */
  savePrototype?(slug: string, doc: PrototypeDoc): Promise<void>;
  /** Where each part would go in the app. */
  planPrototype?(slug: string): Promise<{ parts: PrototypePart[]; pretend: PrototypeDoc["pretend"]; byAgent: boolean }>;
  /** Turn it into the app's own code. */
  addPrototype?(slug: string, chat?: string): Promise<{ parts: PrototypePart[]; files: string[]; pages: { route: string; name: string }[] }>;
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
    async savePrototype(slug, doc) {
      await call(`/api/drafts/${slug}/prototype`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(doc) });
    },
    planPrototype: (slug) => call(`/api/drafts/${slug}/add`),
    addPrototype: (slug, chat) =>
      call(`/api/drafts/${slug}/add`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(chat ? { chat } : {}) }),
  };
}
