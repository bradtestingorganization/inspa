/**
 * The decisions command for the new editor (#687) over #657's route, `GET /api/decisions?q=&screen=&component=`
 * (protocol `listDecisionsCommand`). History reads it for each "Picked <option>" step's Why view (there is no Decisions
 * panel: master doc › Decisions log, "Picks in History"); the daemon searches its cached index. A refusal reads as the
 * route's own reason.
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
