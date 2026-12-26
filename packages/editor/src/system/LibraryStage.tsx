/**
 * The Library's screens, in place of the pages and beside whatever the left panel shows. The library at a glance, one
 * component, a repeat and a new component cover the canvas; a color (StylePanel.tsx) and Insert leave the pages in view. Mounted once in the editor: it also reads
 * the library when it is first opened and again after every step.
 */
import { componentJsx } from "@inspa/protocol";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import "./stage.css";
import { compose } from "../composer/compose.js";
import { useDeletes } from "../deletes/deletes.js";
import type { Frame } from "../doc.js";
import { useThumb } from "../inspector/thumbs.js";
import { VariantForm } from "../inspector/VariantForm.js";
import { overlayLink } from "../layers/overlayLink.js";
import { panelLink } from "../panels/panelLink.js";
import { cardProps } from "../panels/libraryInsert.js";
import { useCommands, useDoc, useSession, useView, useViewApi } from "../stores.js";
import { toast } from "../surfaces/toasts.js";
import { AddLibrary } from "./AddLibrary.js";
import type { LibraryPart } from "./commands.js";
import { LibraryLogo } from "./LibraryLogo.js";
import { bytesOf, hexOf, useLibrary, useLibraryApi, type ChosenLook, usePart, useStyles } from "./libraryView.js";
import { MakeComponent } from "./MakeComponent.js";
import { kindTitle, kindWord, setProps, textName, usual, words, type LibraryStyle } from "./model.js";
import { RepeatList, StageBar } from "./StageBar.js";
import { Diamond, LibraryScreen, PartTiles, usesLine } from "./PartTiles.js";
import { Previews, Tile, type PreviewCell, type PreviewLook } from "./Previews.js";
import { RepeatScreen } from "./RepeatScreen.js";
import { StylePanel } from "./StylePanel.js";

export function LibraryStage() {
  const api = useLibraryApi();
  const view = useViewApi();
  const { library, panels } = useCommands();
  const open = useView((s) => s.canvas === "library");
  const inserting = useLibrary((s) => s.at.at === "insert");
  const at = useLibrary((s) => s.at);
  const group = useLibrary((s) => (s.at.at === "library" ? s.data?.groups.find((g) => g.id === (s.at as { id: string }).id) : undefined));
  const making = useLibrary((s) => s.making);
  const adding = useLibrary((s) => s.adding);
  const ready = useLibrary((s) => !!s.data);
  const error = useLibrary((s) => s.error);
  const step = useSession((s) => `${s.steps.length}:${s.cur}`);
  const home = useView((s) => s.sheet === "home");
  const wanted = open || inserting;
  useEffect(() => {
    if (!wanted || !library || error) return;
    let live = true;
    const load = panels?.loadTokens?.() ?? Promise.resolve({ tokens: [] });
    Promise.all([library.load(), load]).then(
      ([data, { tokens }]) => live && api.setState({ data, tokens }),
      (e: unknown) => live && api.setState({ error: e instanceof Error ? e.message : String(e) }),
    );
    library.repeats().then(
      (repeats) => live && api.setState({ repeats }),
      () => live && api.setState({ repeats: [] }),
    );
    return () => {
      live = false;
    };
  }, [api, library, panels, wanted, step, error]);

  const covers = open && !making && at.at !== "style" && !inserting;
  // A page picked from the chat, History or a search is on the frames.
  useEffect(() => {
    if (!covers) return;
    return view.subscribe((s, prev) => {
      if (
        (s.selected && s.selected !== prev.selected) ||
        (s.focusedFrame && s.focusedFrame !== prev.focusedFrame) ||
        (s.historyViewing && s.historyViewing !== prev.historyViewing)
      )
        s.setCanvas("frames");
    });
  }, [view, covers]);
  // Going back to the frames ends picking part of one.
  useEffect(() => {
    if (!open) api.setState({ making: false });
  }, [api, open]);

  if (!library || home) return null;
  return (
    <>
      {covers && ready && (
        <div
          className="ed-stage"
          key={at.at === "component" || at.at === "repeats" || at.at === "library" ? at.id : at.at}
          data-testid="library-stage"
          data-screen={at.at}
        >
          <StageBar />
          {at.at === "repeats" && <RepeatList open={at.id} />}
          {at.at === "everything" || (at.at === "library" && !group) ? (
            <Glance section={at.at === "everything" ? at.section : undefined} />
          ) : at.at === "library" ? (
            <LibraryScreen group={group!} />
          ) : at.at === "component" ? (
            <Component key={at.id} id={at.id} />
          ) : at.at === "repeats" ? (
            <RepeatScreen key={at.id} id={at.id} />
          ) : at.at === "new" ? (
            <NewComponent ask={at.ask} before={at.before} since={at.since} />
          ) : null}
        </div>
      )}
      {open && at.at === "style" && !making && <StylePanel key={at.name} name={at.name} />}
      {making && <MakeComponent />}
      {adding && <AddLibrary />}
    </>
  );
}

function Card({
  title,
  line,
  children,
  className,
  testId,
  id,
}: {
  title: string;
  line?: string;
  children: ReactNode;
  className?: string;
  testId?: string;
  id?: string;
}) {
  return (
    <section className={`ed-lc${className ? ` ${className}` : ""}`} aria-label={title} data-testid={testId} data-section={id}>
      <header>
        <h3>{title}</h3>
        {line && <span>{line}</span>}
      </header>
      {children}
    </section>
  );
}

/** The library at a glance. */
function Glance({ section }: { section?: string }) {
  const { go } = useLibraryApi().getState();
  const data = useLibrary((s) => s.data!);
  const query = useLibrary((s) => s.query.trim());
  const tokens = useLibrary((s) => s.tokens);
  const styles = useStyles();
  const hit = (...names: string[]) => !query || names.some((n) => n.toLowerCase().includes(query.toLowerCase()));
  const like = (list: readonly LibraryStyle[]) => list.filter((s) => hit(s.label, textName(s.label)));
  const [colors, text, spacing, corners] = [styles.colors, styles.text, styles.spacing, styles.corners].map(like) as [
    LibraryStyle[],
    LibraryStyle[],
    LibraryStyle[],
    LibraryStyle[],
  ];
  const found = data.parts.filter((p) => hit(p.name, words(p.name)));
  const own = found.filter((p) => !p.library);
  const groups = data.groups.filter((g) => hit(g.name) || found.some((p) => p.library === g.id));
  const none = !!query && !own.length && !groups.length && !(colors.length + text.length + spacing.length + corners.length);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (section) box.current?.querySelector(`[data-section="${section}"]`)?.scrollIntoView({ block: "start", behavior: "smooth" });
    else box.current?.parentElement?.scrollTo({ top: 0 });
  }, [section]);
  const family = tokens.find((t) => /^--font-(sans|body|family)$/.test(t.name) && t.file !== "tailwind")?.value;
  return (
    <div className="ed-stage-in" ref={box}>
      {none && <p className="ed-lc-none">Nothing in your library matches "{query}".</p>}
      {(!!own.length || (!query && !groups.length)) && (
        <Card title="Components" line="The real ones from your code. Click one to try it" testId="library-parts" id="components">
          {own.length ? (
            <PartTiles parts={own} />
          ) : (
            <p className="ed-lc-none">This project has no components of its own yet. Ask for one, or make one from a page.</p>
          )}
        </Card>
      )}
      {groups.map((g) => {
        const parts = (hit(g.name) ? data.parts : found).filter((p) => p.library === g.id);
        return (
          <section key={g.id} className="ed-lc" aria-label={g.name} data-testid="library-group-card" data-id={g.id}>
            <header className="ed-lc-lib">
              <LibraryLogo id={g.id} size={18} />
              <h3>{g.name}</h3>
              <button type="button" className="ed-lib-btn ed-lib-btn--sm" onClick={() => go({ at: "library", id: g.id })}>
                {g.missing.length ? `Add from ${g.missing.length} more` : "Open"}
              </button>
            </header>
            {!!parts.length && <PartTiles parts={parts} />}
          </section>
        );
      })}
      {!!colors.length && (
        <Card title="Colors" line="Click one to change it everywhere" testId="library-colors-card" id="colors">
          <div className="ed-lc-colors">
            {colors.map((c) => (
              <button
                key={c.token.name}
                type="button"
                onClick={() => go({ at: "style", name: c.token.name })}
                data-testid="library-color"
                data-name={c.token.name}
              >
                <span style={{ background: c.value }} />
                <b>{c.label}</b>
                <code>{hexOf(c.value)}</code>
              </button>
            ))}
          </div>
        </Card>
      )}
      <div className="ed-lc-two">
        {!!text.length && (
          <Card title="Text" id="text">
            <div className="ed-lc-text">
              {text.map((t) => (
                <StyleButton key={t.token.name} style={t}>
                  <span style={{ fontSize: Math.min(t.px!, 36), ...(family ? { fontFamily: family } : {}) }}>{textName(t.label)}</span>
                  <code>{t.px}</code>
                </StyleButton>
              ))}
            </div>
          </Card>
        )}
        {!!(spacing.length || corners.length) && (
          <Card title="Spacing and corners" id="spacing">
            <div className="ed-lc-space">
              <div>
                {spacing.map((s) => (
                  <StyleButton key={s.token.name} style={s}>
                    <code>{s.px}</code>
                    <i style={{ width: Math.min(s.px! * 4, 170) }} />
                  </StyleButton>
                ))}
              </div>
              <div className="ed-lc-corners">
                {corners.map((s) => (
                  <StyleButton key={s.token.name} style={s}>
                    <i style={{ borderRadius: s.px! }} />
                    <code>{s.px! > 99 ? s.label : `${s.label.replace(/^--/, "")} ${s.px}`}</code>
                  </StyleButton>
                ))}
              </div>
            </div>
          </Card>
        )}
      </div>
    </div>
  );
}

/** A style that can be opened, or, when it is Tailwind's own, only shown. */
function StyleButton({ style, children }: { style: LibraryStyle; children: ReactNode }) {
  const { go } = useLibraryApi().getState();
  if (style.token.file === "tailwind") return <span className="ed-lc-style">{children}</span>;
  return (
    <button type="button" className="ed-lc-style" title={style.token.name} onClick={() => go({ at: "style", name: style.token.name })}>
      {children}
    </button>
  );
}

const OPENS: ReadonlyArray<{ label: string }> = [{ label: "Open" }, { label: "Closed" }];
const STATES: ReadonlyArray<{ label: string; state?: PreviewCell["state"] }> = [
  { label: "Normal" },
  { label: "Hover", state: "hover" },
  { label: "Focus", state: "focus-visible" },
  { label: "Off", state: "disabled" },
];

export function Seg<T extends string>({
  label,
  options,
  value,
  onPick,
}: {
  label: string;
  options: ReadonlyArray<{ id: T; label: string }>;
  value: T | undefined;
  onPick: (id: T) => void;
}) {
  return (
    <div className="v-seg ed-lib-seg" role="group" aria-label={label} data-many={options.length > 3 ? "" : undefined}>
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={o.id === value} onClick={() => onPick(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** The frame that shows `route`, which may be a pattern (`/invoices/:id`, `/invoices/$id`). */
export function frameOn(frames: readonly Frame[], route: string): Frame | undefined {
  const live = frames.filter((f) => !f.draft && !f.stateOf);
  const pattern = new RegExp(`^${route.replace(/[.*+?^()|\\[\]{}]/g, "\\$&").replace(/[:$][A-Za-z_]\w*/g, "[^/]+")}/?$`);
  return live.find((f) => f.route === route) ?? live.find((f) => pattern.test(f.route));
}

/** Leaves the library for a page, with the use of the part on it picked. */
function useOpenPage() {
  const view = useViewApi();
  const api = useLibraryApi();
  return (frame: Frame, places: readonly string[]) => {
    const v = view.getState();
    v.setCanvas("frames");
    api.setState({ at: { at: "everything" } });
    v.setTool("edit");
    v.focusFrame(frame.id);
    const pick = (tries: number) => {
      const link = overlayLink(view);
      const el = places.map((src) => link?.resolve(frame.id, src, 0)).find(Boolean);
      if (el) link!.store.getState().select(el);
      else if (tries) setTimeout(() => pick(tries - 1), 250);
    };
    pick(24);
  };
}

/** The words and numbers of one of the project's own components that are worth a field: what it says, not how it is wired. */
const fieldsOf = (part: LibraryPart) =>
  part.props.filter(
    (p) => /^\s*(string|number)\s*$/.test(p.type) && !p.values?.length && !/^(children|className|id|key|name|style|href|src|to|htmlFor|type)$/.test(p.name),
  );

/** Its code as it is set now: its example, or the plain tag, with what was picked. */
function codeOf(part: LibraryPart, chosen: ChosenLook): string {
  const { jsx, tag } = part.snippet ?? { jsx: part.words === null ? `<${part.name} />` : `<${part.name}>${part.words}</${part.name}>`, tag: part.name };
  return componentJsx(jsx, tag, { ...(part.snippet ? {} : cardProps(part)), ...setProps(part, chosen) }, chosen.words);
}

const NOTHING: ChosenLook = { props: {} };

function Component({ id }: { id: string }) {
  const part = usePart(id);
  const api = useLibraryApi();
  const { go } = api.getState();
  const chosen = useLibrary((s) => s.chosen[id] ?? NOTHING);
  const choose = (next: Partial<ChosenLook>) => api.setState((s) => ({ chosen: { ...s.chosen, [id]: { ...(s.chosen[id] ?? NOTHING), ...next } } }));
  const [state, setState] = useState("Normal");
  const [dark, setDark] = useState(false);
  const [look, setLook] = useState<PreviewLook | null>(null);
  if (!part) {
    return (
      <div className="ed-stage-in">
        <p className="ed-lc-none">
          That component isn't in the project any more.{" "}
          <button type="button" className="ed-lib-btn" onClick={() => go({ at: "everything" })}>
            Back to your library
          </button>
        </p>
      </div>
    );
  }
  const props = { ...usual(part), ...chosen.props };
  const main = part.kinds.find((k) => kindTitle(k.prop) === "Kind") ?? part.kinds[0];
  const wide = (main?.values.length ?? 0) > 3;
  const states = part.opens ? OPENS : STATES;
  const now = states.some((s) => s.label === state) ? state : states[0]!.label;
  const open = part.opens && now === "Open" ? { [part.opens]: true } : {};
  const filled = { props: { ...props, ...open }, ...(chosen.words !== undefined ? { words: chosen.words } : {}) };
  // Kinds and states beside each other say something about a button; a table or a dialog has neither.
  const compare = !part.opens && (!!main || part.flags.includes("disabled") || !part.snippet);
  return (
    <div className="ed-stage-in ed-stage-in--aside" data-testid="library-component">
      <div className="ed-lc-hero" data-dark={dark ? "" : undefined}>
        <Previews live className="ed-lc-heropv" onLook={(_, l) => (now === "Normal" || part.opens) && setLook(l)}>
          {/* Opened and closed are each a fresh start: the prop only counts when it is first drawn. */}
          <Tile key={now} cell={{ key: part.opens ? now : "hero", id, free: true, ...filled, ...stateOf(now), ...(dark ? { dark } : {}) }} />
        </Previews>
        {(compare || part.opens) && <Seg label="State" options={states.map((s) => ({ id: s.label, label: s.label }))} value={now} onPick={setState} />}
        <button type="button" className="ed-lib-btn" aria-pressed={dark} onClick={() => setDark(!dark)}>
          Dark background
        </button>
      </div>
      <div className="ed-lc-two" data-wide={wide && compare ? "" : undefined}>
        {compare && (
          <Card title="Every kind and state">
            {part.drawn ? (
              <div className="ed-lc-gridscroll">
                <Previews className="ed-lc-grid">
                  <div style={{ gridTemplateColumns: `58px repeat(${main?.values.length ?? 1}, minmax(76px, 1fr))` }}>
                    <span />
                    {(main?.values ?? [""]).map((v) => (
                      <small key={v}>{v ? kindWord(v) : ""}</small>
                    ))}
                    {STATES.map((s) => [
                      <small key={s.label}>{s.label}</small>,
                      ...(main?.values ?? [""]).map((v) => (
                        <Tile
                          key={`${s.label}:${v}`}
                          cell={{
                            key: `${s.label}:${v}`,
                            id,
                            ...(main ? { props: { [main.prop]: v } } : {}),
                            ...(s.state ? { state: s.state } : {}),
                            ...(part.words !== null && main?.values.length ? { words: "Label" } : {}),
                          }}
                          alone=""
                        />
                      )),
                    ])}
                  </div>
                </Previews>
              </div>
            ) : (
              <p className="ed-lc-none">This one needs what a page gives it, so it can't be drawn on its own.</p>
            )}
          </Card>
        )}
        <CodeCard code={codeOf(part, chosen)} />
        <WhenToUse part={part} />
      </div>
      <WhereUsed part={part} />
      <PartAside part={part} chosen={chosen} choose={choose} look={look} />
    </div>
  );
}

/** What goes into the code when it is put on a page as it is set now. */
function CodeCard({ code }: { code: string }) {
  return (
    <Card title="Its code, as set here" testId="library-snippet">
      <pre className="ed-lc-code">{code}</pre>
      <button
        type="button"
        className="ed-lib-btn ed-lib-btn--sm"
        onClick={() =>
          void navigator.clipboard?.writeText(code).then(
            () => toast("Code copied"),
            () => toast("Couldn't copy the code"),
          )
        }
      >
        Copy
      </button>
    </Card>
  );
}

const stateOf = (label: string) => {
  const state = STATES.find((s) => s.label === label)?.state;
  return state ? { state } : {};
};

function WhenToUse({ part }: { part: LibraryPart }) {
  const { libraryEdits } = useCommands();
  const [draft, setDraft] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const lines = (part.note ?? "").split("\n").filter((l) => l.trim());
  return (
    <Card title="When to use it" line="Claude follows these too" testId="library-notes">
      {draft === null ? (
        <>
          {lines.length ? (
            <ul className="ed-lc-notes">
              {lines.map((l, i) => (
                <li key={i}>{l}</li>
              ))}
            </ul>
          ) : (
            <p className="ed-lc-none">{part.about ? `${part.about}.` : (part.description ?? "Nothing written yet.")}</p>
          )}
          {libraryEdits && (
            <button type="button" className="ed-lib-btn ed-lib-btn--sm" onClick={() => setDraft(part.note ?? "")}>
              {lines.length ? "Edit notes" : "Write notes"}
            </button>
          )}
        </>
      ) : (
        <form
          className="ed-lib-form"
          onSubmit={(e) => {
            e.preventDefault();
            libraryEdits!.setNote(part.id, draft).then(
              () => setDraft(null),
              (err: unknown) => setProblem(err instanceof Error ? err.message : String(err)),
            );
          }}
        >
          <textarea
            autoFocus
            rows={5}
            aria-label="When to use it, a line each"
            placeholder={`One ${words(part.name).toLowerCase()} per page.`}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          {problem && (
            <p className="ed-lib-err" role="alert">
              {problem}
            </p>
          )}
          <span className="ed-lib-acts">
            <button type="button" className="ed-lib-btn ed-lib-btn--sm" onClick={() => setDraft(null)}>
              Cancel
            </button>
            <button type="submit" className="ed-lib-btn ed-lib-btn--sm ed-lib-btn--ink">
              Save
            </button>
          </span>
        </form>
      )}
    </Card>
  );
}

const placesLine = (part: LibraryPart) =>
  `${part.uses} ${part.uses === 1 ? "place" : "places"}${part.pages.length ? ` on ${part.pages.length} ${part.pages.length === 1 ? "page" : "pages"}` : ""}`;

function WhereUsed({ part }: { part: LibraryPart }) {
  const frames = useDoc((s) => s.frames);
  const openPage = useOpenPage();
  const pages = part.pages.map((p) => ({ ...p, frame: frameOn(frames, p.route) }));
  return (
    <Card title="Where it's used" line={part.uses ? placesLine(part) : "Nowhere yet"}>
      <div className="ed-lc-pages">
        {pages.map(({ route, frame }) =>
          frame ? (
            <button key={route} type="button" onClick={() => openPage(frame, part.places)} title={`Open ${frame.name}`}>
              <Thumb id={frame.id} />
              <b>{frame.name}</b>
            </button>
          ) : (
            <span key={route} className="ed-lc-route">
              <code>{route}</code>
            </span>
          ),
        )}
        {!pages.length && !!part.places.length && (
          <ul className="ed-lc-files">
            {[...new Set(part.places.map((p) => p.replace(/(:\d+){2}$/, "")))].map((f) => (
              <li key={f}>
                <code>{f}</code>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

function Thumb({ id }: { id: string }) {
  const tile = useThumb(id);
  return (
    <span className="ed-lc-thumb">
      {tile && <img src={tile} alt="" draggable={false} decoding="async" onError={(e) => (e.currentTarget.style.display = "none")} />}
    </span>
  );
}

export function Aside({
  label,
  tabs,
  tab,
  onTab,
  children,
  testId,
}: {
  label: string;
  tabs: readonly string[];
  tab: string;
  onTab: (t: string) => void;
  children: ReactNode;
  testId?: string;
}) {
  const root = useRef<HTMLElement>(null);
  // The tool bar and the map keep clear of it, as they do of the inspector.
  useEffect(() => {
    const ed = root.current?.closest<HTMLElement>(".ed");
    ed?.style.setProperty("--ed-insp-cur", "296px");
    return () => void ed?.style.removeProperty("--ed-insp-cur");
  }, []);
  return (
    <aside ref={root} className="ed-la" aria-label={label} data-testid={testId}>
      <div className="ed-la-tabs" role="tablist" aria-label={label}>
        {tabs.map((t) => (
          <button key={t} type="button" role="tab" aria-selected={t === tab} onClick={() => onTab(t)}>
            {t}
          </button>
        ))}
      </div>
      {children}
    </aside>
  );
}

/** The file a component is written in, read when the tab is opened. */
export function CodeOf({ id }: { id: string }) {
  const { library } = useCommands();
  const [code, setCode] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    library!.code(id).then(
      (c) => live && setCode(c),
      (e: unknown) => live && setCode(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, [library, id]);
  return <pre className="ed-la-code">{code ?? "Reading the code…"}</pre>;
}

/** The style a value comes from, by what it looks like; the value itself when the library has none like it. */
function useMadeFrom(look: PreviewLook | null) {
  const styles = useStyles();
  return useMemo(() => {
    if (!look) return [];
    const color = (css: string) => {
      const want = bytesOf(css);
      if (!want || want[3] === 0) return "none";
      const hit = styles.colors.find((c) => bytesOf(c.value)?.every((v, i) => Math.abs(v - want[i]!) <= 1));
      return hit?.label ?? hexOf(css);
    };
    const size = (css: string, list: readonly LibraryStyle[]) => {
      const px = Number.parseFloat(css);
      return list.find((s) => s.px === px || (px > 99 && s.px! > 99))?.label ?? `${Math.round(px * 10) / 10}`;
    };
    return [
      ["Fill", color(look.fill)],
      ["Text", color(look.text)],
      ["Corner", size(look.corner, styles.corners)],
      ["Type", size(look.size, styles.text)],
    ] as const;
  }, [look, styles]);
}

function PartAside({
  part,
  chosen,
  choose,
  look,
}: {
  part: LibraryPart;
  chosen: ChosenLook;
  choose: (next: Partial<ChosenLook>) => void;
  look: PreviewLook | null;
}) {
  const view = useViewApi();
  const { go } = useLibraryApi().getState();
  const { libraryEdits, addVariant, openSource } = useCommands();
  const frames = useDoc((s) => s.frames);
  const deletes = useDeletes();
  const openPage = useOpenPage();
  const [tab, setTab] = useState("Component");
  const [adding, setAdding] = useState(false);
  const made = useMadeFrom(look);
  const said = chosen.words ?? part.words;
  const set = (prop: string, value: string | number | boolean) => choose({ props: { ...chosen.props, [prop]: value } });
  const changed = chosen.words !== undefined || Object.keys(chosen.props).length > 0;
  const fields = fieldsOf(part);
  const first = part.pages.map((p) => frameOn(frames, p.route)).find(Boolean);
  return (
    <Aside label={part.name} tabs={["Component", "Code"]} tab={tab} onTab={setTab} testId="library-part-aside">
      <div className="ed-la-sec ed-la-name">
        <h3>
          <Diamond />
          {words(part.name)}
        </h3>
        {tab !== "Code" && part.about && <p className="ed-la-note">{part.about}</p>}
        {tab === "Code" && !part.from && (
          <button
            type="button"
            className="ed-la-src"
            disabled={!openSource}
            title="Open it in your code editor"
            onClick={() => openSource?.(`${part.file}:${part.line}`)}
          >
            {part.file}
          </button>
        )}
      </div>
      {tab === "Code" ? (
        <CodeOf id={part.id} />
      ) : (
        <>
          <div className="ed-la-scroll">
            {part.kinds.map((k) => (
              <div key={k.prop} className="ed-la-sec">
                <h4>{kindTitle(k.prop)}</h4>
                <Seg
                  label={kindTitle(k.prop)}
                  options={k.values.map((v) => ({ id: v, label: kindWord(v) }))}
                  value={String(chosen.props[k.prop] ?? k.default ?? "")}
                  onPick={(v) => set(k.prop, v)}
                />
              </div>
            ))}
            {(said !== null || !!fields.length) && (
              <div className="ed-la-sec">
                <h4>Words</h4>
                {said !== null && (
                  <label className="ed-la-field">
                    <span>Label</span>
                    <input value={said} onChange={(e) => choose({ words: e.target.value })} />
                  </label>
                )}
                {fields.map((f) => {
                  const number = /number/.test(f.type);
                  return (
                    <label key={f.name} className="ed-la-field">
                      <span>{words(f.name)}</span>
                      <input
                        type={number ? "number" : "text"}
                        value={String(chosen.props[f.name] ?? f.default ?? "")}
                        onChange={(e) => set(f.name, number ? e.target.valueAsNumber || 0 : e.target.value)}
                      />
                    </label>
                  );
                })}
              </div>
            )}
            {!!part.flags.length && (
              <div className="ed-la-sec">
                <h4>On or off</h4>
                {part.flags.map((f) => {
                  const on = (chosen.props[f] ?? part.props.find((p) => p.name === f)?.default === "true") === true;
                  return (
                    <div key={f} className="ed-la-flag">
                      <span>{words(f)}</span>
                      <button type="button" role="switch" className="v-tg" aria-checked={on} aria-label={words(f)} onClick={() => set(f, !on)} />
                    </div>
                  );
                })}
              </div>
            )}
            {changed && (
              <div className="ed-la-sec">
                <button type="button" className="ed-lib-btn ed-lib-btn--sm" onClick={() => choose({ props: {}, words: undefined })}>
                  Back to how it was
                </button>
              </div>
            )}
            {libraryEdits && !part.from && addVariant && !!part.kinds.length && (
              <div className="ed-la-sec">
                {adding ? (
                  <VariantForm
                    component={part.id}
                    rows={part.kinds.map((k) => ({ name: k.prop, type: "string", values: k.values, ...(k.default ? { default: k.default } : {}) }) as never)}
                    onDone={() => setAdding(false)}
                  />
                ) : (
                  <button type="button" className="ed-lib-btn ed-lib-btn--sm" onClick={() => setAdding(true)}>
                    Add another kind
                  </button>
                )}
              </div>
            )}
            {!!made.length && (
              <div className="ed-la-sec">
                <h4>Made from</h4>
                <dl className="ed-la-made">
                  {made.map(([k, v]) => (
                    <div key={k}>
                      <dt>{k}</dt>
                      <dd>
                        <code>{v}</code>
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            )}
          </div>
          {libraryEdits && (
            <div className="ed-la-foot">
              <p>
                {`What you set here is how it goes on a page.${
                  part.from || !part.uses ? "" : ` Asking Claude changes ${part.uses === 1 ? "the 1 place it is used" : `all ${part.uses} places it is used`}.`
                }`}
              </p>
              <button type="button" className="ed-lib-btn ed-lib-btn--ink" onClick={() => go({ at: "insert", id: part.id })} data-testid="library-put">
                Put it on a page
              </button>
              {first ? (
                <button type="button" className="ed-lib-btn" onClick={() => openPage(first, part.places)}>
                  Edit it on a page
                </button>
              ) : null}
              {!part.from && (
                <button
                  type="button"
                  className="ed-lib-btn"
                  onClick={() => {
                    panelLink(view)?.getState().setOpen("chat");
                    compose({ text: `Change ${part.name} everywhere it's used: ` });
                  }}
                >
                  Ask Claude to change it
                </button>
              )}
              {deletes && !part.from && (
                <button
                  type="button"
                  className="ed-lib-btn ed-la-delete"
                  disabled={part.uses > 0}
                  title={part.uses ? "Take it off your pages first" : undefined}
                  data-testid="library-delete"
                  onClick={() => void deletes.component(part).then((ok) => ok && go({ at: "everything" }))}
                >
                  Delete component
                </button>
              )}
            </div>
          )}
        </>
      )}
    </Aside>
  );
}

/** A component that was asked for: its kinds once it is written, then keep it or not. */
function NewComponent({ ask, before, since }: { ask: string; before: readonly string[]; since: number }) {
  const { go } = useLibraryApi().getState();
  const { revertSteps } = useCommands();
  const parts = useLibrary((s) => s.data!.parts);
  const steps = useSession((s) => s.steps);
  const [problem, setProblem] = useState<string | null>(null);
  const made = parts.filter((p) => !before.includes(p.id));
  const part = made[0];
  const mine = steps.filter((s) => s.n > since && s.kind === "prompt" && (!part || !s.files || s.files.includes(part.file)));
  if (!part) {
    return (
      <div className="ed-stage-in" data-testid="library-new-screen">
        <header className="ed-lc-top">
          <h2>New component</h2>
          <span role="status">
            {mine.length
              ? "Claude finished without a new component. Its answer is in the chat."
              : "Claude is on it. The component shows here when it's written."}
          </span>
          <button type="button" className="ed-lib-btn" onClick={() => go({ at: "everything" })}>
            Back to your library
          </button>
        </header>
        <p className="ed-lc-ask">{ask}</p>
      </div>
    );
  }
  const kind = part.kinds[0];
  return (
    <div className="ed-stage-in" data-testid="library-new-screen">
      <header className="ed-lc-top">
        <h2>{words(part.name)}</h2>
        <span>{part.uses ? usesLine(part.uses) : "New, not used yet"}</span>
        {revertSteps && !!mine.length && (
          <button
            type="button"
            className="ed-lib-btn"
            onClick={() =>
              revertSteps(mine.map((s) => s.n)).then(
                () => go({ at: "everything" }),
                (e: unknown) => setProblem(e instanceof Error ? e.message : String(e)),
              )
            }
          >
            Discard
          </button>
        )}
        <button type="button" className="ed-lib-btn ed-lib-btn--ink" onClick={() => go({ at: "component", id: part.id })}>
          Add to library
        </button>
      </header>
      {problem && (
        <p className="ed-lib-err" role="alert">
          {problem}
        </p>
      )}
      <Previews className="ed-lc-kinds">
        {(kind?.values ?? [""]).map((v) => (
          <figure key={v}>
            <figcaption>{v ? kindWord(v) : words(part.name)}</figcaption>
            <Tile cell={{ key: v || "one", id: part.id, ...(kind ? { props: { [kind.prop]: v } } : {}) }} />
          </figure>
        ))}
      </Previews>
      <button type="button" className="ed-lib-btn ed-lc-try" onClick={() => go({ at: "insert", id: part.id })}>
        Try it on a page
      </button>
    </div>
  );
}
