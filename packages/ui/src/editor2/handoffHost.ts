/**
 * Send to dev in the new editor (E12 C09): the host side of the sheet's commands over the daemon's session routes
 * (`/api/session`, `/handoff`, `/check`, `/shots`, `/overview`), `/api/tickets` and, for a draft, `/api/static/export`.
 * Nothing here writes the project's files: a hand-off only reads the session and pushes a branch.
 */
import { contrastFindingText } from "@inspa/core/contrast";
import type { EditorCommands, HandoffPr, SessionStore } from "@inspa/editor";
import type { InspaApi } from "../api.js";
import { stepTitle } from "../History.js";
import { runExport } from "../modes/exportMenu.js";

type Keys = "loadHandoff" | "loadHandoffCheck" | "sendHandoff" | "draftTicket";

export function handoffCommands(api: InspaApi, store: SessionStore): Pick<EditorCommands, Keys> {
  if (!api.getSession || !api.sessionHandoff) return {};
  const isDraft = async () => !!(await api.getStaticHandoff?.().catch(() => undefined))?.static;
  return {
    loadHandoff: async () => {
      const [session, draft, cards, shots] = await Promise.all([
        api.getSession!(),
        isDraft(),
        api.sessionCards?.().catch(() => []) ?? [],
        api.sessionShots?.({ wait: false }).catch(() => undefined) ?? undefined,
      ]);
      const steps = (session?.steps ?? []).filter((s) => s.n > 0 && s.n <= session!.cur).map((s) => ({ n: s.n, label: stepTitle(s), files: s.files ?? [] }));
      const card = cards.find((c) => c.id === session?.id);
      let pr: HandoffPr | undefined;
      if (card && card.status !== "draft") {
        pr = {
          label: card.label,
          ...(card.branch ? { branch: card.branch } : {}),
          ...(card.pr
            ? { number: card.pr.number, ...(card.pr.url ? { url: card.pr.url } : {}), ...(card.pr.checks ? { checks: card.pr.checks.state } : {}) }
            : {}),
          ...(card.changesSinceHandoff ? { changesSince: card.changesSinceHandoff } : {}),
        };
      }
      return {
        steps,
        draft,
        ...(shots?.compare.before || shots?.compare.after
          ? { shots: { ...(shots.compare.before ? { before: shots.compare.before } : {}), ...(shots.compare.after ? { after: shots.compare.after } : {}) } }
          : {}),
        ...(pr ? { pr } : {}),
      };
    },
    ...(api.sessionCheck
      ? {
          loadHandoffCheck: async (exclude: number[]) => {
            const c = await api.sessionCheck!(exclude);
            // DX-15: the explore picks these changes make real, said as the PR body says them.
            const explored = c.explored?.length ? { explored: c.explored } : {};
            if ("error" in c) return { lines: [], error: c.error, ...explored };
            const lines = [
              ...c.findings.map((f) => `${f.file}:${f.line} ${f.kind} ${f.value}${f.suggestion ? ` → use ${f.suggestion}` : ""}`),
              ...(c.contrast ?? []).map((f) => contrastFindingText(f)),
            ];
            return { lines, ...explored };
          },
        }
      : {}),
    sendHandoff: async ({ exclude, notes, kind }) => {
      if (kind === "zip") {
        const out = await runExport("zip", fetch, { project: store.getState().project ?? "project" });
        if (!out.ok) throw new Error("error" in out && out.error ? out.error : "The zip couldn't be made");
        return { text: "Saved the zip" };
      }
      const r = await api.sessionHandoff!({ exclude, ...(notes ? { notes } : {}) });
      const h = r.handoff as typeof r.handoff & { compareUrl?: string };
      if (h.prUrl) return { text: "Sent to dev", url: h.prUrl, urlLabel: "See the pull request" };
      if (h.compareUrl) return { text: "Sent to dev: one more click opens the request", url: h.compareUrl, urlLabel: "Open draft PR" };
      return { text: h.manualReason ?? `Saved on ${h.branch}`, ...(h.manualSteps ? { manual: h.manualSteps } : {}) };
    },
    ...(api.createTicket
      ? {
          draftTicket: async (title: string, note: string) => {
            const session = store.getState().session ?? undefined;
            const r = await api.createTicket!({
              draft: { title, ...(note ? { note } : {}), ...(session ? { session } : {}) },
              ...(session ? { session } : {}),
            });
            return { number: r.ticket.number, url: r.ticket.url };
          },
        }
      : {}),
  };
}
