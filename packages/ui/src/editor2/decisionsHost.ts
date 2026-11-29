/**
 * The Decisions panel's commands for the new editor (#687, master doc › E15 › PN-10) over #657's route,
 * `GET /api/decisions?q=&screen=&component=` (protocol `listDecisionsCommand`). Each key sends the query; the daemon
 * searches its cached index. A refusal reads as the route's own reason, shown with Try again.
 */
import type { DecisionQuery, EditorCommands } from "@inspa/editor";
import { listDecisionsCommand, type Decision } from "@inspa/protocol";

type Fetch = typeof fetch;

/** The route's path with only the parts that are set. */
export function decisionsPath(q: DecisionQuery): string {
  const params = new URLSearchParams();
  if (q.q) params.set("q", q.q);
  if (q.screen) params.set("screen", q.screen);
  if (q.component) params.set("component", q.component);
  const s = params.toString();
  return s ? `${listDecisionsCommand.path}?${s}` : listDecisionsCommand.path;
}

export function decisionsCommands(f: Fetch = (...a) => fetch(...a)): Pick<EditorCommands, "loadDecisions"> {
  return {
    loadDecisions: async (q): Promise<Decision[]> => {
      const res = await f(decisionsPath(q));
      const body = (await res.json().catch(() => ({}))) as { decisions?: Decision[]; reason?: string; error?: string };
      if (!res.ok) throw new Error(body.reason ?? body.error ?? `Decisions couldn't load (${res.status})`);
      return body.decisions ?? [];
    },
  };
}
