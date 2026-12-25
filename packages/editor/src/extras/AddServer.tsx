/** Add an MCP server: a few well-known ones, a search of the official list, or whatever its own page says to paste. */
import { useCallback, useEffect, useState } from "react";
import { PanelSearch } from "../panels/PanelParts.js";
import { PickDialog } from "../system/PickDialog.js";
import type { ExtrasApi, FoundServer, McpServer, ServerAt } from "./extrasApi.js";
import { ServerDetail } from "./ServerDetail.js";
import { useFinder } from "./useFinder.js";
import "./extras.css";

/** Where it is, with what the person filled in. */
export function filledIn(s: FoundServer, value: (key: string) => string): ServerAt {
  const values = Object.fromEntries(
    s.fields.flatMap((f) => {
      const v = value(f.key).trim();
      // A key pasted with its "Bearer" in front is sent once.
      const before = f.as?.split("{}")[0]!.toLowerCase();
      const whole = !f.as || (!!before && v.toLowerCase().startsWith(before));
      return v ? [[f.key, whole ? v : f.as!.replace("{}", () => v)]] : [];
    }),
  );
  return "url" in s.at ? { ...s.at, headers: values } : { ...s.at, env: values };
}

export function AddServer({ api, have, onClose, onAdded }: { api: ExtrasApi; have: readonly McpServer[]; onClose: () => void; onAdded: () => void }) {
  const [query, setQuery] = useState("");
  const { list, failed } = useFinder(query, api.findServers);
  const [picked, setPicked] = useState<FoundServer | null>(null);
  const [added, setAdded] = useState<McpServer | null>(null);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const pick = (s: FoundServer) => {
    setPicked(s);
    setAdded(have.find((h) => h.runs === s.runs) ?? null);
    setRefused(null);
  };
  // What was picked goes when a new search doesn't have it; the only one found is picked.
  useEffect(() => {
    if (query.trim() && list?.length === 1) pick(list[0]!);
    else if (picked && list && !busy && !list.some((s) => s.runs === picked.runs)) setPicked(null);
  }, [list]);
  const onServer = useCallback(
    (s: McpServer) => {
      setAdded(s);
      onAdded();
    },
    [onAdded],
  );
  const program = !!picked && !("url" in picked.at);
  return (
    <PickDialog
      title="Add an MCP server"
      line="Search, or paste its address, command or settings."
      busy={busy}
      onClose={onClose}
      testId="server-add-dialog"
      list={
        <>
          <PanelSearch value={query} onChange={setQuery} label="Search or paste" testid="server-search" />
          <div className="ed-add-rows ed-x-rows" aria-busy={!list}>
            {list?.map((s) => (
              <button key={s.runs} type="button" aria-pressed={picked?.runs === s.runs} disabled={busy} onClick={() => pick(s)}>
                <b>{s.name}</b>
                <small>{[s.by && `By ${s.by}`, s.about || s.runs].filter(Boolean).join(" · ")}</small>
                {have.some((h) => h.runs === s.runs) ? <em>Added</em> : s.official && <span>Official</span>}
              </button>
            ))}
            {!list && <p role="status">Searching…</p>}
            {failed ? (
              <p className="ed-lib-err" role="alert">
                {failed}
              </p>
            ) : (
              list?.length === 0 && <p>Nothing found that Inspa can use. You can also paste a server's address.</p>
            )}
          </div>
        </>
      }
    >
      {!picked ? (
        <p>An MCP server lets the chat reach something outside your project, like your notes, your issues or your content. Pick one to see more.</p>
      ) : (
        <>
          <h3>{added?.name ?? picked.name}</h3>
          {picked.about && <p>{picked.about}</p>}
          {picked.by && <p>Made by {picked.by}. Inspa hasn't checked it.</p>}
          {picked.needs && !added && <p>{picked.needs}</p>}
          <p>
            {program ? "Runs on your computer: " : "At "}
            <span className="st-mono">{picked.runs}</span>
          </p>
          {added ? (
            <ServerDetail api={api} server={added} onServer={onServer} />
          ) : (
            <form
              key={picked.runs}
              id="ed-x-server"
              className="ed-x-form"
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                setBusy(true);
                setRefused(null);
                api
                  .addServer(
                    String(f.get(" name") ?? picked.name),
                    filledIn(picked, (key) => String(f.get(key) ?? "")),
                  )
                  .then(onServer, (err: unknown) => setRefused(err instanceof Error ? err.message : String(err)))
                  .finally(() => setBusy(false));
              }}
            >
              {picked.pasted && (
                <label className="st-lab">
                  Name
                  <input className="st-in" name=" name" required maxLength={60} defaultValue={picked.name} autoComplete="off" disabled={busy} />
                </label>
              )}
              {picked.fields.map((f) => (
                <label key={f.key} className="st-lab">
                  {f.needed ? f.label : `${f.label} (optional)`}
                  <input
                    className="st-in"
                    name={f.key}
                    type={f.secret ? "password" : "text"}
                    required={f.needed}
                    defaultValue={f.value}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={busy}
                  />
                  {f.hint && <small>{f.hint}</small>}
                </label>
              ))}
              <p className="ed-add-no">
                {program
                  ? "This downloads a program that someone else made and runs it with the same rights as you have. Add it only if you trust who made it."
                  : "What you ask the chat about can be sent to it. Add it only if you trust who runs it."}{" "}
                It works in all your projects, and keys stay on this computer.
              </p>
            </form>
          )}
          {picked.link && (
            <a href={picked.link} target="_blank" rel="noreferrer">
              About {picked.name}
            </a>
          )}
        </>
      )}
      <footer>
        {(refused || busy) && (
          <p role={refused ? "alert" : "status"} className={refused ? "ed-lib-err" : undefined}>
            {refused ?? (program ? "Starting it. The first time can take a minute." : "Connecting to it.")}
          </p>
        )}
        <button type="button" className="ed-lib-btn" onClick={onClose} disabled={busy}>
          {added ? "Done" : "Cancel"}
        </button>
        {picked && !added && (
          <button type="submit" form="ed-x-server" className="ed-lib-btn ed-lib-btn--ink" disabled={busy} data-testid="server-add">
            {busy ? "Adding…" : "Add server"}
          </button>
        )}
      </footer>
    </PickDialog>
  );
}
