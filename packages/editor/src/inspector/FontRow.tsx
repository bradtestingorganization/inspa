/**
 * The font of what is picked, and the list to change it from: the fonts the project has, then Google Fonts, then a font
 * file of the person's own. A font the project doesn't have is added to its stylesheet first, as a step of its own.
 */
import "./font.css";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { SearchGlyph } from "../panels/icons.js";
import type { LibFont } from "../panels/commands.js";
import { usePresence } from "../sheets/Sheet.js";
import { useCommands } from "../stores.js";
import { Popover } from "../surfaces/Popover.js";
import type { Token } from "./fieldModel.js";
import { familyOf, fontFile, fontName, fontTokens, normStack } from "./fontModel.js";
import { readBase64 } from "./readFile.js";

const KINDS: Record<string, string> = { "sans-serif": "Sans", serif: "Serif", display: "Display", handwriting: "Handwriting", monospace: "Mono" };
const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function FontRow({
  stack,
  tokens,
  onPick,
}: {
  /** The font as the page has it; null: what is picked differs. */
  stack: string | null;
  tokens: readonly Token[];
  /** Left out: it can't be changed here. */
  onPick?: ((font: Token) => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const { shown, closing } = usePresence(open || null);
  const button = useRef<HTMLButtonElement>(null);
  const anchor = useCallback(() => button.current, []);
  const name = stack === null ? "Mixed" : familyOf(stack) || "Not set";
  return (
    <>
      <button
        ref={button}
        type="button"
        className="v-f ed-font"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Font: ${name}`}
        disabled={!onPick}
        data-testid="editor-design-font"
        onClick={() => setOpen(!open)}
      >
        <span className="k">Font</span>
        <span className="val">{name}</span>
        <svg
          className="u"
          viewBox="0 0 16 16"
          width="12"
          height="12"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.5}
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M4 6l4 4 4-4" />
        </svg>
      </button>
      {shown &&
        onPick &&
        // Over the panel, not in it: the panel cuts off what is taller than the room above or below the button.
        createPortal(
          <Popover
            anchor={anchor}
            label="Fonts"
            role="dialog"
            side="r"
            liquid
            closing={closing}
            testId="editor-fonts"
            className="ed-fonts"
            keepOpenOn=".ed-font"
            onClose={(refocus) => {
              setOpen(false);
              if (refocus) button.current?.focus();
            }}
          >
            <Fonts
              stack={stack}
              own={fontTokens(tokens)}
              onPick={(font) => {
                setOpen(false);
                button.current?.focus();
                if (stack === null || normStack(font.value) !== normStack(stack)) onPick(font);
              }}
            />
          </Popover>,
          button.current?.closest<HTMLElement>("[data-editor]") ?? document.body,
        )}
    </>
  );
}

function Fonts({ stack, own, onPick }: { stack: string | null; own: readonly Token[]; onPick: (font: Token) => void }) {
  const { panels } = useCommands();
  const [query, setQuery] = useState("");
  const [library, setLibrary] = useState<readonly LibFont[]>([]);
  const [adding, setAdding] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const search = panels?.searchFonts;
  const add = panels?.addFont;
  useEffect(() => {
    if (!search || !add) return;
    let live = true;
    search(query).then(
      (fonts) => live && setLibrary(fonts),
      () => live && setLibrary([]),
    );
    return () => {
      live = false;
    };
  }, [search, add, query]);

  const q = query.trim().toLowerCase();
  const mine = own.filter((t) => !q || fontName(t).toLowerCase().includes(q) || t.name.toLowerCase().includes(q));
  const has = new Set(own.map((t) => fontName(t).toLowerCase()));
  const more = library.filter((f) => !has.has(f.family.toLowerCase()));
  const get = async (family: string, work: () => ReturnType<NonNullable<typeof add>>) => {
    setAdding(family);
    setNote(null);
    try {
      const font = await work();
      onPick({ name: font.token, value: font.value });
    } catch (e) {
      setNote(said(e));
      setAdding(null);
    }
  };
  const upload = (f: File | undefined) => {
    if (!f) return;
    const font = fontFile(f.name);
    if (!font) return setNote("Pick a font file: .woff2, .woff, .ttf or .otf.");
    void get(font.family, async () => add!({ source: "local", ...font, data: await readBase64(f) }));
  };
  return (
    <div
      className="ed-fonts-in"
      aria-busy={adding !== null}
      onKeyDown={(e) => {
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        const rows = [...(list.current?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? [])];
        const next = rows[rows.indexOf(document.activeElement as HTMLElement) + (e.key === "ArrowDown" ? 1 : -1)];
        if (!next) return;
        e.preventDefault();
        next.focus();
      }}
    >
      <label className="v-search">
        <SearchGlyph />
        <input
          autoFocus
          type="search"
          value={query}
          placeholder="Search fonts"
          aria-label="Search fonts"
          autoComplete="off"
          spellCheck={false}
          data-testid="editor-fonts-search"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || !q) return;
            e.preventDefault();
            // The rows of the search before stay until the new ones are here: only one that fits the words is meant.
            const rows = [...(list.current?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? [])];
            rows.find((r) => r.querySelector(".ed-li-t")?.textContent?.toLowerCase().includes(q))?.click();
          }}
        />
      </label>
      <div ref={list} className="ed-fonts-list">
        {mine.length > 0 && <p className="ed-label">In this project</p>}
        {mine.map((t) => (
          <button
            key={t.name}
            type="button"
            className="ed-li"
            aria-pressed={stack !== null && normStack(t.value) === normStack(stack)}
            disabled={adding !== null}
            data-testid="editor-fonts-own"
            onClick={() => onPick(t)}
          >
            <span className="ed-li-t">{fontName(t)}</span>
            <span className="ed-li-r">{t.name.replace(/^--(font-)?/, "")}</span>
          </button>
        ))}
        {more.length > 0 && <p className="ed-label">Google Fonts</p>}
        {more.map((f) => (
          <button
            key={f.family}
            type="button"
            className="ed-li"
            disabled={adding !== null}
            data-testid="editor-fonts-google"
            onClick={() => void get(f.family, () => add!({ source: "google", family: f.family, category: f.category }))}
          >
            <span className="ed-li-t">{f.family}</span>
            <span className="ed-li-r">{adding === f.family ? "Adding…" : KINDS[f.category]}</span>
          </button>
        ))}
        {!mine.length && !more.length && <p className="ed-quiet">No font here is called that. You can use a file of it.</p>}
      </div>
      {note && (
        <p className="ed-fonts-note" role="alert">
          {note}
        </p>
      )}
      {add && (
        <button
          type="button"
          className="ip-kit-btn ip-kit-btn--sm"
          disabled={adding !== null}
          data-testid="editor-fonts-file"
          onClick={() => file.current?.click()}
        >
          Use a font file…
        </button>
      )}
      <input ref={file} type="file" hidden accept=".woff2,.woff,.ttf,.otf" aria-label="Font file" onChange={(e) => upload(e.target.files?.[0])} />
    </div>
  );
}
