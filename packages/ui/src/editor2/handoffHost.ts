/**
 * Create PR (editor sheets/HandoffSheet.tsx) over the daemon: `/api/session/handoff` makes the pull request and says how
 * far it is, `/api/designs` knows which designs change the same page, and `/api/static/handoff` sends an HTML/CSS
 * project. None of it writes the project's files.
 */
import type { EditorCommands } from "@inspa/editor";
import { stepsInApp, type DesignSchema, type HandoffStatus, type PublishReply } from "@inspa/protocol";
import type { InspaApi } from "../api.js";
import type { Infer } from "../api/infer.js";
import { stepTitle } from "../History.js";
import { saved } from "./hostInspector.js";

type Keys = "loadHandoff" | "handoffStatus" | "handoffOverlap" | "sendHandoff" | "connectGithub" | "publishProject" | "sendToEngineers";
type Design = Infer<typeof DesignSchema>;

/** `Text: "Invoices" → "All invoices"` is a change and what it is now; any other sentence is the change. */
export function changeRow(title: string): { label: string; value?: string } {
  const m = /^([^:→]{1,40}): (\S.*)$/s.exec(title);
  if (!m) return { label: title };
  const now = m[2]!.split(" → ").pop()!;
  return { label: m[1]!, value: /^"(.+)"$/s.exec(now)?.[1] ?? now };
}

/** The first design besides the open one that changes one of `routes` and is still on its way. */
export function overlapOf(designs: readonly Design[], open: string | null, routes: readonly string[]): { design: string; route: string } | null {
  for (const d of designs) {
    if (d.slug === open || d.status === "shipped" || d.status === "closed") continue;
    const route = d.changedPages.find((p) => routes.includes(p));
    if (route) return { design: d.name, route };
  }
  return null;
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `${res.status} ${res.statusText}`.trim());
  return body;
}

export function handoffCommands(api: InspaApi): Pick<EditorCommands, Keys> {
  if (!api.getSession || !api.sessionHandoff) return {};
  return {
    loadHandoff: async () => {
      const [session, fixed] = await Promise.all([api.getSession!(), api.getStaticHandoff?.().catch(() => undefined)]);
      const inIt = new Set(session?.changes ?? stepsInApp(session?.steps ?? [], session?.cur ?? 0));
      const steps = (session?.steps ?? []).filter((s) => inIt.has(s.n));
      return {
        name: session?.name || "Your changes",
        changes: steps.map((s) => changeRow(stepTitle(s, { filePaths: false }))),
        routes: steps.flatMap((s) => (s.route ? [s.route.split(/[?#]/)[0]!] : [])),
        ...(fixed?.static ? { engineers: { repo: fixed.engineersRepo ?? "" } } : {}),
      };
    },
    handoffStatus: () => call<HandoffStatus>("/api/session/handoff"),
    handoffOverlap: async (routes) => {
      const { designs, open } = await call<{ designs: Design[]; open: string | null }>("/api/designs");
      return overlapOf(designs, open, routes);
    },
    sendHandoff: async ({ title, notes, pictures, draft, push }) => {
      await api.sessionHandoff!({ title, ...(notes ? { notes } : {}), pictures, draft, ...(push ? { push } : {}) });
    },
    connectGithub: async () => {
      await call("/api/session/handoff/connect", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    },
    publishProject: async (req) => {
      await saved();
      return call<PublishReply>("/api/designs/publish", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(req) });
    },
    ...(api.sendStaticHandoff ? { sendToEngineers: (req) => api.sendStaticHandoff!(req) } : {}),
  };
}
