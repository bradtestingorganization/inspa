/**
 * The host side of Import and Home's starts (PF "Open anything", #557, #851): the Figma on-ramp over `/api/figma`
 * (frames in as explore drafts, variables in as token proposals, a token kept on this computer; nothing ever goes back
 * to Figma), an AI-built app through inspa home (clone or open a folder), a prompt as explore drafts over
 * `/api/explore-drafts`, and the composer chips' context over `/api/context`.
 */
import type { ContextItem, EditorCommands, FigmaImported, TokenProposalRow } from "@inspa/editor";
import { createHttp } from "../api/http.js";
import { requestLauncher } from "../shell/InspaHome.js";

interface FrameReply {
  draft: { id: string; name?: string };
  mapping: { mapped: Array<{ name: string; component: string; via: FigmaImported["mapped"][number]["via"] }>; unmapped: Array<{ name: string; type: string }>; score: number };
}

const fileLink = (key: string, id: string) => `https://www.figma.com/design/${key}?node-id=${id.replace(":", "-")}`;

export function importCommands(refresh: () => void, go: (url: string) => void, base = "", fetchImpl: typeof fetch = (...a) => fetch(...a)): Partial<EditorCommands> {
  const http = createHttp(base, fetchImpl);
  return {
    figmaStatus: () => http.call<{ connected: boolean }>("/api/figma"),
    figmaConnect: async (token) => void (await http.postJson("/api/figma/token", { token })),
    figmaFrames: (link) => http.postJson("/api/figma/frames", { link }),
    figmaImportFrames: async (fileKey, ids) => {
      const out: FigmaImported[] = [];
      // One at a time: each lands as its own explore draft on the session's ref.
      for (const id of ids) {
        const r = await http.postJson<FrameReply>("/api/figma/frame", { link: fileLink(fileKey, id) });
        out.push({ draft: r.draft.id, name: r.draft.name ?? r.draft.id, mapped: r.mapping.mapped, unmapped: r.mapping.unmapped, score: r.mapping.score });
      }
      refresh();
      return out;
    },
    figmaTokens: async (link) => (await http.postJson<{ proposals: TokenProposalRow[] }>("/api/figma/tokens", { link })).proposals,
    figmaAcceptTokens: async (link, names) => void (await http.postJson("/api/figma/tokens/accept", { link, names })),
    importProject: () => void requestLauncher(fetchImpl).then(go, () => undefined),
    startFromPrompt: async (prompt) => {
      await http.postJson("/api/explore-drafts", { prompt, takes: 1 });
      refresh();
    },
    listContext: async (): Promise<ContextItem[]> => {
      const r = await http.call<{ entries?: ContextItem[] }>("/api/context").catch(() => ({ entries: [] as ContextItem[] }));
      return r.entries ?? [];
    },
  };
}
