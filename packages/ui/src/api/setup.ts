// First-run status and the app URL: `GET /api/setup`, `GET /api/config`.
import type { SetupInfo as ProtocolSetupInfo } from "@inspa/protocol";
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
 * Sign-in is not one of them (#1453): it is asked at the first message (@inspa/editor Composer), so opening Inspa signed out shows nothing about it.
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
  getConfig(): Promise<InspaConfig>;
}

export function setupApi({ call }: Http): SetupApi {
  return {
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
