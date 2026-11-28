/**
 * The Design system canvas's calls to the server (the Design system canvas docs page), built once by Home from the API:
 * reading tokens and their uses, keeping a token's value (./tokenEdits.ts), and asking the agent for a change to a
 * token or a component at its definition. Each edit is one session step; `onChanged` reloads the frames and session.
 */
import type { InspaApi } from "./api.js";
import type { EditSelection } from "./protocol.js";
import type { SystemTokensApi } from "./SystemCanvas.js";
import { type SystemTarget, systemPrompt } from "./systemCanvasModel.js";
import type { SystemFix } from "./systemHealthModel.js";

/** Where an edit of the target starts: the component's definition, or the line that defines the token. */
export async function systemSelection(api: Pick<InspaApi, "getTokenRefs">, t: SystemTarget): Promise<EditSelection> {
  if (t.kind === "component") {
    return { src: `${t.component.file}:${t.component.line}`, component: t.component.name, scope: "component" } as unknown as EditSelection;
  }
  const refs = api.getTokenRefs ? (await api.getTokenRefs(t.token.name)).refs : [];
  const def = refs.find((r) => r.definition);
  if (!def) throw new Error(`Couldn't find where ${t.token.name} is defined`);
  return { src: `${def.file}:${def.line}` } as unknown as EditSelection;
}

export function systemApi(api: InspaApi, onChanged: () => void): SystemTokensApi {
  return {
    ...(api.getTokens ? { loadTokens: async () => (await api.getTokens!()).tokens } : {}),
    ...(api.getTokenRefs ? { loadRefs: (name: string) => api.getTokenRefs!(name) } : {}),
    ...(api.setTokenValue
      ? {
          setTokenValue: async (name: string, value: string) => {
            await api.setTokenValue!(name, value);
            onChanged();
          },
        }
      : {}),
    ...(api.getSystemAudit ? { loadAudit: () => api.getSystemAudit!() } : {}),
    ...(api.systemFix
      ? {
          fix: async (fix: SystemFix, dryRun?: boolean) => {
            const plan = await api.systemFix!(fix, dryRun);
            // A written fix is one session step: the frames reload, the session shows it.
            if (!dryRun) onChanged();
            return plan;
          },
        }
      : {}),
    onAsk: async (t, text) => {
      try {
        const selection = await systemSelection(api, t);
        const res = await api.edit({ selection, prompt: systemPrompt(t, text) });
        onChanged();
        return { ok: res.ok !== false, message: (typeof res.headline === "string" ? res.headline : res.message) ?? "" };
      } catch (e) {
        return { ok: false, message: e instanceof Error ? e.message : String(e) };
      }
    },
  };
}
