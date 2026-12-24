/**
 * The Inspa logo goes home: a click asks the local server for the Inspa launcher (the projects home: recents, open
 * folder, new project; `POST /api/launcher`, packages/cli/src/routes/launcher.ts) and opens it in this tab. The server
 * reuses a running `inspa desktop` or starts one. While it is asked the mark steps (busy); a refusal is said under it.
 *
 * In the editor the mark is also the agent's status (LiveMark in TopBar.tsx): it keeps its state and its words in the
 * tooltip, and the status menu sits on the chevron beside it.
 */
import "../inspa-home.css";

/** Ask the local server where the launcher is. Rejects with the server's reason. */
export async function requestLauncher(fetchImpl: typeof fetch = (...a) => fetch(...a)): Promise<string> {
  // JSON POST: the server's guard refuses a mutation without it (and starting a launcher is one).
  const res = await fetchImpl("/api/launcher", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  let body: { url?: unknown; error?: unknown } = {};
  try {
    body = (await res.json()) as typeof body;
  } catch {
    // not JSON
  }
  if (!res.ok || typeof body.url !== "string")
    throw new Error(typeof body.error === "string" ? body.error : `The Inspa launcher did not open (${res.status}).`);
  return body.url;
}
