// Tickets (#1359, ui-revamp §11.5): `/api/tickets`, `/api/tickets/open`, `/api/tickets/start`.
import { parseTicketRefs, type TicketDraft, type TicketRef } from "@inspa/core/tickets";
import { ApiError, readJson, type Http } from "./http.js";

export type { TicketDraft, TicketFinding, TicketRef } from "@inspa/core/tickets";

/** `GET /api/tickets`: the issues Inspa remembers and, when asked for, why new ones can't be filed (null = they can). */
export interface TicketList {
  tickets: TicketRef[];
  /** Only with `checkGh`: undefined otherwise. */
  unavailable?: string | null;
}

export interface TicketsApi {
  /** The tickets remembered for this project. `checkGh` also asks whether `gh` can file more (it runs `gh`; a draft asks when it opens). */
  listTickets?(opts?: { checkGh?: boolean }): Promise<TicketList>;
  /**
   * File a GitHub issue for the draft. `session` is the session's id and `route` the page it is on,
   * for the chips. Rejects with an ApiError: `reason` `no-gh` (use Copy as Markdown), `gh-failed`
   * or `invalid-request`.
   */
  createTicket?(req: { draft: TicketDraft; session?: string; route?: string }): Promise<{ ticket: TicketRef; tickets: TicketRef[] }>;
  /** The repo's open issues, newest first (`#` in the omnibar). Rejects with an ApiError (`no-gh`, `gh-failed`). */
  openIssues?(): Promise<Array<Pick<TicketRef, "number" | "title" | "url">>>;
  /** Record that session `session` was started from the issue: its handoff PR says `Closes #n`. */
  startFromIssue?(req: { number: number; title: string; url: string; session: string }): Promise<TicketRef[]>;
}

export function ticketsApi({ base, fetchImpl }: Http): TicketsApi {
  /** Like `call`, but keeps the server's `reason` on the error. */
  async function ask(path: string, payload?: unknown): Promise<Record<string, unknown>> {
    const res = await fetchImpl(base + path, payload === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    const body = (await readJson(res)) as Record<string, unknown>;
    if (!res.ok || body.ok === false) {
      const msg = typeof body.error === "string" ? body.error : `${res.status} ${res.statusText}`.trim();
      throw new ApiError(msg, res.ok ? 500 : res.status, typeof body.reason === "string" ? body.reason : undefined);
    }
    return body;
  }
  return {
    async listTickets(opts) {
      const body = await ask(opts?.checkGh ? "/api/tickets?gh=1" : "/api/tickets");
      return { tickets: parseTicketRefs(body.tickets), ...(opts?.checkGh ? { unavailable: typeof body.unavailable === "string" && body.unavailable ? body.unavailable : null } : {}) };
    },
    async createTicket(req) {
      const body = await ask("/api/tickets", req);
      const [ticket] = parseTicketRefs([body.ticket]);
      if (!ticket) throw new ApiError("The server didn't say which issue it created.", 500);
      return { ticket, tickets: parseTicketRefs(body.tickets) };
    },
    async openIssues() {
      return parseTicketRefs((await ask("/api/tickets/open")).issues).map(({ number, title, url }) => ({ number, title, url }));
    },
    async startFromIssue(req) {
      return parseTicketRefs((await ask("/api/tickets/start", req)).tickets);
    },
  };
}
