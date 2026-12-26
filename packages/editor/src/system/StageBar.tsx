/**
 * The bar over the library's screens: where you are and the way back, the parts of the library, what the pages build by
 * hand more than once, search, and New.
 */
import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import "../panels/library.css";
import "../panels/commands.js";
import { useCommands, useSession, useViewApi } from "../stores.js";
import { Popover } from "../surfaces/Popover.js";
import { panelLink } from "../panels/panelLink.js";
import { PanelSearch } from "../panels/PanelParts.js";
import type { Repeat } from "./commands.js";
import { hexOf, useLibrary, useLibraryApi, type LibrarySection } from "./libraryView.js";
import { newTokenName, words } from "./model.js";

// allow-raw-hex: an example of what to type, not a style
const EXAMPLE_COLOR = "#4f46e5";

const SECTIONS: ReadonlyArray<{ id: LibrarySection; label: string }> = [
  { id: "components", label: "Components" },
  { id: "colors", label: "Colors" },
  { id: "text", label: "Text" },
  { id: "spacing", label: "Spacing" },
];

export function LibraryBack() {
  const { go } = useLibraryApi().getState();
  return (
    <button type="button" className="ed-lib-back" onClick={() => go({ at: "everything" })} data-testid="library-back">
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M10 3.5 5.5 8l4.5 4.5" />
      </svg>
      Library
    </button>
  );
}

export function StageBar() {
  const api = useLibraryApi();
  const { libraryEdits } = useCommands();
  const at = useLibrary((s) => s.at);
  const name = useLibrary((s) => (s.at.at === "component" ? s.data?.parts.find((p) => p.id === (s.at as { id: string }).id)?.name : undefined));
  const query = useLibrary((s) => s.query);
  const repeats = useLibrary((s) => s.repeats);
  const project = useSession((s) => s.project);
  const { go } = api.getState();
  const all = at.at === "everything";
  return (
    <header className="ed-stage-bar" data-testid="library-bar">
      {!all && <LibraryBack />}
      <h2>
        {all
          ? `${project ? `${project}'s` : "Your"} library`
          : at.at === "repeats"
            ? "Repeated by hand"
            : at.at === "new"
              ? "New component"
              : name
                ? words(name)
                : ""}
      </h2>
      {all && !query && (
        <nav aria-label="Parts of the library">
          {SECTIONS.map((s) => (
            <button
              key={s.id}
              type="button"
              className="ed-lib-btn ed-lib-btn--sm ed-lib-btn--ghost"
              onClick={() => go({ at: "everything", section: s.id })}
              data-testid={`library-${s.id}`}
            >
              {s.label}
            </button>
          ))}
        </nav>
      )}
      <span className="grow" />
      {all && !!repeats?.length && (
        <button
          type="button"
          className="ed-lib-btn ed-lib-btn--sm ed-lib-btn--ghost"
          data-testid="library-repeats"
          onClick={() => go({ at: "repeats", id: repeats[0]!.id })}
        >
          {repeats.length} repeated by hand
        </button>
      )}
      {all && <PanelSearch value={query} onChange={(q) => api.setState({ query: q })} label="Find a component or style" testid="library-search" />}
      {libraryEdits && <NewButton />}
    </header>
  );
}

/** What a repeat is, in a line: its words, or what it is made of. */
const repeatLine = (r: Repeat) => r.sites.find((s) => s.words)?.words ?? `Built ${r.sites.length} times`;

/** Everything built more than once, to pick from. */
export function RepeatList({ open }: { open?: string }) {
  const repeats = useLibrary((s) => s.repeats);
  const go = useLibraryApi().getState().go;
  if (!repeats) return <p className="ed-lc-none">Looking through your pages…</p>;
  if (!repeats.length) return <p className="ed-lc-none">Nothing on your pages is built more than once.</p>;
  return (
    <div className="ed-lib-reps" data-testid="library-repeat-list">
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

/** New: the ways a library grows. */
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
          // Over the whole window: the screen under it scrolls.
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
        // The run is followed in the chat, beside the component.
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
