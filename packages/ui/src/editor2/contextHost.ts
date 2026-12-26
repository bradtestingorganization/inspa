/**
 * Context over the daemon's `/api/context`: what is saved for the agent to read, with this design or the whole project.
 * On Home the same commands are the launcher's, about the project in `folder` (`/api/launcher/context`).
 */
import type { ContextCommands, ContextItem } from "@inspa/editor/settings";
import { createHttp } from "../api/http.js";

export function contextCommands({ folder, fetchImpl = (...a) => fetch(...a) }: { folder?: string; fetchImpl?: typeof fetch } = {}): ContextCommands {
  const http = createHttp("", fetchImpl);
  const at = (part = "", item?: ContextItem) => {
    const query = new URLSearchParams({ ...(folder === undefined ? {} : { path: folder }), ...(item ? { in: item.in, name: item.name } : {}) }).toString();
    return `${folder === undefined ? "/api/context" : "/api/launcher/context"}${part}${query ? `?${query}` : ""}`;
  };
  const entry = (r: { entry: ContextItem }) => r.entry;
  return {
    list: () => http.call(at()),
    add: (what) => http.postJson<{ entry: ContextItem }>(at(), what).then(entry),
    upload: (contentBase64, upload) => http.postJson<{ upload: string }>(at("/upload"), { contentBase64, upload }).then((r) => r.upload),
    move: (i, to) => http.postJson<{ entry: ContextItem }>(at("/move"), { in: i.in, name: i.name, to }).then(entry),
    remove: (i) => http.call<void>(at("", i), { method: "DELETE", headers: { "content-type": "application/json" } }),
    fileUrl: (i) => at("/file", i),
    cloud: () => http.call(at("/cloud")),
    changeCloud: (change) => http.postJson(at("/cloud"), change),
  };
}
