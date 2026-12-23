/**
 * Add a library: the well-known ones, what adding each does to this project, and which one new screens are made with.
 * Nothing happens until Add is pressed; adding is one step that can be undone, and pages that exist are left alone.
 */
import { useEffect, useRef, useState } from "react";
import { PanelSearch } from "../panels/PanelParts.js";
import { useCommands, useSession } from "../stores.js";
import type { KnownLibrary } from "./commands.js";
import { useLibrary, useLibraryApi } from "./libraryView.js";

/** How each one is known: its main color and corner, and a line. */
const KNOWN: Record<string, { color: string; corner: number; line: string }> = {
  shadcn: { color: "#18181b", corner: 8, line: "Copied into your code, easy to change" }, // allow-raw-hex: shadcn/ui's own color, data
  mui: { color: "#1976d2", corner: 4, line: "Google's Material look" }, // allow-raw-hex: Material UI's own color, data
  radix: { color: "#3e63dd", corner: 6, line: "Quiet and accessible" }, // allow-raw-hex: Radix Themes' own color, data
  mantine: { color: "#228be6", corner: 4, line: "A big set, good for dashboards" }, // allow-raw-hex: Mantine's own color, data
  chakra: { color: "#27272a", corner: 4, line: "Simple parts you can restyle" }, // allow-raw-hex: Chakra UI's own color, data
  heroui: { color: "#006fee", corner: 12, line: "Rounded and friendly" }, // allow-raw-hex: HeroUI's own color, data
  antd: { color: "#1677ff", corner: 6, line: "Compact, made for business apps" }, // allow-raw-hex: Ant Design's own color, data
  "react-aria": { color: "#4f46e5", corner: 7, line: "No look of its own, so it takes yours" }, // allow-raw-hex: React Aria's own color, data
};
const OWN = "own";

export function AddLibrary() {
  const api = useLibraryApi();
  const { library, libraryEdits } = useCommands();
  const project = useSession((s) => s.project);
  const parts = useLibrary((s) => s.data?.parts.length ?? 0);
  const ref = useRef<HTMLDialogElement>(null);
  const [known, setKnown] = useState<{ libraries: KnownLibrary[]; newScreens: string | null } | null>(null);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string>("shadcn");
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ text: string; err?: boolean } | null>(null);
  const close = () => api.setState({ adding: false });
  const read = () => library!.libraries().then(setKnown, (e: unknown) => setSaid({ text: e instanceof Error ? e.message : String(e), err: true }));
  useEffect(() => {
    const el = ref.current;
    const from = document.activeElement;
    el?.showModal();
    void read();
    return () => {
      el?.close();
      if (from instanceof HTMLElement && from.isConnected) from.focus();
    };
  }, []);
  const own = project ? `${project}'s own` : "Your own";
  const q = query.trim().toLowerCase();
  const list = (known?.libraries ?? []).filter((l) => !q || l.name.toLowerCase().includes(q) || l.packages.some((p) => p.includes(q)));
  const lib = known?.libraries.find((l) => l.id === picked);
  const current = (known?.newScreens ?? OWN) === picked;
  const work = (what: Promise<unknown>, done: string) => {
    setBusy(true);
    setSaid(null);
    what
      .then(
        () => setSaid({ text: done }),
        (e: unknown) => setSaid({ text: e instanceof Error ? e.message : String(e), err: true }),
      )
      .then(read)
      .finally(() => setBusy(false));
  };
  const pick = (id: string) => {
    if (busy) return;
    setPicked(id);
    setSaid(null);
  };
  const name = lib?.name ?? own;
  const lines = lib
    ? lib.inUse
      ? ["Already in this project"]
      : lib.blocked
        ? []
        : lib.plan
    : [`${parts} ${parts === 1 ? "component" : "components"}, already in use`];
  return (
    <dialog
      ref={ref}
      className="ed-add"
      aria-labelledby="ed-add-t"
      data-testid="library-add-dialog"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
      onKeyDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.target === ref.current && !busy && close()}
    >
      <div className="ed-add-in">
        <div className="ed-add-list">
          <h2 id="ed-add-t">Add a library</h2>
          <p>Optional. Your own keeps working.</p>
          <PanelSearch value={query} onChange={setQuery} label="Search libraries" testid="library-add-search" />
          <div className="ed-add-rows">
            {!q && (
              <button type="button" aria-pressed={picked === OWN} onClick={() => pick(OWN)}>
                <i style={{ background: "var(--sel)", borderRadius: 8 }} />
                <b>{own}</b>
                <small>
                  {parts} {parts === 1 ? "component" : "components"}, already in use
                </small>
                <em>In use</em>
              </button>
            )}
            {list.map((l) => (
              <button key={l.id} type="button" aria-pressed={picked === l.id} onClick={() => pick(l.id)} data-testid={`library-add-${l.id}`}>
                <i style={{ background: KNOWN[l.id]?.color, borderRadius: KNOWN[l.id]?.corner }} />
                <b>{l.name}</b>
                <small>{KNOWN[l.id]?.line}</small>
                {l.inUse && <em>In use</em>}
              </button>
            ))}
            {known && q && !list.length && <p>No library here is called "{query.trim()}".</p>}
          </div>
        </div>
        <div className="ed-add-one">
          <h3>{name}</h3>
          <p>{lib ? KNOWN[lib.id]?.line : "What your pages are made of today"}</p>
          {known && (
            <>
              {lib?.blocked && (
                <p className="ed-add-no" role="status">
                  {lib.blocked}
                </p>
              )}
              {!!lines.length && (
                <>
                  <h4>{lib && !lib.inUse ? "What adding it does" : "In this project"}</h4>
                  <ul>
                    {lines.map((l) => (
                      <li key={l}>{l}</li>
                    ))}
                  </ul>
                </>
              )}
              {!lib?.blocked && (
                <>
                  <h4>Used for</h4>
                  <div className="ed-add-for">
                    <b>New screens and prototypes</b>
                    <span>{current ? `Claude makes them with ${lib ? name : "your own components"}. ` : ""}Pages you already have stay as they are.</span>
                  </div>
                </>
              )}
              {lib && (
                <a href={lib.docs} target="_blank" rel="noreferrer">
                  See how {lib.name} looks on its website
                </a>
              )}
            </>
          )}
          <footer>
            {(said || busy) && (
              <p role={said?.err ? "alert" : "status"} className={said?.err ? "ed-lib-err" : undefined} data-testid="library-add-said">
                {said?.text ?? "Working on it. This can take a minute."}
              </p>
            )}
            <button type="button" className="ed-lib-btn" onClick={close} disabled={busy}>
              {said && !said.err ? "Done" : "Cancel"}
            </button>
            {known && lib && !lib.inUse && !lib.blocked && (
              <button
                type="button"
                className="ed-lib-btn ed-lib-btn--ink"
                disabled={busy}
                onClick={() => work(libraryEdits!.add(lib.id), `${lib.name} is in your project. You can undo this in History.`)}
              >
                Add {lib.name}
              </button>
            )}
            {known && (!lib || lib.inUse) && !current && (
              <button
                type="button"
                className="ed-lib-btn ed-lib-btn--ink"
                disabled={busy}
                onClick={() => work(libraryEdits!.setNewScreens(lib?.id ?? null), `New screens now use ${lib ? name : "your own components"}.`)}
              >
                Use it for new screens
              </button>
            )}
          </footer>
        </div>
      </div>
    </dialog>
  );
}
