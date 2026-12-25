/** Context from the daemon (`/api/context`): what is saved for the agent to read, with this design or the whole project. */
import type { ContextCommands, ContextItem } from "@inspa/editor";
import { createHttp } from "../api/http.js";

export function contextCommands(base = "", fetchImpl: typeof fetch = (...a) => fetch(...a)): ContextCommands {
  const http = createHttp(base, fetchImpl);
  const at = (i: ContextItem) => new URLSearchParams({ in: i.in, name: i.name });
  const entry = (r: { entry: ContextItem }) => r.entry;
  return {
    list: () => http.call("/api/context"),
    add: (what) => http.postJson<{ entry: ContextItem }>("/api/context", what).then(entry),
    move: (i, to) => http.postJson<{ entry: ContextItem }>("/api/context/move", { in: i.in, name: i.name, to }).then(entry),
    remove: (i) => http.call<void>(`/api/context?${at(i)}`, { method: "DELETE", headers: { "content-type": "application/json" } }),
    fileUrl: (i) => `${base}/api/context/file?${at(i)}`,
  };
}
