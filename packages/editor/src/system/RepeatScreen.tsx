/** One thing the pages build by hand more than once: every place it is, and one component to swap them for. */
import { useState } from "react";
import { useCommands, useSession } from "../stores.js";
import type { Repeat } from "./commands.js";
import { useLibrary, useLibraryApi } from "./libraryView.js";
import { Aside } from "./LibraryStage.js";
import { words } from "./model.js";
import { Previews, Tile } from "./Previews.js";

/** A component's name from what was typed: "Page header" is PageHeader. Null when it can't be one. */
export function componentName(typed: string): string | null {
  const n = typed.trim().replace(/(^|[^A-Za-z0-9]+)([A-Za-z0-9])/g, (_, __, c: string) => c.toUpperCase());
  return /^[A-Z][A-Za-z0-9]{0,59}$/.test(n) ? n : null;
}

const fileWord = (file: string) =>
  words(
    file
      .split("/")
      .pop()!
      .replace(/\.[jt]sx?$/, ""),
  );

export function RepeatScreen({ id }: { id?: string }) {
  const repeat = useLibrary((s) => s.repeats?.find((r) => r.id === id));
  const { go } = useLibraryApi().getState();
  if (!repeat)
    return (
      <div className="ed-stage-in">
        <p className="ed-lc-none">Pick something from the list to see every place it is.</p>
        <button type="button" className="ed-lib-btn" onClick={() => go({ at: "everything" })}>
          Back to your library
        </button>
      </div>
    );
  return <Places repeat={repeat} />;
}

function Places({ repeat }: { repeat: Repeat }) {
  const api = useLibraryApi();
  const { libraryEdits } = useCommands();
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [name, setName] = useState(words(repeat.name));
  const [tab, setTab] = useState("New component");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const project = useSession((s) => s.project);
  const sites = repeat.sites.filter((s) => !off.has(s.src));
  const files = new Set(sites.map((s) => s.file)).size;
  const changes = repeat.fields.filter((f) => f.needed);
  const tag = componentName(name);
  const run = (work: Promise<unknown>, then: () => void) => {
    setBusy(true);
    setProblem(null);
    work.then(then, (e: unknown) => {
      setBusy(false);
      setProblem(e instanceof Error ? e.message : String(e));
    });
  };
  const same = (s: Repeat["sites"][number]) => !s.differs.length;
  return (
    <div className="ed-stage-in ed-stage-in--aside" data-testid="library-repeat">
      <header className="ed-lc-top ed-lc-top--two">
        <h2>{words(repeat.name)}</h2>
        <span>Built {repeat.sites.length} separate times. Untick any you want to leave alone.</span>
      </header>
      <Previews className="ed-lc-sites">
        {repeat.sites.map((s) => (
          <div key={s.src} data-off={off.has(s.src) ? "" : undefined}>
            <label>
              <input
                type="checkbox"
                checked={!off.has(s.src)}
                onChange={(e) => {
                  const next = new Set(off);
                  if (e.target.checked) next.delete(s.src);
                  else next.add(s.src);
                  setOff(next);
                }}
              />
              <span title={s.src}>{fileWord(s.file)}</span>
              {same(s) ? (
                <em>
                  <svg viewBox="0 0 16 16" aria-hidden="true">
                    <path d="m3.5 8.5 3 3 6-7" />
                  </svg>
                  Same
                </em>
              ) : (
                <em data-differs="">Its own {s.differs.map((d) => words(d.name).toLowerCase()).join(", ")}</em>
              )}
            </label>
            <Tile cell={{ key: s.src, id: s.src }} alone={s.words || `Line ${s.src.split(":").at(-2)} of ${s.file}`} />
          </div>
        ))}
      </Previews>
      <Aside label="New component" tabs={["New component", "Code"]} tab={tab} onTab={setTab} testId="library-repeat-aside">
        {tab === "Code" ? (
          <pre className="ed-la-code">
            {`<${tag ?? repeat.name}${repeat.fields.map((f) => ` ${f.name}`).join("")} />\n\nUsed in place of:\n\n${sites.map((s) => `${s.src}\n  <${repeat.tag}>${s.words ? ` ${s.words}` : ""}`).join("\n\n")}`}
          </pre>
        ) : (
          <div className="ed-la-scroll">
            <div className="ed-la-sec">
              <h4>
                <label htmlFor="ed-rep-name">Name</label>
              </h4>
              <input id="ed-rep-name" className="ed-la-input" value={name} onChange={(e) => setName(e.target.value)} />
              {!tag && <p className="ed-lib-err">Start the name with a letter.</p>}
            </div>
            {!!changes.length && (
              <div className="ed-la-sec">
                <h4>What changes each time</h4>
                {changes.map((f) => (
                  <div key={f.at} className="ed-la-field">
                    <span>{words(f.name)}</span>
                    <output title={f.value}>{f.value}</output>
                  </div>
                ))}
              </div>
            )}
            <div className="ed-la-sec">
              <h4>After this</h4>
              <p>
                {sites.length} {sites.length === 1 ? "place" : "places"} in {files} {files === 1 ? "file" : "files"} of {project ?? "your project"} use one{" "}
                {name.trim() || "component"}.
                <br />
                They look the same as now.
              </p>
            </div>
          </div>
        )}
        {libraryEdits && (
          <div className="ed-la-foot">
            {problem && (
              <p className="ed-lib-err" role="alert">
                {problem}
              </p>
            )}
            <button
              type="button"
              className="ed-lib-btn ed-lib-btn--ink"
              disabled={busy || !tag || !sites.length}
              onClick={() =>
                run(
                  libraryEdits
                    .makeComponent({ sites: sites.map((s) => s.src), name: tag!, fields: [] })
                    .then((r) => api.getState().go({ at: "component", id: `${r.componentFile}#${r.name}` })),
                  () => undefined,
                )
              }
            >
              {busy ? "Making it…" : "Make component"}
            </button>
            <button
              type="button"
              className="ed-lib-btn"
              disabled={busy}
              onClick={() =>
                run(libraryEdits.notComponent(repeat.id), () => {
                  const left = (api.getState().repeats ?? []).filter((r) => r.id !== repeat.id);
                  api.setState({ repeats: left });
                  api.getState().go(left.length ? { at: "repeats", id: left[0]!.id } : { at: "everything" });
                })
              }
            >
              Not a component
            </button>
          </div>
        )}
      </Aside>
    </div>
  );
}
