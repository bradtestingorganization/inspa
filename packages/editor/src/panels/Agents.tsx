/**
 * The agents working in other chats, at the top of the open one: what each is doing, Stop, and a press to open its chat.
 * One that finished stays until its chat is opened or it is put away.
 */
import { useEffect } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type { RunsHost } from "../runs/cards.js";
import type { ChatsData, ChatsHost } from "../runs/chats.js";
import { stepLines } from "../runs/steps.js";
import { isLive, needsYou, type Run } from "../runs/store.js";
import { tip } from "../surfaces/tips.js";

type Standing = "working" | "waiting" | "needs" | "done" | "failed";

export interface AgentRow {
  key: string;
  chat: string;
  title: string;
  line: string;
  standing: Standing;
  run?: Run;
}

const seen = createStore<ReadonlySet<string>>(() => new Set<string>());
const see = (ids: string[]) => {
  const fresh = ids.filter((id) => !seen.getState().has(id));
  if (fresh.length) seen.setState(new Set([...seen.getState(), ...fresh]), true);
};

const over = (r: Run) => !isLive(r) && r.state !== "queued" && !needsYou(r);

function standing(r: Run): { standing: Standing; line: string } {
  if (needsYou(r)) return { standing: "needs", line: "Needs you" };
  if (r.state === "queued") return { standing: "waiting", line: "Waiting for its turn" };
  if (r.state === "failed") return { standing: "failed", line: "Didn't work" };
  if (r.state === "landed") return { standing: "done", line: "Done" };
  if (r.stopping) return { standing: "working", line: "Stopping" };
  if (r.state === "landing") return { standing: "working", line: "Adding it to your design" };
  if (r.asksVersions) return { standing: "working", line: "Making three versions" };
  const doing = r.activity && r.activity !== "Started" ? stepLines([{ activity: r.activity, at: "" }], true)[0]?.text : undefined;
  return { standing: "working", line: doing ?? "Getting started" };
}

/** What to list: this window's runs in other chats, and the other chats the server says are working (after a reload). */
export function agentRows(runs: readonly Run[], { openId, list }: Pick<ChatsData, "openId" | "list">, put: ReadonlySet<string>): AgentRow[] {
  const mine = runs.filter((r) => r.chat && r.chat !== openId && r.state !== "stopped" && !(over(r) && put.has(r.id)));
  const rows = mine.map((r): AgentRow => ({ key: r.id, chat: r.chat!, title: r.prompt, run: r, ...standing(r) }));
  const known = new Set(runs.map((r) => r.chat));
  for (const c of list)
    if (c.id !== openId && !known.has(c.id) && (c.status === "running" || c.status === "waiting"))
      rows.push({
        key: c.id,
        chat: c.id,
        title: c.title,
        ...(c.status === "waiting" ? { standing: "needs", line: "Needs you" } : { standing: "working", line: "Working" }),
      });
  return rows;
}

export function Agents({ runs, chats }: { runs: RunsHost; chats: ChatsHost }) {
  const all = useStore(runs.store, (s) => s.runs);
  const data = useStore(chats.store);
  const put = useStore(seen);
  // What ended in the chat that is open has been read there.
  useEffect(() => see(all.filter((r) => over(r) && (!r.chat || r.chat === data.openId)).map((r) => r.id)), [all, data.openId]);
  const rows = agentRows(all, data, put);
  if (!rows.length) return null;
  return (
    <section className="ed-beside" aria-label="Working in other chats" data-testid="agents">
      {rows.map((a) => {
        const { run } = a;
        const ended = !!run && over(run);
        const stops = !!run && !run.stopping && (run.state === "queued" || run.state === "running" || run.state === "waiting") && !run.needs && !run.options;
        return (
          <div key={a.key} className="ed-beside-row" data-testid="agent-row" data-standing={a.standing}>
            <button type="button" className="ed-beside-open" onClick={() => chats.open(a.chat)}>
              <i aria-hidden="true" />
              <span className="t">{a.title}</span>
              <span className="s">{a.line}</span>
            </button>
            {(ended || stops) && (
              <button
                type="button"
                className="v-ib ed-beside-end"
                aria-label={ended ? `Put away: ${a.title}` : `Stop: ${a.title}`}
                {...tip(ended ? "Put away" : "Stop")}
                data-testid={ended ? "agent-dismiss" : "agent-stop"}
                onClick={() => (ended ? see([a.key]) : runs.commands.stop?.([a.key]))}
              >
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
                  {ended ? <path d="M4.500 4.500l7 7M11.500 4.500l-7 7" /> : <rect x="4.500" y="4.500" width="7" height="7" rx="1.500" fill="currentColor" />}
                </svg>
              </button>
            )}
          </div>
        );
      })}
    </section>
  );
}
