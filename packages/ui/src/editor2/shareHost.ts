/** Share (editor `share/ShareMenu.tsx`) over the daemon's `/api/share`. */
import type { EditorCommands, ShareCommands } from "@inspa/editor";

async function call<T>(method: string, path: string, body?: object): Promise<T> {
  const res = await fetch(`/api/share${path}`, {
    method,
    // The daemon takes a change only as JSON, also one that has nothing to say.
    ...(method === "GET" ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) }),
  }).catch(() => {
    throw new Error("Inspa isn't answering. Check that it's still running.");
  });
  const said = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(said.error ?? "Sharing didn't work. Try again.");
  return said;
}

export function shareCommands(): Pick<EditorCommands, "share"> {
  const share: ShareCommands = {
    state: () => call("GET", ""),
    signIn: (action) => call("POST", "/sign-in", { action }),
    create: (o) => call("POST", "/links", o),
    read: (id) => call("GET", `/links/${id}`),
    change: (id, to) => call("PATCH", `/links/${id}`, to),
    remove: async (id) => void (await call("DELETE", `/links/${id}`)),
    answer: (id, parent, body) => call("POST", `/links/${id}/comments`, { parent, body }),
    resolve: (id, comment, resolved) => call("PATCH", `/links/${id}/comments/${comment}`, { resolved }),
  };
  return { share };
}
