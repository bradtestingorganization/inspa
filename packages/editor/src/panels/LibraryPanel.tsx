/**
 * The Library panel: everything in the project's own library, by name. Pick a component, a color, a text style or a
 * space and its screen opens beside it (system/LibraryStage.tsx). Below: what the pages build by hand more than once,
 * and Add a library. Two other lists take its place: the components as tiles to put on a page (libraryInsert.tsx), and
 * the repeats.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import "./library.css";
import { useCommands, useSession, useViewApi } from "../stores.js";
import { Popover } from "../surfaces/Popover.js";
import type { LibraryPart, Repeat } from "../system/commands.js";
import { LibraryLogo } from "../system/LibraryLogo.js";
import { hexOf, useLibrary, useLibraryApi, useShownParts, useStyles, type LibraryAt, type LibrarySection } from "../system/libraryView.js";
import { newTokenName, textName, words, type LibraryStyle } from "../system/model.js";
import "./commands.js";
import { panelLink } from "./panelLink.js";
import { InsertView } from "./libraryInsert.js";
import { Marked, PanelError, PanelSearch, PanelState, Skeleton } from "./PanelParts.js";

// allow-raw-hex: an example of what to type, not a style
const EXAMPLE_COLOR = "#4f46e5";

export function LibraryPanel() {
  const api = useLibraryApi();
  const view = useViewApi();
  const at = useLibrary((s) => s.at);
  const { library, libraryEdits } = useCommands();
  const data = useLibrary((s) => s.data);
  const shown = useShownParts();
  const error = useLibrary((s) => s.error);
  const project = useSession((s) => s.project);
  const [query, setQuery] = useState("");
  const go = api.getState().go;
  // The screens over the canvas come and go with this panel.
  useEffect(() => {
    api.setState({ open: true });
    // Picking a part goes on when the right panel folds this one in a narrow window.
    return () => api.setState((s) => ({ open: false, making: s.making && panelLink(view)?.getState().folded === "library" }));
  }, [api, view]);
  useEffect(() => setQuery(""), [at.at]);

  if (!library) return <PanelState title="The library isn't available here" testid="library-none" />;
  const back = (title: string) => (
    <header className="v-ph ed-lib-ph">
      <button type="button" className="ed-lib-back" onClick={() => go({ at: "everything" })} data-testid="library-back">
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M10 3.5 5.5 8l4.5 4.5" />
        </svg>
        Library
      </button>
      <h2 className="ed-ph-t">
        <b>{title}</b>
      </h2>
      {title === "Your components" && libraryEdits && <NewButton />}
    </header>
  );
  if (error && !data) return <PanelError title="Couldn't read your library" message={error} onRetry={() => api.setState({ error: null })} />;
  if (at.at === "repeats") {
    return (
      <>
        {back("Repeated by hand")}
        <RepeatList open={at.id} />
        <p className="ed-lib-hint">Inspa looks through your pages for things built more than once. Turning them into components is how a library grows.</p>
      </>
    );
  }
  const insert = at.at === "insert";
  return (
    <>
      {insert ? (
        back("Your components")
      ) : (
        <header className="v-ph ed-lib-ph">
          <h2 className="ed-ph-t">
            <b>{project ? `${project}'s` : "Your"} library</b>
          </h2>
          {libraryEdits && <NewButton />}
        </header>
      )}
      <PanelSearch value={query} onChange={setQuery} label={insert ? "Find a component" : "Find a component or style"} testid="library-search" />
      {!data ? <Skeleton label="Your library" thumb={false} /> : insert ? <InsertView query={query} /> : <Everything at={at} query={query} parts={shown} />}
      {!insert && (
        <div className="ed-lib-foot">
          <RepeatCard />
          {libraryEdits && (
            <button type="button" className="ed-lib-btn" onClick={() => api.setState({ adding: true })} data-testid="library-add">
              Add a library
            </button>
          )}
        </div>
      )}
    </>
  );
}

const SECTIONS: ReadonlyArray<{ id: LibrarySection; label: string }> = [
  { id: "components", label: "Components" },
  { id: "colors", label: "Colors" },
  { id: "text", label: "Text styles" },
  { id: "spacing", label: "Spacing and corners" },
];

function Everything({ at, query, parts }: { at: LibraryAt; query: string; parts: readonly LibraryPart[] }) {
  const go = useLibraryApi().getState().go;
  const styles = useStyles();
  const uses = useLibrary((s) => s.data!.uses);
  const groups = useLibrary((s) => s.data!.groups);
  const open = at.at === "component" ? parts.find((p) => p.id === at.id)?.library : at.at === "library" ? at.id : undefined;
  const q = query.trim().toLowerCase();
  const by: Record<Exclude<LibrarySection, "components">, LibraryStyle[]> = {
    colors: styles.colors,
    text: styles.text,
    spacing: [...styles.spacing, ...styles.corners],
  };
  const current = at.at === "style" ? at.name : at.at === "component" ? at.id : null;
  const holds = (id: LibrarySection) =>
    at.at === "everything"
      ? at.section === id
      : id === "components"
        ? at.at === "component" && !open
        : at.at === "style" && by[id].some((s) => s.token.name === current);
  const hit = (label: string) => !q || label.toLowerCase().includes(q);
  const own = parts.filter((p) => !p.library);
  const partRows = (list: readonly LibraryPart[]) =>
    list
      .filter((p) => hit(p.name) || hit(words(p.name)))
      .map((p) => (
        <Row
          key={p.id}
          on={current === p.id}
          label={words(p.name)}
          name={p.name}
          n={p.uses}
          query={query}
          onPick={() => go({ at: "component", id: p.id })}
          mark={<Diamond />}
        />
      ));
  const rows = (id: LibrarySection): ReactNode[] =>
    id === "components"
      ? partRows(own)
      : by[id]
          .filter((s) => hit(s.label) || (id === "text" && hit(textName(s.label))))
          .map((s) => (
            <Row
              key={s.token.name}
              on={current === s.token.name}
              label={id === "text" ? textName(s.label) : s.label}
              n={id === "colors" ? (uses[s.token.name]?.n ?? 0) : s.px!}
              query={query}
              onPick={() => go({ at: "style", name: s.token.name })}
              mark={id === "colors" ? <span className="ed-lib-sw" style={{ background: s.value }} /> : null}
            />
          ));
  const shown = SECTIONS.map((s) => ({ ...s, open: !!q || holds(s.id), rows: q || holds(s.id) ? rows(s.id) : [] })).filter((s) => !q || s.rows.length);
  const libraries = groups
    .map((g) => ({ ...g, parts: parts.filter((p) => p.library === g.id) }))
    .map((g) => ({ ...g, rows: q || open === g.id ? partRows(g.parts) : [] }))
    .filter((g) => !q || g.rows.length);
  return (
    <div className="ed-lib-scroll" data-testid="library-list">
      {!q && (
        <button type="button" className="ed-lib-row" aria-current={at.at === "everything" && !at.section} onClick={() => go({ at: "everything" })}>
          Everything
        </button>
      )}
      {q && !shown.length && !libraries.length && <p className="ed-lib-hint">Nothing in your library matches "{query.trim()}".</p>}
      {[...shown.filter((s) => s.id === "components"), ...libraries, ...shown.filter((s) => s.id !== "components")].map((s) =>
        "docs" in s ? (
          <div key={s.id} role="group" aria-label={s.name}>
            <button
              type="button"
              className="ed-lib-row"
              aria-expanded={!!q || open === s.id}
              aria-current={at.at === "library" && at.id === s.id}
              onClick={() => go(at.at === "library" && at.id === s.id ? { at: "everything" } : { at: "library", id: s.id })}
              data-testid={`library-of-${s.id}`}
            >
              <LibraryLogo id={s.id} size={16} />
              {s.name}
              <span className="n">{s.parts.length}</span>
            </button>
            {s.rows}
          </div>
        ) : (
          <div key={s.id} role="group" aria-label={s.label}>
            <button
              type="button"
              className="ed-lib-row"
              aria-expanded={s.open}
              aria-current={at.at === "everything" && at.section === s.id}
              onClick={() => go(at.at === "everything" && at.section === s.id ? { at: "everything" } : { at: "everything", section: s.id })}
              data-testid={`library-${s.id}`}
            >
              {s.label}
              <span className="n">{s.id === "components" ? own.length : by[s.id].length}</span>
            </button>
            {s.rows}
          </div>
        ),
      )}
    </div>
  );
}

function Row({
  on,
  label,
  name = label,
  n,
  query,
  mark,
  onPick,
}: {
  on: boolean;
  label: string;
  name?: string;
  n: number;
  query: string;
  mark: ReactNode;
  onPick: () => void;
}) {
  return (
    <button type="button" className="ed-lib-row ed-lib-row--in" aria-current={on} onClick={onPick} data-testid="library-row" data-name={name}>
      {mark}
      <span className="t">
        <Marked text={label} query={query} />
      </span>
      <span className="n">{n}</span>
    </button>
  );
}

export function Diamond() {
  return (
    <svg className="ed-lib-dia" viewBox="0 0 12 12" aria-hidden="true">
      <path d="M6 1 11 6 6 11 1 6z" />
    </svg>
  );
}

function RepeatCard() {
  const repeats = useLibrary((s) => s.repeats);
  const go = useLibraryApi().getState().go;
  if (!repeats?.length) return null;
  return (
    <div className="ed-lib-card" data-testid="library-repeats">
      <span>
        <b>
          {repeats.length} {repeats.length === 1 ? "thing" : "things"} repeated by hand
        </b>
        {repeats.length === 1 ? "It could be a component" : "They could be components"}
      </span>
      <button type="button" className="ed-lib-btn ed-lib-btn--in" onClick={() => go({ at: "repeats", id: repeats[0]!.id })}>
        See
      </button>
    </div>
  );
}

/** What a repeat is, in a line: its words, or what it is made of. */
const repeatLine = (r: Repeat) => r.sites.find((s) => s.words)?.words ?? `Built ${r.sites.length} times`;

function RepeatList({ open }: { open?: string }) {
  const repeats = useLibrary((s) => s.repeats);
  const go = useLibraryApi().getState().go;
  if (!repeats) return <Skeleton label="Looking through your pages" thumb={false} />;
  return (
    <div className="ed-lib-scroll" data-testid="library-repeat-list">
      {!repeats.length && <p className="ed-lib-hint">Nothing on your pages is built more than once.</p>}
      {repeats.map((r) => (
        <button key={r.id} type="button" className="ed-lib-rep" aria-current={r.id === open} onClick={() => go({ at: "repeats", id: r.id })}>
          <b>{words(r.name)}</b>
          <span className="n">{r.sites.length}</span>
          <small>{repeatLine(r)}</small>
        </button>
      ))}
    </div>
  );
}

/** New: the four ways a library grows. */
function NewButton() {
  const api = useLibraryApi();
  const panels = useCommands().panels;
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState<"menu" | "ask" | "style" | null>(null);
  const close = (refocus: boolean) => {
    setOpen(null);
    if (refocus) button.current?.focus();
  };
  const item = (label: string, line: string, run: () => void) => (
    <button type="button" role="menuitem" className="ed-lib-new" onClick={run}>
      <b>{label}</b>
      <small>{line}</small>
    </button>
  );
  return (
    <>
      <button
        ref={button}
        type="button"
        className="ed-lib-btn ed-lib-btn--sm"
        aria-haspopup="menu"
        aria-expanded={!!open}
        onClick={() => setOpen(open ? null : "menu")}
        data-testid="library-new"
      >
        New
      </button>
      {open &&
        createPortal(
          <Popover
            key={open}
            anchor={() => button.current}
            label="Add to your library"
            role={open === "menu" ? "menu" : "dialog"}
            onClose={close}
            className="ed-lib-pop"
            keepOpenOn="[data-testid=library-new]"
          >
            {open === "menu" ? (
              <>
                {item("Ask for a component", "Claude builds it from your styles", () => setOpen("ask"))}
                {item("Component from a page", "Pick something you already have", () => {
                  close(false);
                  api.setState({ making: true });
                })}
                {panels?.addToken && item("Color or text style", "Shows up in every color and text menu", () => setOpen("style"))}
                {item("Add a library", "shadcn/ui, Material UI and others", () => {
                  close(false);
                  api.setState({ adding: true });
                })}
              </>
            ) : open === "ask" ? (
              <AskForm onDone={() => close(false)} />
            ) : (
              <StyleForm onDone={() => close(false)} />
            )}
          </Popover>,
          // Over the whole window: the panel clips what reaches past its edge.
          button.current!.closest(".ed") ?? document.body,
        )}
    </>
  );
}

function AskForm({ onDone }: { onDone: () => void }) {
  const api = useLibraryApi();
  const view = useViewApi();
  const { libraryEdits } = useCommands();
  const last = useSession((s) => s.steps.at(-1)?.n ?? 0);
  const [text, setText] = useState("");
  return (
    <form
      className="ed-lib-form"
      onSubmit={(e) => {
        e.preventDefault();
        const ask = text.trim();
        if (!ask) return;
        const before = api.getState().data?.parts.map((p) => p.id) ?? [];
        onDone();
        api.getState().go({ at: "new", ask, before, since: last });
        // The run is followed in the chat, and the component shows beside it.
        panelLink(view)?.getState().setOpen("chat");
        libraryEdits!.askForComponent(ask);
      }}
    >
      <label>
        <b>What should it do?</b>
        <textarea
          autoFocus
          rows={3}
          value={text}
          placeholder="A card that shows if a number went up or down since last month"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              e.currentTarget.form!.requestSubmit();
            }
          }}
        />
      </label>
      <button type="submit" className="ed-lib-btn ed-lib-btn--ink" disabled={!text.trim()}>
        Ask Claude
      </button>
    </form>
  );
}

function StyleForm({ onDone }: { onDone: () => void }) {
  const go = useLibraryApi().getState().go;
  const panels = useCommands().panels!;
  const tokens = useLibrary((s) => s.tokens);
  const [kind, setKind] = useState<"color" | "text">("color");
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="ed-lib-form"
      onSubmit={(e) => {
        e.preventDefault();
        const typed = newTokenName(name.trim().replace(/\s+/g, "-"));
        if (!typed) return setProblem("Start the name with a letter. Letters, numbers and dashes work.");
        // A name in the project's own style: Tailwind reads colors as --color-*, and sizes as --text-*.
        const own = tokens.filter((t) => t.file !== "tailwind");
        const prefix =
          kind === "color"
            ? own.some((t) => t.name.startsWith("--color-"))
              ? "color-"
              : ""
            : own.some((t) => t.name.startsWith("--font-size-"))
              ? "font-size-"
              : "text-";
        const full = `--${prefix}${typed.slice(2).replace(new RegExp(`^${prefix || "$^"}`), "")}`;
        if (tokens.some((t) => t.name === full)) return setProblem("There is one with that name already.");
        const v = kind === "text" && /^\d+$/.test(value.trim()) ? `${value.trim()}px` : value.trim();
        if (!CSS.supports(kind === "color" ? "color" : "font-size", v))
          return setProblem(kind === "color" ? `That isn't a color. Try ${EXAMPLE_COLOR}.` : "That isn't a size. Try 14.");
        setBusy(true);
        panels.addToken!({ name: full, value: v }).then(
          () => {
            onDone();
            go({ at: "style", name: full });
          },
          (err: unknown) => {
            setBusy(false);
            setProblem(err instanceof Error ? err.message : String(err));
          },
        );
      }}
    >
      <div className="v-seg ed-lib-seg">
        {(["color", "text"] as const).map((k) => (
          <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>
            {k === "color" ? "Color" : "Text size"}
          </button>
        ))}
      </div>
      <label>
        <b>Name</b>
        <input autoFocus value={name} placeholder={kind === "color" ? "brand" : "title"} spellCheck={false} onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        <b>{kind === "color" ? "Color" : "Size"}</b>
        <span className="ed-lib-pair">
          {kind === "color" && (
            <input
              type="color"
              aria-label="Pick the color"
              value={/^#[0-9a-f]{6}$/.test(hexOf(value)) ? hexOf(value) : hexOf("black")}
              onChange={(e) => setValue(e.target.value)}
            />
          )}
          <input value={value} placeholder={kind === "color" ? EXAMPLE_COLOR : "14"} spellCheck={false} onChange={(e) => setValue(e.target.value)} />
        </span>
      </label>
      {problem && (
        <p className="ed-lib-err" role="alert">
          {problem}
        </p>
      )}
      <button type="submit" className="ed-lib-btn ed-lib-btn--ink" disabled={busy || !name.trim() || !value.trim()}>
        Add it
      </button>
    </form>
  );
}
