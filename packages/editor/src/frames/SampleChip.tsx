/**
 * Sample data: an app with no backend, filled with made-up data. The page itself says when its requests fail
 * (`inspa:sample`, from cli proxy/sample-data.ts): then its header, and one bar for the whole project, offer to fill it.
 * While it is on, every page it fills says so in its header, and the bar turns it off.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Frame } from "../doc.js";
import { useView } from "../stores.js";
import { toast } from "../surfaces/toasts.js";
import { useFrameCommands } from "./facts.js";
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
export type SampleAction = { action: "fill" | "off" | "new" | "back" } | { action: "edit"; thing: string; i: number; values: Record<string, unknown> };
export interface SampleCommands {
  act: (a: SampleAction) => Promise<void>;
  tables: () => Promise<SampleTable[]>;
}
/** What a page's requests did since it loaded. */
interface PageReport {
  on: boolean;
  failed: string[];
  used: string[];
  ok: number;
}
interface SampleData {
  on: boolean;
  /** The app also loads data on its own server, which Inspa can only partly fill. */
  onServer: boolean;
  /** Being worked out: the first reading of a big app takes seconds. */
  busy: boolean;
  /** The record table is open, on the thing this page asked for. */
  editing: string[] | null;
  pages: Readonly<Record<string, PageReport>>;
}

let state: SampleData = { on: false, onServer: false, busy: false, editing: null, pages: {} };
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
const useSample = (): SampleData => useSyncExternalStore(subscribe, () => state);

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 50) : []);
/** What the pages' requests did, by path: also of the pages the canvas shows as pictures. */
export function setSamplePages(byPath: Readonly<Record<string, unknown>>, frames: readonly { id: string; src?: string | null | undefined }[]): void {
  const pages = { ...state.pages };
  for (const f of frames) {
    const m = f.src ? (byPath[new URL(f.src, location.href).pathname] as Partial<PageReport> | undefined) : undefined;
    if (m) pages[f.id] = { on: m.on === true, failed: strings(m.failed), used: strings(m.used), ok: Number(m.ok) || 0 };
    else delete pages[f.id];
  }
  state = { ...state, pages };
  for (const l of listeners) l();
}

/** A page's own word on its requests; anything else that posts to the editor is ignored. */
export function takeSampleReport(data: unknown, source: MessageEventSource | null): void {
  const m = data as { type?: unknown; on?: unknown; failed?: unknown; used?: unknown; ok?: unknown } | null;
  if (m?.type !== "inspa:sample" || !source) return;
  for (const f of document.querySelectorAll<HTMLIFrameElement>("[data-frame] iframe")) {
    const id = f.contentWindow === source ? f.closest<HTMLElement>("[data-frame]")?.dataset.frame : undefined;
    if (!id) continue;
    state = { ...state, pages: { ...state.pages, [id]: { on: m.on === true, failed: strings(m.failed), used: strings(m.used), ok: Number(m.ok) || 0 } } };
    for (const l of listeners) l();
  }
}

/** Is this page missing its data? One failed request beside many that work is not that. */
export const missesData = (p: PageReport | undefined): boolean => !!p && !p.on && p.failed.length > 0 && p.failed.length >= p.ok;

const OF_SERVER = "Some of this app's pages load data on the server. Inspa fills the ones it can. A page that reads a database keeps its own data.";

function useActions() {
  const sample = useFrameCommands().sample;
  if (!sample) return null;
  const run = (a: SampleAction, done?: () => void) => {
    setSampleData({ busy: true });
    void sample
      .act(a)
      .then(done, (e: unknown) => void toast(e instanceof Error ? e.message : "That didn't work. Try again."))
      .finally(() => setSampleData({ busy: false }));
  };
  return {
    fill: () => run({ action: "fill" }),
    off: () => run({ action: "off" }, () => void toast("Sample data is off", { undo: () => run({ action: "fill" }), redo: () => run({ action: "off" }) })),
    again: () => run({ action: "new" }, () => void toast("New sample data", { undo: () => run({ action: "back" }) })),
    edit: (thing: string, i: number, values: Record<string, unknown>) => run({ action: "edit", thing, i, values }),
    tables: sample.tables,
  };
}

export function SampleChip({ frame }: { frame: Frame }) {
  const s = useSample();
  const tone = useChipTone();
  const act = useActions();
  const { chip, at, toggle, close } = useChipMenu();
  const page = s.pages[frame.id];
  if (!frame.src || !act) return null;
  if (!s.on)
    return missesData(page) ? (
      <button
        type="button"
        className="v-chip ed-chipbtn ed-samplechip"
        data-tone={tone}
        data-testid="frame-fill-sample"
        disabled={s.busy}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={act.fill}
      >
        {s.busy ? "Making data…" : "Fill with sample data"}
      </button>
    ) : null;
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
        Sample data
        <Chevron />
      </button>
      {at && (
        <ChipMenu label="Sample data" at={at} opener={chip.current} onClose={close} testId="frame-sample-menu">
          <ChipAction id="edit" label="Change this data" run={pick(() => setSampleData({ editing: page.used }))} />
          <ChipAction id="new" label="Make new data" run={pick(act.again)} />
          <div className="v-sep" role="separator" />
          <ChipAction id="off" label="Turn off sample data" run={pick(act.off)} />
          <p className="ed-gap-note ed-sample-note">
            Made up by Inspa, not your real data. Nothing you do here is sent anywhere.{s.onServer ? ` ${OF_SERVER}` : ""}
          </p>
        </ChipMenu>
      )}
    </>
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
  const offer = !s.on && !closed && Object.values(s.pages).some(missesData);
  return (
    <>
      {(s.on || offer) && (
        <div className="ed-isl pg-bar ed-samplebar" role="status" data-testid="sample-bar">
          <b>{s.on ? "Sample data is on" : "This app can't reach its data"}</b>
          {s.on ? (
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
              <button type="button" className="ed-tool pg-all" data-testid="sample-fill-all" disabled={s.busy} onClick={act.fill}>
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
      {s.on && s.editing && <SampleEditor asked={s.editing} act={act} />}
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

/** The made-up records, to change: a change shows on every page the record is on. */
function SampleEditor({ asked, act }: { asked: string[]; act: NonNullable<ReturnType<typeof useActions>> }) {
  const [tables, setTables] = useState<SampleTable[] | null>(null);
  const [thing, setThing] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const { busy } = useSample();
  const close = () => setSampleData({ editing: null });
  // Read again after each change: another record can follow from it.
  useEffect(() => {
    if (busy) return;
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
    // `act` is made afresh each render; `busy` is when the records may have changed.
  }, [busy]);
  useEffect(() => box.current?.focus(), []);
  const table = tables?.find((t) => t.id === thing);
  return (
    // biome-ignore lint/a11y/useSemanticElements: the editor's own floating surface, like its other dialogs
    <div
      ref={box}
      className="ed-pop ed-sampletable"
      role="dialog"
      aria-label="Change sample data"
      tabIndex={-1}
      data-testid="sample-table"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") close();
      }}
    >
      <header>
        <b>Sample data</b>
        {tables && tables.length > 1 && (
          <select className="pg-crumb" aria-label="Which data" value={thing} onChange={(e) => setThing(e.target.value)}>
            {tables.map((t) => (
              <option key={t.id} value={t.id}>
                {words(t.id)}
              </option>
            ))}
          </select>
        )}
        <span className="ed-sample-gap" />
        <button type="button" className="ip-kit-btn ip-kit-btn--ghost ip-kit-btn--sm" disabled={busy} onClick={act.again}>
          Make new data
        </button>
        <button type="button" className="ip-kit-btn ip-kit-btn--primary ip-kit-btn--sm" onClick={close}>
          Done
        </button>
      </header>
      {!tables && <p className="ed-gap-note">Getting the data…</p>}
      {tables && !table && <p className="ed-gap-note">There is nothing to change here.</p>}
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
      <p className="ed-gap-note">A change shows on every page that has it. Empty a box to put the made-up words back.</p>
    </div>
  );
}
