/**
 * The diff viewer (#213): what an edit changed, readable. A file list with +/- counts,
 * a unified ↔ split toggle, light syntax highlighting, long unchanged runs folded behind
 * "expand", and Design Check findings (#117) shown under the added line they flag.
 * Reusable: EditResult opens it under the prompt, and each variant tile opens it too.
 */
import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { FileDiff, Finding } from "./api.js";
import {
  collapseContext,
  CONTEXT_LINES,
  type DiffLine,
  findingsByLine,
  findingText,
  langFor,
  type Lang,
  parseHunks,
  type Row,
  splitPairs,
  tokenize,
} from "./diff.js";
import "./diffviewer.css";

export type DiffLayout = "unified" | "split";

export interface DiffViewerProps {
  diffs: FileDiff[];
  findings?: Finding[];
  /** Start on this layout; the designer can toggle it. Default unified. */
  layout?: DiffLayout;
  /** File shown first; default the first file. */
  initialFile?: string;
  /** Unchanged lines kept around each change; longer runs fold. Default 3. */
  context?: number;
}

function Code({ text, lang }: { text: string; lang: Lang }) {
  if (text === "") return <>{" "}</>;
  return (
    <>
      {tokenize(text, lang).map((t, i) =>
        t.kind === "text" ? <Fragment key={i}>{t.text}</Fragment> : <span key={i} className={`ip-tok-${t.kind}`}>{t.text}</span>,
      )}
    </>
  );
}

const SIGN = { add: "+", del: "−", ctx: " " } as const;

function FindingRow({ fs, cols }: { fs: Finding[]; cols: number }) {
  // Split view: under the new (right) side, where the added line is.
  return (
    <tr className="ip-dv-finding-row">
      {cols === 4 && <td colSpan={2} />}
      <td colSpan={cols === 4 ? 2 : cols}>
        {fs.map((f, i) => (
          <div key={i} className="ip-dv-finding" data-testid="dv-finding" data-line={f.line} role="note">
            ⚠ {findingText(f)}
          </div>
        ))}
      </td>
    </tr>
  );
}

function GapRow({ n, cols, onExpand }: { n: number; cols: number; onExpand: () => void }) {
  return (
    <tr className="ip-dv-gap">
      <td colSpan={cols}>
        <button type="button" data-testid="dv-expand" onClick={onExpand}>
          ↕ Expand {n} unchanged line{n === 1 ? "" : "s"}
        </button>
      </td>
    </tr>
  );
}

/** Split rows: walk the collapsed rows, pairing each run of visible lines. */
function splitBody(rows: Row[], lang: Lang, byLine: Map<number, Finding[]>, onExpand: (id: number) => void): ReactNode[] {
  const out: ReactNode[] = [];
  let run: DiffLine[] = [];
  const cell = (l: DiffLine | undefined, side: "old" | "new") =>
    l ? (
      <>
        <td className="ip-dv-no">{side === "old" ? l.oldNo : l.newNo}</td>
        <td className={`ip-dv-code ip-dv-${l.kind}`}>
          <Code text={l.text} lang={lang} />
        </td>
      </>
    ) : (
      <>
        <td className="ip-dv-no" />
        <td className="ip-dv-code ip-dv-empty" />
      </>
    );
  const flush = () => {
    for (const p of splitPairs(run)) {
      const key = `${p.left?.oldNo ?? "-"}:${p.right?.newNo ?? "-"}`;
      out.push(
        <tr key={key} data-kind={p.left?.kind === "ctx" ? "ctx" : "change"}>
          {cell(p.left, "old")}
          {cell(p.right, "new")}
        </tr>,
      );
      const fs = p.right?.kind === "add" && p.right.newNo !== undefined ? byLine.get(p.right.newNo) : undefined;
      if (fs) out.push(<FindingRow key={`${key}-f`} fs={fs} cols={4} />);
    }
    run = [];
  };
  for (const r of rows) {
    if (r.type === "line") run.push(r.line);
    else {
      flush();
      out.push(<GapRow key={`gap-${r.id}`} n={r.lines.length} cols={4} onExpand={() => onExpand(r.id)} />);
    }
  }
  flush();
  return out;
}

function unifiedBody(rows: Row[], lang: Lang, byLine: Map<number, Finding[]>, onExpand: (id: number) => void): ReactNode[] {
  const out: ReactNode[] = [];
  for (const r of rows) {
    if (r.type === "gap") {
      out.push(<GapRow key={`gap-${r.id}`} n={r.lines.length} cols={3} onExpand={() => onExpand(r.id)} />);
      continue;
    }
    const l = r.line;
    const key = `${l.kind}:${l.oldNo ?? "-"}:${l.newNo ?? "-"}`;
    out.push(
      <tr key={key} data-kind={l.kind}>
        <td className="ip-dv-no">{l.oldNo}</td>
        <td className="ip-dv-no">{l.newNo}</td>
        <td className={`ip-dv-code ip-dv-${l.kind}`}>
          <span className="ip-dv-sign" aria-hidden="true">
            {SIGN[l.kind]}
          </span>
          <Code text={l.text} lang={lang} />
        </td>
      </tr>,
    );
    const fs = l.kind === "add" && l.newNo !== undefined ? byLine.get(l.newNo) : undefined;
    if (fs) out.push(<FindingRow key={`${key}-f`} fs={fs} cols={3} />);
  }
  return out;
}

/** One file's hunks as a table, in the chosen layout. */
export function FileDiffView({
  d,
  findings,
  layout,
  context = CONTEXT_LINES,
}: {
  d: FileDiff;
  findings?: Finding[];
  layout: DiffLayout;
  context?: number;
}) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  if (d.binary) return <div className="ip-diff-note">Binary file — no text diff.</div>;
  if (!d.diff) return <div className="ip-diff-note">{d.truncated ? "File too large to diff." : "No text changes."}</div>;
  const lang = langFor(d.file);
  const byLine = findingsByLine(d.file, findings);
  const hunks = parseHunks(d.diff);
  const shown = new Set<number>();
  for (const h of hunks) for (const l of h.lines) if (l.kind === "add" && l.newNo !== undefined && byLine.has(l.newNo)) shown.add(l.newNo);
  const unplaced = [...byLine.entries()].filter(([line]) => !shown.has(line)).flatMap(([, fs]) => fs);
  const cols = layout === "split" ? 4 : 3;
  return (
    <>
      {unplaced.length > 0 && (
        <div className="ip-dv-unplaced">
          {unplaced.map((f, i) => (
            <div key={i} className="ip-dv-finding" data-testid="dv-finding" data-line={f.line} role="note">
              ⚠ line {f.line}: {findingText(f)}
            </div>
          ))}
        </div>
      )}
      <div className="ip-dv-scroll">
        <table className={`ip-dv-table ip-dv-${layout}`} aria-label={`Diff of ${d.file}`}>
          {layout === "split" && (
            <colgroup>
              <col className="ip-dv-col-no" />
              <col />
              <col className="ip-dv-col-no" />
              <col />
            </colgroup>
          )}
          <tbody>
            {hunks.map((h, hi) => {
              const ids = new Set([...expanded].filter((k) => k.startsWith(`${hi}:`)).map((k) => Number(k.split(":")[1])));
              const rows = collapseContext(h.lines, context, ids);
              const onExpand = (id: number) => setExpanded((s) => new Set([...s, `${hi}:${id}`]));
              return (
                <Fragment key={hi}>
                  <tr className="ip-dv-hunk">
                    <td colSpan={cols}>{h.header}</td>
                  </tr>
                  {layout === "split" ? splitBody(rows, lang, byLine, onExpand) : unifiedBody(rows, lang, byLine, onExpand)}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {d.truncated && <div className="ip-diff-note">Diff cut short — open the file to see the rest.</div>}
    </>
  );
}

/** The whole viewer: file list, layout toggle, and the selected file's diff. */
export function DiffViewer({ diffs, findings, layout: initialLayout = "unified", initialFile, context }: DiffViewerProps) {
  const [layout, setLayout] = useState<DiffLayout>(initialLayout);
  const [current, setCurrent] = useState<string | undefined>(
    initialFile && diffs.some((d) => d.file === initialFile) ? initialFile : diffs[0]?.file,
  );
  if (diffs.length === 0) {
    return (
      <div className="ip-dv" data-testid="diff-viewer">
        <p className="ip-dv-none" data-testid="dv-empty">
          No changes to show.
        </p>
      </div>
    );
  }
  const d = diffs.find((x) => x.file === current) ?? diffs[0]!;
  const added = diffs.reduce((n, x) => n + x.added, 0);
  const removed = diffs.reduce((n, x) => n + x.removed, 0);
  return (
    <div className="ip-dv" data-testid="diff-viewer" data-layout={layout}>
      <div className="ip-dv-bar">
        <span className="ip-dv-total">
          {diffs.length} file{diffs.length === 1 ? "" : "s"} <span className="ip-diff-plus">+{added}</span>{" "}
          <span className="ip-diff-minus">−{removed}</span>
        </span>
        <div className="ip-dv-toggle" role="group" aria-label="Diff layout">
          {(["unified", "split"] as const).map((l) => (
            <button key={l} type="button" aria-pressed={layout === l} onClick={() => setLayout(l)}>
              {l === "unified" ? "Unified" : "Split"}
            </button>
          ))}
        </div>
      </div>
      <ul className="ip-dv-files" aria-label="Changed files">
        {diffs.map((x) => {
          const warn = findingsByLine(x.file, findings).size;
          return (
            <li key={x.file}>
              <button
                type="button"
                data-testid="dv-file"
                aria-current={x.file === d.file ? "true" : undefined}
                onClick={() => setCurrent(x.file)}
              >
                <code>{x.file}</code>
                {x.status !== "modified" && <span className="ip-diff-status"> {x.status}</span>}
                <span className="ip-diff-stat">
                  {" "}
                  <span className="ip-diff-plus">+{x.added}</span> <span className="ip-diff-minus">−{x.removed}</span>
                </span>
                {warn > 0 && (
                  <span className="ip-dv-warncount" title="Off-system values">
                    {" "}
                    ⚠{warn}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      <FileDiffView key={d.file} d={d} layout={layout} {...(findings ? { findings } : {})} {...(context !== undefined ? { context } : {})} />
    </div>
  );
}

/** The viewer in a dialog over the page (portalled, so panels and tiles don't clip it). Escape closes it. */
export function DiffDialog({ onClose, title = "Changes", ...props }: DiffViewerProps & { onClose: () => void; title?: string }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  return createPortal(
    <div className="ip-dv-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="ip-dv-dialog" role="dialog" aria-modal="true" aria-label={title} data-testid="diff-dialog">
        <div className="ip-dv-dialog-head">
          <strong>{title}</strong>
          <button ref={closeRef} type="button" className="ip-dv-close" aria-label="Close changes" onClick={onClose}>
            ×
          </button>
        </div>
        <DiffViewer {...props} />
      </div>
    </div>,
    document.body,
  );
}
