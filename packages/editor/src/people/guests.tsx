/**
 * Guests' runs on the host's machine (master doc › E13 People, PP-8 and PP-9). A guest's prompt (an editor's or a
 * contributor's in a shared session) is applied by the host's daemon in a sandbox: edit tools only, no shell, network
 * or env. With approval on (the default) it waits for the host, whose card says what runs and where; Allow starts it,
 * Deny drops it (`/api/runs/approve|reject`). While it runs, the guest's agent is a member of the room (PP-9): a
 * spark avatar beside the person, gone when the run ends.
 */
import { useEffect, useMemo, useState } from "react";
import { create } from "zustand";
import { initials, type Person } from "../session.js";
import { useSession } from "../stores.js";
import { peopleApi, type GuestRun } from "./api.js";
import { colorOfName } from "./CommentPins.js";
import { can } from "./roles.js";
import { useRole } from "./useRole.js";

const POLL_MS = 3000;

interface GuestsState {
  runs: GuestRun[];
  set: (runs: GuestRun[]) => void;
}

export const useGuestRuns = create<GuestsState>((set) => ({ runs: [], set: (runs) => set({ runs }) }));

/** The host polls the daemon for guest runs; nobody else has any to answer. */
export function useGuestFeed(): void {
  const host = can(useRole(), "rules");
  useEffect(() => {
    if (!host) return;
    let live = true;
    const load = () =>
      peopleApi.guestRuns().then(
        (runs) => live && useGuestRuns.getState().set(runs),
        () => live && useGuestRuns.getState().set([]),
      );
    void load();
    const t = setInterval(() => document.visibilityState === "visible" && void load(), POLL_MS);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [host]);
}

/** PP-9: the agents that are in the room now: your own while it works, and each guest's while its run runs. */
export function useAgentMembers(): Person[] {
  const working = useSession((s) => s.agent === "working");
  const runs = useGuestRuns((s) => s.runs);
  const out: Person[] = [];
  if (working) out.push({ id: "agent:local", name: "Claude Code", agent: true, working: true });
  for (const r of runs) if (r.state === "running") out.push({ id: `agent:${r.id}`, name: `${r.person}'s agent`, agent: true, working: true });
  return out;
}

/** PP-8: the cards for runs waiting on the host. */
export function GuestApprovals() {
  const runs = useGuestRuns((s) => s.runs);
  const waiting = useMemo(() => runs.filter((r) => r.state === "waiting"), [runs]);
  if (!waiting.length) return null;
  return (
    <div className="ed-ppl-guests" role="region" aria-label="Guest runs waiting for you" data-testid="guest-approvals">
      {waiting.map((r) => (
        <GuestCard key={r.id} run={r} />
      ))}
    </div>
  );
}

function GuestCard({ run: r }: { run: GuestRun }) {
  const [scope, setScope] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const answer = (allow: boolean) => {
    setBusy(true);
    setErr(null);
    peopleApi
      .approveRun(r.id, allow)
      .then(() => peopleApi.guestRuns())
      .then((runs) => useGuestRuns.getState().set(runs))
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : "That didn't go through"))
      .finally(() => setBusy(false));
  };
  return (
    <div className="v-card v-card--need" data-testid="guest-approval" data-run={r.id}>
      <span className="t">
        <span className="v-av" data-person={colorOfName(r.person)} aria-hidden="true">
          {initials(r.person) || "?"}
        </span>
        {r.person}'s agent wants to edit your files
      </span>
      <span className="q">{r.prompt.length > 140 ? `${r.prompt.slice(0, 140)}…` : r.prompt}</span>
      <span className="sbx">Runs on your computer in a sandbox: edit tools only, no shell, network or env.</span>
      {scope && (
        <span className="sbx" data-testid="guest-scope">
          {r.prompt}
        </span>
      )}
      {err && <span role="alert">{err}</span>}
      <div className="a">
        <button type="button" className="v-tb v-tb--sm v-tb--primary" disabled={busy} data-testid="guest-allow" onClick={() => answer(true)}>
          Allow this run
        </button>
        <button type="button" className="v-tb v-tb--sm" aria-pressed={scope} onClick={() => setScope((v) => !v)}>
          See the scope
        </button>
        <button type="button" className="v-tb v-tb--sm" disabled={busy} data-testid="guest-deny" onClick={() => answer(false)}>
          Deny
        </button>
      </div>
    </div>
  );
}
