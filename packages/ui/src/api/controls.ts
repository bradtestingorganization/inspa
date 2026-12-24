// Designer controls (Ink v8, ui-revamp §12.7): the House rules (`/api/rules`) and the agent's scope, locks and
// ask-first (`/api/controls`).
import type { Http } from "./http.js";

export type AgentScope = "element" | "component" | "screen";

/** `GET /api/controls`: what the designer lets the agent change. Locks are `file:line`. */
export interface AgentControlsInfo {
  scope: AgentScope;
  locks: string[];
  askFirst: boolean;
}

export type AgentControlsPatch = Partial<Pick<AgentControlsInfo, "scope" | "askFirst" | "locks">> & { lock?: string; unlock?: string };

/** `GET /api/rules`: the House rules in `.inspa/rules.md`. */
export interface HouseRulesInfo {
  file: string;
  text: string;
  truncated: boolean;
  allow: string[];
}

export interface ControlsApi {
  getControls?(): Promise<AgentControlsInfo>;
  saveControls?(patch: AgentControlsPatch): Promise<AgentControlsInfo>;
  getRules?(): Promise<HouseRulesInfo>;
  saveRules?(text: string): Promise<HouseRulesInfo>;
}

export function controlsApi({ call }: Http): ControlsApi {
  const put = <T>(path: string, body: unknown) => call<T>(path, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return {
    getControls: () => call<AgentControlsInfo>("/api/controls"),
    saveControls: (patch) => put<AgentControlsInfo>("/api/controls", patch),
    getRules: () => call<HouseRulesInfo>("/api/rules"),
    saveRules: (text) => put<HouseRulesInfo>("/api/rules", { text }),
  };
}

/** `src/a.tsx:12:5` → `src/a.tsx:12`: the key a lock is kept under (the server's `lockKey`). */
export function lockKeyOf(src: string): string {
  const m = /^(.+?):(\d+)(?::\d+)?$/.exec(src.trim().replace(/\\/g, "/"));
  return m ? `${m[1]}:${Number(m[2])}` : src;
}

/** `GET /api/cloud` (Ink v8): the Inspa Cloud sign-in on this computer, for Share and the "you" avatar. */
export interface CloudInfo {
  signedIn: boolean;
  cloud?: string;
  user?: { name: string | null; email: string | null };
  workspaces?: Array<{ slug: string; name: string; role: string }>;
  /** The signed-in account's plan (#1062): absent until the server says. */
  plan?: "free" | "paid";
  error?: string;
}

export interface CloudApi {
  getCloud?(fresh?: boolean): Promise<CloudInfo>;
  /** Store a reference image for Scratch (Ink v8), base64 bytes in; its stored name out. */
  uploadScratchImage?(data: string): Promise<{ name: string }>;
}

export function cloudApi({ call, postJson }: Http): CloudApi {
  return {
    getCloud: (fresh) => call<CloudInfo>(fresh ? "/api/cloud?fresh=1" : "/api/cloud"),
    uploadScratchImage: (data) => postJson<{ name: string }>("/api/scratch/images", { data }),
  };
}
