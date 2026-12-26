/**
 * Sample data: an app with no backend, filled with made-up data. The Sample data button in the tool bar is always there.
 * A page also says itself when its requests fail (`inspa:sample`, from cli proxy/sample-data.ts): then its header, and
 * one bar for the whole project, offer to fill it.
 *
 * With an AI connected, that AI writes the data. The pages are filled with built-in data at once; while the AI works the
 * bar, each page's header and a glow round the page name it, and the pages change once, when it is done. While sample
 * data is on, every page it fills says so in its header, and the bar says who wrote it and turns it off.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Frame } from "../doc.js";
import { agentName } from "../history/turns.js";
import { useView, useViewApi } from "../stores.js";
import { tip } from "../surfaces/tips.js";
import { toast } from "../surfaces/toasts.js";
import { useFrameCommands, useFrameFacts } from "./facts.js";
import { registerFrameChip, useChipTone } from "./FrameHeader.js";
import { ChipAction, ChipMenu, Chevron, useChipMenu } from "./SizeChip.js";
import "./frame-data.css";
import "./pages.css";

/** One thing's made-up records (`GET /api/fixtures/sample?rows`). */
export interface SampleTable {
  id: string;
  fields: { name: string; kind: "text" | "number" | "choice"; choices?: string[] }[];
  rows: { i: number; values: Record<string, unknown> }[];
}
export type SampleAction =
  | { action: "fill" | "off" | "new" | "back" | "stop" }
  | { action: "write"; about?: string | undefined }
  | { action: "edit"; thing: string; i: number; values: Record<string, unknown> };
/** The AI writing the data: what it is on (`customer`), and how many things are done. `total` is 0 while it reads the code. */
export interface SampleWriting {
  now: string[];
  done: number;
  total: number;
}
export interface SampleCommands {
  /** `write` ends when the AI does; false when it was stopped. */
  act: (a: SampleAction) => Promise<boolean>;
  /** For an app that asks no backend for anything: the AI writes the data into the app's own code, as a normal change. */
  ask: (about: string) => void;
  tables: () => Promise<SampleTable[]>;
}
/** What a page's requests did since it loaded. */
interface PageReport {
  on: boolean;
  failed: string[];
  used: string[];
  ok: number;
  /** It sent its visitor to a page that signs people in. */
  wall?: boolean;
  /** It says itself that it has nothing to show ("No results"). */
  bare?: boolean;
}
/** What the app runs without on this computer, stood in for by Inspa. */
export interface StandIn {
  settings: string[];
  database: string | null;
  noDatabase?: string;
}
interface SampleData {
  on: boolean;
  /** The app also loads data on its own server, which Inspa can only partly fill. */
  onServer: boolean;
  standIn: StandIn | null;
  /** The connected AI (`claude`), and the one that wrote the data there is now. */
  agent: string | null;
  writtenBy: { agent: string; about?: string } | null;
  writing: SampleWriting | null;
  /** Being worked out: the first reading of a big app takes seconds. */
  busy: boolean;
  /** The Sample data window is open, on the thing this page asked for. */
  editing: string[] | null;
  pages: Readonly<Record<string, PageReport>>;
}

let state: SampleData = { on: false, onServer: false, standIn: null, agent: null, writtenBy: null, writing: null, busy: false, editing: null, pages: {} };
const listeners = new Set<() => void>();
export function setSampleData(next: Partial<Omit<SampleData, "pages">>): void {
  state = { ...state, ...next };
  for (const l of listeners) l();
}
export const sampleData = (): SampleData => state;
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const useSample = (): SampleData =>
  useSyncExternalStore(
    subscribe,
    () => state,
    () => state,
  );

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 50) : []);
const reportOf = (m: Partial<Record<keyof PageReport, unknown>>): PageReport => ({
  on: m.on === true,
  failed: strings(m.failed),
  used: strings(m.used),
  ok: Number(m.ok) || 0,
  ...(m.wall === true ? { wall: true } : {}),
  ...(m.bare === true ? { bare: true } : {}),
});
/** What the pages' requests did, by path: also of the pages the canvas shows as pictures. */
export function setSamplePages(byPath: Readonly<Record<string, unknown>>, frames: readonly { id: string; src?: string | null | undefined }[]): void {
  const pages = { ...state.pages };
  for (const f of frames) {
    const m = f.src ? (byPath[new URL(f.src, location.href).pathname] as Partial<PageReport> | undefined) : undefined;
    if (m) pages[f.id] = reportOf(m);
    else delete pages[f.id];
  }
  state = { ...state, pages };
  for (const l of listeners) l();
}

/** A page's own word on its requests; anything else that posts to the editor is ignored. */
export function takeSampleReport(data: unknown, source: MessageEventSource | null): void {
  const m = data as ({ type?: unknown } & Partial<Record<keyof PageReport, unknown>>) | null;
  if (m?.type !== "inspa:sample" || !source) return;
  for (const f of document.querySelectorAll<HTMLIFrameElement>("[data-frame] iframe")) {
    const id = f.contentWindow === source ? f.closest<HTMLElement>("[data-frame]")?.dataset.frame : undefined;
    if (!id) continue;
    state = { ...state, pages: { ...state.pages, [id]: reportOf(m) } };
    for (const l of listeners) l();
  }
}

/** Is this page missing its data? One failed request beside many that work is not that. */
export const missesData = (p: PageReport | undefined): boolean => !!p && !p.on && (!!p.wall || !!p.bare || (p.failed.length > 0 && p.failed.length >= p.ok));

/** A page the AI's data will show on, while it writes: it glows as a page an AI is changing does. */
export function useSampleWriter(frameId: string): string | null {
  return useSyncExternalStore(subscribe, () => {
    const p = state.pages[frameId];
    return state.writing && p && (p.used.length || p.failed.length) ? agentName(state.agent) : null;
  });
}

/** What the state menu needs to know: the connected AI, and whether this page is missing its data. */
export function useSampleFacts(frameId: string): { agent: string | null; missing: boolean } {
  const s = useSample();
  return { agent: s.agent, missing: !s.on && missesData(s.pages[frameId]) };
}

const OF_SERVER = "Some of this app's pages load data on the server. A page that reads your own database keeps the data that is in it.";

/** "Customers · 1 of 4": what the AI is on. */
const progress = (w: SampleWriting): string =>
  w.total ? `${w.now.length ? `${w.now.map((n) => words(n)).join(", ")} · ` : ""}${Math.min(w.done + 1, w.total)} of ${w.total}` : "Reading your code";

/** What the person can do with sample data, with its toasts and undo: the same from the bar, a page and the menus. */
export function sampleActions(sample: SampleCommands) {
  const failed = (e: unknown) => void toast(e instanceof Error ? e.message : "That didn't work. Try again.");
  const run = (a: SampleAction, done?: () => void) => {
    setSampleData({ busy: true });
    return sample
      .act(a)
      .then(
        () => (done?.(), true),
        (e: unknown) => (failed(e), false),
      )
      .finally(() => setSampleData({ busy: false }));
  };
  const write = (about?: string) => {
    const by = agentName(state.agent);
    void sample.act({ action: "write", about }).then((ok) => ok && toast(`${by} wrote your sample data`, { undo: () => void run({ action: "back" }) }), failed);
  };
  /** Built-in data at once, so nothing waits; then the AI's in its place. */
  const fill = async (about?: string) => {
    const on = await run({ action: "fill" });
    if (on && state.agent) write(about);
    return on;
  };
  return {
    fill,
    plain: () => void run({ action: "fill" }),
    write,
    stop: () => void run({ action: "stop" }),
    off: () => void run({ action: "off" }, () => void toast("Sample data is off", { undo: () => run({ action: "fill" }), redo: () => run({ action: "off" }) })),
    again: () =>
      state.agent ? write(state.writtenBy?.about) : void run({ action: "new" }, () => void toast("New sample data", { undo: () => run({ action: "back" }) })),
    edit: (thing: string, i: number, values: Record<string, unknown>) => void run({ action: "edit", thing, i, values }),
    ask: sample.ask,
    tables: sample.tables,
  };
}

type SampleActs = ReturnType<typeof sampleActions>;
const useActions = () => {
  const { sample } = useFrameCommands();
  return sample ? sampleActions(sample) : null;
};

/** The spinning mark every AI at work has in the editor. */
const Working = () => <span className="ed-line-mark" data-mark="running" aria-hidden="true" />;

export function SampleChip({ frame }: { frame: Frame }) {
  const s = useSample();
  const tone = useChipTone();
  const act = useActions();
  const { chip, at, toggle, close } = useChipMenu();
  const page = s.pages[frame.id];
  if (!frame.src || !act) return null;
  if (s.writing && page && (page.used.length || page.failed.length))
    return (
      <span className="v-chip ed-samplechip" data-tone={tone} data-testid="frame-sample-writing">
        <Working />
        {agentName(s.agent)} is writing this data
      </span>
    );
  if (!s.on)
    // The page itself offers it (SampleOffer).
    return null;
  if (!page?.on || !page.used.length) return null;
  const pick = (run: () => void) => () => {
    close(true);
    run();
  };
  return (
    <>
      <button
        ref={chip}
        type="button"
        className="v-chip ed-chipbtn ed-samplechip"
        aria-haspopup="menu"
        aria-expanded={at ? true : undefined}
        data-open={at ? "" : undefined}
        data-tone={tone}
        data-testid="frame-sample"
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={toggle}
      >
        {s.writtenBy ? `Data by ${agentName(s.writtenBy.agent)}` : "Sample data"}
        <Chevron />
      </button>
      {at && (
        <ChipMenu label="Sample data" at={at} opener={chip.current} onClose={close} testId="frame-sample-menu">
          <ChipAction id="edit" label="Change this data" run={pick(() => setSampleData({ editing: page.used }))} />
          <ChipAction id="new" label={s.agent ? `Have ${agentName(s.agent)} write new data` : "Make new data"} run={pick(act.again)} />
          <div className="v-sep" role="separator" />
          <ChipAction id="off" label="Turn off sample data" run={pick(act.off)} />
          <p className="ed-gap-note ed-sample-note">
            Made up by {s.writtenBy ? agentName(s.writtenBy.agent) : "Inspa"}, not your real data. Nothing you do here is sent anywhere.
            {s.onServer ? ` ${OF_SERVER}` : ""}
          </p>
        </ChipMenu>
      )}
    </>
  );
}

/** Fills the app from a page that has nothing to show, or null where that is not on offer. */
function useOffer(frame: Frame): (() => void) | null {
  const s = useSample();
  const act = useActions();
  return act && !s.on && !s.writing && missesData(s.pages[frame.id]) ? () => void act.fill() : null;
}

/** The same offer among a status card's own buttons ("This page needs a sign-in"). */
export function SampleFill({ frame }: { frame: Frame }) {
  const { busy } = useSample();
  const fill = useOffer(frame);
  if (!fill) return null;
  return (
    <button type="button" className="p" disabled={busy} data-testid="status-fill-sample" onPointerDown={(e) => e.stopPropagation()} onClick={fill}>
      {busy ? "Making data…" : "Fill with sample data"}
    </button>
  );
}

/** On the page itself, when it has nothing to show: the way to fill it. Words with it only on a page near enough to read. */
export function SampleOffer({ frame, near }: { frame: Frame; near: boolean }) {
  const s = useSample();
  const fill = useOffer(frame);
  const card = useFrameFacts(frame.id)?.status.kind;
  if (!fill || card === "sign-in" || card === "crashed") return null;
  const page = s.pages[frame.id];
  const by = s.agent && agentName(s.agent);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: keeps a press on the offer from starting a drag of the page
    <div
      className="ed-sample-offer"
      data-near={near ? "" : undefined}
      data-testid="sample-offer"
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {near && (
        <p>
          <b>{page!.wall ? "This page needs someone signed in" : page!.bare ? "This page has no data yet" : "This page can't reach its data"}</b>
          {by ? `${by} writes made-up data that fits your app.` : "Inspa fills it with made-up data."} Your code stays as it is.
        </p>
      )}
      <button type="button" className={`ip-kit-btn ip-kit-btn--primary${near ? "" : " ip-kit-btn--sm"}`} disabled={s.busy} onClick={fill}>
        {s.busy ? "Making data…" : "Fill with sample data"}
      </button>
    </div>
  );
}

registerFrameChip({ id: "sample", order: 5, kind: "state", Chip: SampleChip });

/** The one place for the whole project: the offer, and the way to turn it off. */
export function SampleBar() {
  const s = useSample();
  const act = useActions();
  const [closed, setClosed] = useState(false);
  const hidden = useView((v) => v.chromeHidden || v.historyViewing !== null || v.sheet === "compare");
  useEffect(() => {
    const on = (e: MessageEvent) => takeSampleReport(e.data, e.source);
    window.addEventListener("message", on);
    return () => window.removeEventListener("message", on);
  }, []);
  if (!act || hidden) return null;
  const lacking = Object.values(s.pages).filter(missesData);
  /** Its database is Inspa's, and empty: no page can have anything to show. */
  const empty = !!s.standIn?.database || !!s.standIn?.noDatabase;
  const offer = !s.on && !closed && (lacking.length > 0 || empty);
  const why = lacking.some((p) => p.failed.length)
    ? "This app can't reach its data"
    : lacking.some((p) => p.wall)
      ? "This app needs someone signed in"
      : "This app has no data yet";
  return (
    <>
      {(s.on || s.writing || offer) && (
        <div className="ed-isl pg-bar ed-samplebar" role="status" data-testid="sample-bar">
          {s.writing ? (
            <>
              <Working />
              <b>{agentName(s.agent)} is writing sample data</b>
              <span className="pg-w" aria-live="off">
                {progress(s.writing)}
              </span>
            </>
          ) : (
            <b>{!s.on ? why : s.writtenBy ? `Sample data by ${agentName(s.writtenBy.agent)}` : "Sample data is on"}</b>
          )}
          {s.writing ? (
            <button type="button" className="ed-tool pg-all" data-testid="sample-stop" onClick={act.stop}>
              Stop
            </button>
          ) : s.on ? (
            <>
              <button type="button" className="ed-tool" disabled={s.busy} onClick={() => setSampleData({ editing: [] })}>
                Change
              </button>
              <button type="button" className="ed-tool pg-all" data-testid="sample-off" disabled={s.busy} onClick={act.off}>
                Turn off
              </button>
            </>
          ) : (
            <>
              <button type="button" className="ip-kit-btn ip-kit-btn--primary" data-testid="sample-fill-all" disabled={s.busy} onClick={() => void act.fill()}>
                {s.busy ? "Making data…" : "Fill with sample data"}
              </button>
              <button type="button" className="ed-tool pg-x" aria-label="Not now" onClick={() => setClosed(true)}>
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M4 4l8 8M12 4l-8 8" />
                </svg>
              </button>
            </>
          )}
        </div>
      )}
      {s.editing && <SampleWindow asked={s.editing} act={act} />}
    </>
  );
}

/** `customerName` → "Customer name". */
const words = (n: string): string => {
  const t = n
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .toLowerCase();
  return t.charAt(0).toUpperCase() + t.slice(1);
};

/** The tool bar's button: made-up data for an app with no backend, at any time. */
export function SampleButton() {
  const s = useSample();
  const { sample } = useFrameCommands();
  if (!sample) return null;
  return (
    <button
      type="button"
      className="ed-tool"
      aria-label="Data"
      aria-haspopup="dialog"
      aria-expanded={!!s.editing}
      {...tip("Fill your pages with made-up data")}
      data-testid="sample-open"
      onClick={() => setSampleData({ editing: s.editing ? null : [] })}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path
          d="M2.5 4c0-1 2.5-1.8 5.5-1.8s5.5.8 5.5 1.8-2.5 1.8-5.5 1.8S2.5 5 2.5 4zm0 0v8c0 1 2.5 1.8 5.5 1.8s5.5-.8 5.5-1.8V4M2.5 8c0 1 2.5 1.8 5.5 1.8s5.5-.8 5.5-1.8"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );
}

/** Everything about sample data in one place: have it written, and change the records. */
function SampleWindow({ asked, act }: { asked: string[]; act: SampleActs }) {
  const s = useSample();
  const view = useViewApi();
  const [about, setAbout] = useState(s.writtenBy?.about ?? "");
  const box = useRef<HTMLDivElement>(null);
  const close = () => setSampleData({ editing: null });
  useEffect(() => box.current?.focus(), []);
  const by = s.agent && agentName(s.agent);
  const reports = Object.values(s.pages);
  /** No page of this app asks for anything: there is nothing to answer, so the data has to be in its code. */
  const inCode = !s.on && !s.onServer && !reports.some((p) => p.failed.length || p.used.length || p.ok);
  const go = () => {
    // Out of the way: the pages show the work.
    close();
    if (inCode) act.ask(about.trim());
    else if (s.on) act.write(about.trim());
    else void act.fill(about.trim());
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: the editor's own floating surface, like its other dialogs
    <div
      ref={box}
      className="ed-pop ed-sampletable"
      role="dialog"
      aria-label="Sample data"
      tabIndex={-1}
      data-testid="sample-table"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") close();
      }}
    >
      <header>
        <b>Sample data</b>
        <span className="ed-sample-gap" />
        <button type="button" className="ip-kit-btn ip-kit-btn--ghost ip-kit-btn--sm" onClick={close}>
          Done
        </button>
      </header>
      {!s.on && (
        <p className="ed-gap-note">
          {inCode
            ? "These pages don't ask a backend for anything, so the data goes in the app's own code. You can undo it like any change."
            : "Every page gets made-up records that agree with each other. Your code doesn't change, and nothing is sent to a real backend."}
        </p>
      )}
      {by ? (
        <form
          className="ed-sample-ask"
          onSubmit={(e) => {
            e.preventDefault();
            if (!s.writing && !s.busy) go();
          }}
        >
          <input
            className="ip-kit-input"
            aria-label="What the data should be about"
            placeholder="What should it be about? For example: a flower shop in Lisbon"
            maxLength={500}
            value={about}
            onChange={(e) => setAbout(e.target.value)}
          />
          <button type="submit" className="ip-kit-btn ip-kit-btn--primary" data-testid="sample-write" disabled={!!s.writing || s.busy}>
            {s.on ? `Write it again with ${by}` : `Write it with ${by}`}
          </button>
        </form>
      ) : (
        <div className="ed-sample-ask">
          <p className="ed-gap-note">
            {inCode ? "Connect an AI to have it write the data." : "Connect an AI to have it write data about your app. Without one, Inspa uses its own."}
          </p>
          <button
            type="button"
            className="ip-kit-btn ip-kit-btn--ghost ip-kit-btn--sm"
            onClick={() => (close(), view.getState().openSheet("settings", "agents"))}
          >
            Connect an AI
          </button>
        </div>
      )}
      {!s.on && !inCode && (
        <div className="ed-sample-ask">
          <p className="ed-gap-note">{by ? `Or use Inspa's own data: it is there at once, but it isn't about your app.` : ""}</p>
          <button
            type="button"
            className={`ip-kit-btn ip-kit-btn--sm ${by ? "ip-kit-btn--ghost" : "ip-kit-btn--primary"}`}
            disabled={s.busy}
            onClick={act.plain}
          >
            {s.busy ? "Making data…" : "Fill with Inspa's own"}
          </button>
        </div>
      )}
      {!!s.standIn?.settings.length && (
        <p className="ed-gap-note" data-testid="sample-stand-ins">
          Inspa runs this app without {s.standIn.settings.slice(0, 4).join(", ")}
          {s.standIn.settings.length > 4 ? ` and ${s.standIn.settings.length - 4} more` : ""}. For the real services, put the values in <code>.env.local</code>{" "}
          and open the project again.
        </p>
      )}
      {s.writing && (
        <p className="ed-gap-note ed-sample-now" role="status">
          <Working />
          {by} is writing. {progress(s.writing)}
        </p>
      )}
      {s.on && <SampleRecords asked={asked} act={act} />}
    </div>
  );
}

/** The made-up records, to change: a change shows on every page the record is on. */
function SampleRecords({ asked, act }: { asked: string[]; act: SampleActs }) {
  const [tables, setTables] = useState<SampleTable[] | null>(null);
  const [thing, setThing] = useState("");
  const { busy, writing } = useSample();
  const waiting = busy || !!writing;
  // Read again after each change: another record can follow from it.
  useEffect(() => {
    if (waiting) return;
    let gone = false;
    act.tables().then(
      (t) => {
        if (gone) return;
        setTables(t);
        const path = (asked.at(-1) ?? "").toLowerCase();
        setThing((now) => (t.some((x) => x.id === now) ? now : ((t.find((x) => path.includes(x.id)) ?? t[0])?.id ?? "")));
      },
      () => !gone && setTables([]),
    );
    return () => {
      gone = true;
    };
    // `act` is made afresh each render; `waiting` is when the records may have changed.
  }, [waiting]);
  const table = tables?.find((t) => t.id === thing);
  return (
    <>
      {tables && tables.length > 1 && (
        <select className="pg-crumb ed-sample-pick" aria-label="Which data" value={thing} onChange={(e) => setThing(e.target.value)}>
          {tables.map((t) => (
            <option key={t.id} value={t.id}>
              {words(t.id)}
            </option>
          ))}
        </select>
      )}
      {!tables && <p className="ed-gap-note">Getting the data…</p>}
      {tables && !table && !waiting && <p className="ed-gap-note">There is nothing to change here.</p>}
      {table && (
        <div className="ed-sample-scroll">
          <table>
            <thead>
              <tr>
                {table.fields.map((f) => (
                  <th key={f.name}>{words(f.name)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((r) => (
                <tr key={r.i}>
                  {table.fields.map((f) => {
                    const was = r.values[f.name];
                    // A moment is shown as its day.
                    const text = was === null || was === undefined ? "" : String(was).replace(/^(\d{4}-\d\d-\d\d)T.*Z$/, "$1");
                    const save = (v: string) => {
                      if (v === text || (f.kind === "number" && !Number.isFinite(Number(v)))) return;
                      act.edit(table.id, r.i, { [f.name]: f.kind === "number" && v.trim() ? Number(v) : v === "" ? null : v });
                    };
                    return (
                      <td key={f.name}>
                        {f.kind === "choice" ? (
                          <select aria-label={words(f.name)} value={text} onChange={(e) => save(e.target.value)}>
                            {f.choices?.map((c) => (
                              <option key={c} value={c}>
                                {words(c)}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            key={text}
                            aria-label={words(f.name)}
                            defaultValue={text}
                            {...(f.kind === "number" ? { inputMode: "decimal" as const } : {})}
                            onBlur={(e) => save(e.target.value)}
                            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                          />
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {table && <p className="ed-gap-note">A change shows on every page that has it. Empty a box to put the made-up words back.</p>}
    </>
  );
}
