/** Deleting pages, prototypes and components (`/api/remove`), and chats (`/api/chats/:id`), for the editor. */
import type { DeleteCommands, RunsHost } from "@inspa/editor";
import type { InspaApi } from "../api.js";
import { ApiError, createHttp } from "../api/http.js";
import { HISTORY_MOVED_EVENT } from "./hostPages.js";

/** How long a stopped message gets to end before its chat is deleted. */
const STOP_MS = 15_000;

export function deleteCommands(api: InspaApi, runs: RunsHost): DeleteCommands {
  const http = createHttp("", (...a) => fetch(...a));
  const stopChat = async (id: string) => {
    const mine = runs.store.getState().runs.filter((r) => r.chat === id);
    runs.commands.stop?.(mine.map((r) => r.id));
    const { chat } = await http.call<{ chat: { messages: { status: string; runId?: string }[] } }>(`/api/chats/${id}`);
    for (const { status, runId } of chat.messages) {
      if (!runId || (status !== "running" && status !== "waiting")) continue;
      await api.cancelEdit?.(runId).catch(() => undefined);
      // A change held for a yes is thrown away.
      await http.postJson("/api/runs/reject", { id: runId }).catch(() => undefined);
    }
  };
  return {
    pagePlan: (route) => http.call(`/api/remove/page?route=${encodeURIComponent(route)}`),
    remove: async (what, name) => {
      const done = await http.postJson<{ step?: number }>("/api/remove", { ...what, name });
      window.dispatchEvent(new Event(HISTORY_MOVED_EVENT));
      window.dispatchEvent(new Event("inspa:drafts-changed"));
      return done;
    },
    chat: async (id, stop) => {
      if (stop) await stopChat(id);
      for (const until = Date.now() + STOP_MS; ; ) {
        try {
          // The server takes a change only as JSON.
          await http.call(`/api/chats/${id}`, { method: "DELETE", headers: { "content-type": "application/json" } });
          break;
        } catch (e) {
          if (!stop || !(e instanceof ApiError) || e.status !== 409 || Date.now() > until) throw e;
          await new Promise((r) => setTimeout(r, 300));
        }
      }
      const chats = runs.chats;
      const open = chats?.store.getState().openId ?? null;
      chats?.open(open === id ? null : open);
    },
  };
}
