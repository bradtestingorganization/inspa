// First-run status and the app URL: `GET /api/setup`, `GET /api/config`.
import { AgentSignInResultSchema, type AgentSignInResult, type SetupInfo as ProtocolSetupInfo } from "@inspa/protocol";
import { ApiError, type Http } from "./http.js";

export interface InspaConfig {
  appUrl: string;
  /** The project's name, for the breadcrumb (Ink v8). */
  project?: string;
  /** A draft's own name from Home (#1258): the header shows it in place of `project`. */
  draftName?: string;
  /** The project's folder on this computer, when the server says (the launcher's recent projects go by it, #1087). */
  root?: string;
  /** The app's framework as the server names it (`Vite + React`), when it says (#146: the Design tab's Project rows). */
  framework?: string;
  /** How the app is styled (`Tailwind v4`, `CSS Modules`, `Plain CSS`), when the server says (#146). */
  styling?: string;
}

/**
 * `GET /api/setup` (#184): first-run status, read fresh on every request (#1453). The fields the UI reads of
 * `SetupInfo` in @inspa/protocol (the CLI's `SetupInfo`); `install` is the agent-install flow's, not the banner's.
 */
export type SetupInfo = Pick<ProtocolSetupInfo, "agent" | "signIn" | "browser">;

/**
 * Banner lines for a setup status: what the designer must know now. Empty when all is well.
 * Sign-in is not one of them (#1453): it is asked at the first prompt that needs the agent
 * (../app/useSignInGate.ts), so opening Inspa signed out shows nothing about it.
 */
export function setupNotices(info: SetupInfo): Array<{ kind: "warn" | "info"; text: string; fix?: string }> {
  const out: Array<{ kind: "warn" | "info"; text: string; fix?: string }> = [];
  if (info.browser.state === "downloading") out.push({ kind: "info", text: info.browser.message });
  if (info.browser.state === "unavailable") {
    out.push({ kind: "info", text: `Handoffs will skip screenshots: ${info.browser.reason}.` });
  }
  return out;
}

export interface SetupApi {
  /** First-run status: agent sign-in and the screenshot browser (`GET /api/setup`, #184). */
  getSetup?(): Promise<SetupInfo>;
  /**
   * Sign the agent in (#1442, `POST /api/agents/:agent/sign-in`): the daemon runs the agent's own login, or hands it
   * `apiKey` to store; resolves with the sign-in status once the login ended. Never keep the key after this call.
   */
  signInAgent?(agent: string, apiKey?: string): Promise<AgentSignInResult>;
  getConfig(): Promise<InspaConfig>;
}

export function setupApi({ call, postJson }: Http): SetupApi {
  return {
    async signInAgent(agent, apiKey) {
      const body = await postJson<{ signedIn?: unknown; message?: unknown; fix?: unknown }>(
        `/api/agents/${encodeURIComponent(agent)}/sign-in`,
        apiKey ? { apiKey } : {},
      );
      const parsed = AgentSignInResultSchema.safeParse(body);
      if (parsed.success) return parsed.data;
      // An older or odd server: read what is there, as before the schema, rather than fail the sign-in.
      return {
        signedIn: body.signedIn === true,
        message: typeof body.message === "string" ? body.message : "",
        ...(typeof body.fix === "string" ? { fix: body.fix } : {}),
      };
    },
    async getSetup() {
      const body = await call<Partial<SetupInfo>>("/api/setup");
      const signIn = body.signIn && typeof body.signIn === "object" ? body.signIn : null;
      const browser = body.browser && typeof body.browser === "object" ? body.browser : { state: "unknown" as const };
      return { agent: typeof body.agent === "string" ? body.agent : "", signIn, browser };
    },
    async getConfig() {
      const cfg = await call<Partial<InspaConfig>>("/api/config");
      if (typeof cfg.appUrl !== "string" || !cfg.appUrl) throw new ApiError("config has no appUrl", 500);
      const text = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
      return {
        appUrl: cfg.appUrl,
        ...(typeof cfg.project === "string" && cfg.project ? { project: cfg.project } : {}),
        ...(text(cfg.draftName) ? { draftName: cfg.draftName } : {}),
        ...(text(cfg.framework) ? { framework: cfg.framework } : {}),
        ...(text(cfg.styling) ? { styling: cfg.styling } : {}),
      };
    },
  };
}
