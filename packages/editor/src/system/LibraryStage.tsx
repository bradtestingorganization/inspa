/**
 * The Library's screens, beside its panel. The library at a glance, one component, a repeat and a new component cover
 * the canvas; a color (StylePanel.tsx) and Insert leave the pages in view. Mounted once in the editor: it also reads
 * the library when it is first opened and again after every step.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import "./stage.css";
import { compose } from "../composer/compose.js";
import { useDeletes } from "../deletes/deletes.js";
import type { Frame } from "../doc.js";
import { useThumb } from "../inspector/thumbs.js";
import { VariantForm } from "../inspector/VariantForm.js";
import { overlayLink } from "../layers/overlayLink.js";
import { panelLink } from "../panels/panelLink.js";
import { Diamond } from "../panels/LibraryPanel.js";
import { useCommands, useDoc, useSession, useView, useViewApi } from "../stores.js";
import { AddLibrary } from "./AddLibrary.js";
import type { LibraryPart } from "./commands.js";
import { bytesOf, hexOf, useLibrary, useLibraryApi, usePart, useStyles } from "./libraryView.js";
import { MakeComponent } from "./MakeComponent.js";
import { kindTitle, kindWord, textName, usual, words, type LibraryStyle } from "./model.js";
import { Previews, Tile, type PreviewCell, type PreviewLook } from "./Previews.js";
import { RepeatScreen } from "./RepeatScreen.js";
import { StylePanel } from "./StylePanel.js";

export function LibraryStage() {
  const api = useLibraryApi();
  const view = useViewApi();
  const { library, panels } = useCommands();
  const open = useLibrary((s) => s.open);
  const at = useLibrary((s) => s.at);
  const making = useLibrary((s) => s.making);
  const adding = useLibrary((s) => s.adding);
  const ready = useLibrary((s) => !!s.data);
  const error = useLibrary((s) => s.error);
  const step = useSession((s) => `${s.steps.length}:${s.cur}`);
  const home = useView((s) => s.sheet === "home");
  const wanted = open || at.at === "new";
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

  // Beside the chat a new component stays; another panel puts it away.
  useEffect(() => {
    if (at.at !== "new" && !making) return;
    return panelLink(view)?.subscribe((s) => {
      if (!s.open || s.open === "library") return;
      api.setState({ making: false, ...(at.at === "new" && s.open !== "chat" ? { at: { at: "everything" } as const } : {}) });
    });
  }, [api, view, at.at, making]);

  if (!library || home) return null;
  const covers = !making && at.at !== "style" && at.at !== "insert" && wanted;
  return (
    <>
      {covers && ready && (
        <div className="ed-stage" key={at.at === "component" || at.at === "repeats" ? at.id : at.at} data-testid="library-stage" data-screen={at.at}>
          {at.at === "everything" ? (
            <Glance section={at.section} />
          ) : at.at === "component" ? (
            <Component key={at.id} id={at.id} />
          ) : at.at === "repeats" ? (
            <RepeatScreen key={at.id} id={at.id} />
          ) : (
            <NewComponent ask={at.ask} before={at.before} since={at.since} />
          )}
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

const usesLine = (n: number) => `${n} ${n === 1 ? "use" : "uses"}`;

/** The library at a glance. */
function Glance({ section }: { section?: string }) {
  const { go } = useLibraryApi().getState();
  const data = useLibrary((s) => s.data!);
  const tokens = useLibrary((s) => s.tokens);
  const { colors, text, spacing, corners } = useStyles();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (section) box.current?.querySelector(`[data-section="${section}"]`)?.scrollIntoView({ block: "start", behavior: "smooth" });
    else box.current?.parentElement?.scrollTo({ top: 0 });
  }, [section]);
  const family = tokens.find((t) => /^--font-(sans|body|family)$/.test(t.name) && t.file !== "tailwind")?.value;
  return (
    <div className="ed-stage-in" ref={box}>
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
      <Card title="Components" line="The real parts from your code" testId="library-parts" id="components">
        {data.parts.length ? (
          <Previews className="ed-lc-parts">
            {data.parts.map((p) => (
              <button key={p.id} type="button" onClick={() => go({ at: "component", id: p.id })} data-testid="library-part" data-name={p.name}>
                <Tile cell={{ key: p.id, id: p.id, props: usual(p) }} />
                <span>
                  <b>{words(p.name)}</b>
                  <small>{usesLine(p.uses)}</small>
                </span>
              </button>
            ))}
          </Previews>
        ) : (
          <p className="ed-lc-none">This project has no components of its own yet. Ask for one, or make one from a page.</p>
        )}
      </Card>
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
    panelLink(view)?.getState().setOpen("screens");
    api.setState({ at: { at: "everything" } });
    const v = view.getState();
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

function Component({ id }: { id: string }) {
  const part = usePart(id);
  const { go } = useLibraryApi().getState();
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [state, setState] = useState("Normal");
  const [dark, setDark] = useState(false);
  const [text, setText] = useState<string | null>(null);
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
  const props = { ...usual(part), ...picked };
  const main = part.kinds.find((k) => kindTitle(k.prop) === "Kind") ?? part.kinds[0];
  const wide = (main?.values.length ?? 0) > 3;
  const said = text ?? part.words;
  const filled = { ...(Object.keys(props).length ? { props } : {}), ...(text !== null ? { words: text } : {}) };
  return (
    <div className="ed-stage-in ed-stage-in--aside" data-testid="library-component">
      <div className="ed-lc-hero" data-dark={dark ? "" : undefined}>
        <Previews className="ed-lc-heropv" onLook={(_, l) => state === "Normal" && setLook(l)}>
          <Tile cell={{ key: "hero", id, ...filled, ...stateOf(state), ...(dark ? { dark } : {}) }} />
        </Previews>
        <Seg label="State" options={STATES.map((s) => ({ id: s.label, label: s.label }))} value={state} onPick={setState} />
        <button type="button" className="ed-lib-btn" aria-pressed={dark} onClick={() => setDark(!dark)}>
          Dark background
        </button>
      </div>
      <div className="ed-lc-two" data-wide={wide ? "" : undefined}>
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
                        key={`${s.label}/${v}`}
                        cell={{
                          key: `${s.label}/${v}`,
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
        <WhenToUse part={part} />
      </div>
      <WhereUsed part={part} />
      <PartAside part={part} picked={picked} onPick={(prop, v) => setPicked((p) => ({ ...p, [prop]: v }))} said={said} onSay={setText} look={look} />
    </div>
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
            <p className="ed-lc-none">{part.description ?? "Nothing written yet."}</p>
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
  picked,
  onPick,
  said,
  onSay,
  look,
}: {
  part: LibraryPart;
  picked: Readonly<Record<string, string>>;
  onPick: (prop: string, value: string) => void;
  said: string | null;
  onSay: (text: string) => void;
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
  const first = part.pages.map((p) => frameOn(frames, p.route)).find(Boolean);
  return (
    <Aside label={part.name} tabs={["Component", "Code"]} tab={tab} onTab={setTab} testId="library-part-aside">
      <div className="ed-la-sec ed-la-name">
        <h3>
          <Diamond />
          {words(part.name)}
        </h3>
        {tab === "Code" && (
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
                  value={picked[k.prop] ?? k.default}
                  onPick={(v) => onPick(k.prop, v)}
                />
              </div>
            ))}
            {said !== null && (
              <div className="ed-la-sec">
                <h4>Words</h4>
                <label className="ed-la-field">
                  <span>Label</span>
                  <input value={said} onChange={(e) => onSay(e.target.value)} />
                </label>
              </div>
            )}
            {libraryEdits && addVariant && !!part.kinds.length && (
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
                {part.uses
                  ? `Changes here reach ${part.uses === 1 ? "the 1 place it is used" : `all ${part.uses} places`}. You'll see each page before you send it.`
                  : "It isn't on a page yet."}
              </p>
              {first ? (
                <button type="button" className="ed-lib-btn ed-lib-btn--ink" onClick={() => openPage(first, part.places)}>
                  Edit by hand
                </button>
              ) : null}
              <button type="button" className="ed-lib-btn" onClick={() => go({ at: "insert", id: part.id })}>
                Put it on a page
              </button>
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
              {deletes && (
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
