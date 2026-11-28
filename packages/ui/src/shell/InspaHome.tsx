/**
 * The Inspa logo goes home: a click asks the local server for the Inspa launcher (the projects home: recents, open
 * folder, new project; `POST /api/launcher`, packages/cli/src/routes/launcher.ts) and opens it in this tab. The server
 * reuses a running `inspa desktop` or starts one. While it is asked the mark steps (busy); a refusal is said under it.
 *
 * In the editor the mark is also the agent's status (LiveMark in TopBar.tsx): it keeps its state and its words in the
 * tooltip, and the status menu sits on the chevron beside it.
 */
import { useEffect, useState } from "react";
import "../inspa-home.css";

export const INSPA_HOME_LABEL = "Inspa home: your projects";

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
  if (!res.ok || typeof body.url !== "string") throw new Error(typeof body.error === "string" ? body.error : `The Inspa launcher did not open (${res.status}).`);
  return body.url;
}

export interface InspaHomeProps {
  /** The live mark's state (LiveMark); omitted = still. */
  live?: string;
  /** The tooltip; the agent's status in words, in the editor. */
  title?: string;
  /** Opens the launcher's page (tests). Default: this tab goes there. */
  go?: (url: string) => void;
  fetchImpl?: typeof fetch;
}

export function InspaHome({ live, title, go = (url) => window.location.assign(url), fetchImpl }: InspaHomeProps) {
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The reason stays long enough to read, then goes (a next click clears it at once).
  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => setError(null), 8000);
    return () => clearTimeout(t);
  }, [error]);
  const open = async () => {
    if (opening) return;
    setOpening(true);
    setError(null);
    try {
      go(await requestLauncher(fetchImpl));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setOpening(false);
    }
  };
  return (
    <span className="ip-inspa-home-wrap">
      <button
        type="button"
        className="ip-inspa-home"
        data-testid="inspa-home"
        aria-busy={opening || undefined}
        title={title ? `${title} · ${INSPA_HOME_LABEL}` : INSPA_HOME_LABEL}
        onClick={() => void open()}
      >
        {/* Named by its content, "Inspa home: your projects": the logo stays an img named Inspa (#1001). */}
        <span className="ip-logo" role="img" aria-label="Inspa">
          <span className="ip-live" aria-hidden="true" {...(opening ? { "data-state": "busy" } : live ? { "data-state": live } : {})} />
        </span>
        <span className="ip-sr-only"> home: your projects</span>
      </button>
      {error && (
        <span className="ip-inspa-home-note" role="alert" data-testid="inspa-home-error">
          {error}
        </span>
      )}
    </span>
  );
}
