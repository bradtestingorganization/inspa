/**
 * Make part of a page a component: pick it on the page, name it, say what can be different each time. When other pages
 * have one like it, they can be swapped too.
 */
import { useEffect, useState } from "react";
import { overlayLink } from "../layers/overlayLink.js";
import type { ElementRef } from "../overlay/selection.js";
import { useCommands, useDoc, useView, useViewApi } from "../stores.js";
import type { Repeat } from "./commands.js";
import { useLibrary, useLibraryApi } from "./libraryView.js";
import { words } from "./model.js";
import { componentName } from "./RepeatScreen.js";

const WIDTH = 344;

export function MakeComponent() {
  const api = useLibraryApi();
  const view = useViewApi();
  const { library } = useCommands();
  const [el, setEl] = useState<ElementRef | null>(null);
  const [piece, setPiece] = useState<{ src: string; repeat: Repeat | null; why?: string } | null>(null);
  const stop = () => api.setState({ making: false });

  useEffect(() => {
    view.getState().setTool("edit");
    const link = overlayLink(view);
    if (!link) return;
    setEl(link.store.getState().selection[0] ?? null);
    return link.store.subscribe((s) => setEl(s.selection[0] ?? null));
  }, [view]);
  // A component's own insides are its file's business: what is picked is its place on the page, and what is in it there.
  const parts = useLibrary((s) => s.data?.parts);
  const src = (el?.usage && parts?.some((p) => el.src?.startsWith(`${p.file}:`)) ? el.usage : el?.src) ?? null;
  useEffect(() => {
    if (!src) return;
    let live = true;
    library!.repeats(src).then(
      (r) => live && setPiece({ src, repeat: r[0] ?? null }),
      (e: unknown) => live && setPiece({ src, repeat: null, why: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [library, src]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      stop();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  if (!el || piece?.src !== src || !piece.repeat) {
    return (
      <div className="ed-lib-ask" role="status" data-testid="library-making">
        {!el
          ? "Pick the part of a page you want to use again."
          : piece?.src !== src
            ? "Looking at it…"
            : (piece.why ?? "This part can't be a component on its own. Pick what's around it, or something else.")}
        <button type="button" className="ed-lib-btn ed-lib-btn--sm" onClick={stop}>
          Cancel
        </button>
      </div>
    );
  }
  return <Form key={src} el={el} src={src!} repeat={piece.repeat} onDone={stop} />;
}

function Form({ el, src, repeat, onDone }: { el: ElementRef; src: string; repeat: Repeat; onDone: () => void }) {
  const api = useLibraryApi();
  const { libraryEdits } = useCommands();
  const camera = useView((s) => s.camera);
  const frame = useDoc((s) => s.frames.find((f) => f.id === el.frameId));
  const [name, setName] = useState(words(repeat.name));
  const [on, setOn] = useState<ReadonlySet<string>>(() => new Set(repeat.fields.filter((f) => f.needed).map((f) => f.at)));
  const [swap, setSwap] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const tag = componentName(name);
  const others = repeat.sites.filter((s) => s.src !== src);
  // Beside what is picked: under it, its right edges together, and always whole on the screen.
  const x = (frame ? camera.x + (frame.x + el.box.x + el.box.width) * camera.zoom : innerWidth) - WIDTH - 40;
  const y = frame ? camera.y + (frame.y + el.box.y + el.box.height) * camera.zoom + 10 : 80;
  const top = Math.max(72, Math.min(y, innerHeight - 480));
  const place = { left: Math.max(410, Math.min(x, innerWidth - WIDTH - 24)), top, maxHeight: innerHeight - top - 16 };
  // What only this one use says can stay as it is; what the page gives it, or what differs, has to be given.
  const needed = (at: string) => {
    const f = repeat.fields.find((q) => q.at === at)!;
    return f.needed && (swap || !others.length || !repeat.sites.some((s) => s.differs.some((d) => d.name === f.name)));
  };
  const make = () => {
    setBusy(true);
    setProblem(null);
    libraryEdits!
      .makeComponent({ sites: [src, ...(swap ? others.map((s) => s.src) : [])], name: tag!, fields: [...on], ...(frame ? { route: frame.route } : {}) })
      .then(
        (r) => {
          onDone();
          api.getState().go({ at: "component", id: `${r.componentFile}#${r.name}` });
        },
        (e: unknown) => {
          setBusy(false);
          setProblem(e instanceof Error ? e.message : String(e));
        },
      );
  };
  return (
    <form
      className="ed-lib-make"
      style={place}
      role="dialog"
      aria-label="Make this a component"
      data-testid="library-make"
      onSubmit={(e) => {
        e.preventDefault();
        if (tag && !busy) make();
      }}
    >
      <h2>Make this a component</h2>
      <p>Use it again on any page, and change it in one place.</p>
      <label className="ed-lib-lab">
        <b>Name</b>
        <input autoFocus className="ed-la-input" value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      {!!repeat.fields.length && (
        <fieldset>
          <legend>What can be different each time</legend>
          {repeat.fields.map((f) => (
            <label key={f.at} className="ed-lib-check">
              <input
                type="checkbox"
                checked={on.has(f.at) || needed(f.at)}
                disabled={needed(f.at)}
                onChange={(e) => {
                  const next = new Set(on);
                  if (e.target.checked) next.add(f.at);
                  else next.delete(f.at);
                  setOn(next);
                }}
              />
              {words(f.name)}
              {!/[<{]|&&|=>/.test(f.value) && <small>{f.value}</small>}
            </label>
          ))}
        </fieldset>
      )}
      {!!others.length && (
        <div className="ed-lib-card">
          <span>
            <b>
              {others.length} more {others.length === 1 ? "place has" : "places have"} one like this
            </b>
            <label className="ed-lib-check">
              <input type="checkbox" checked={swap} onChange={(e) => setSwap(e.target.checked)} />
              Swap them for the component too
            </label>
          </span>
          <button
            type="button"
            className="ed-lib-btn ed-lib-btn--in"
            onClick={() => {
              const known = api.getState().repeats ?? [];
              if (!known.some((r) => r.id === repeat.id)) api.setState({ repeats: [repeat, ...known] });
              api.getState().go({ at: "repeats", id: repeat.id });
            }}
          >
            Check them
          </button>
        </div>
      )}
      {(problem || !tag) && (
        <p className="ed-lib-err" role="alert">
          {problem ?? "Start the name with a letter."}
        </p>
      )}
      <span className="ed-lib-acts">
        <button type="button" className="ed-lib-btn" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" className="ed-lib-btn ed-lib-btn--ink" disabled={!tag || busy}>
          {busy ? "Making it…" : "Make component"}
        </button>
      </span>
    </form>
  );
}
