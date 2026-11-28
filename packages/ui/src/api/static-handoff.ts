// "Send to engineers" for HTML/CSS projects (the HTML/CSS workflow docs page): `GET`/`POST /api/static/handoff`.
import type { Http } from "./http.js";

export type StaticHandoffMode = "issue" | "draft-pr";

/** `GET /api/static/handoff`: whether this project is HTML/CSS, and what was chosen last time. */
export interface StaticHandoffInfo {
  static: boolean;
  engineersRepo?: string;
  mode?: StaticHandoffMode;
  pages?: string[];
}

export interface StaticHandoffRequest {
  title: string;
  notes?: string;
  pageNotes?: Record<string, string>;
  to?: string;
  mode?: StaticHandoffMode;
  noSend?: boolean;
}

/** What was sent: the package's folder, the design commit, and the issue's or draft pull request's address. */
export interface StaticHandoffResult {
  rel: string;
  pushed: boolean;
  commit?: string;
  url?: string;
  screenshotsSkipped?: string;
}

export interface StaticHandoffApi {
  getStaticHandoff?(): Promise<StaticHandoffInfo>;
  sendStaticHandoff?(req: StaticHandoffRequest): Promise<StaticHandoffResult>;
}

export function staticHandoffApi({ call, postJson }: Http): StaticHandoffApi {
  return {
    getStaticHandoff: () => call<StaticHandoffInfo>("/api/static/handoff"),
    sendStaticHandoff: (req) => postJson<StaticHandoffResult>("/api/static/handoff", req),
  };
}
