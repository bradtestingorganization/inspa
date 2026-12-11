/**
 * History › one change opened › Code (#880, repo files only): what one step did to the code, ported from editor 1's
 * DiffViewer (#213). Each file the step touched, with its added and removed counts; old and new line numbers; long
 * unchanged runs folded behind "Show N unchanged lines"; light syntax colour; and an Inline ↔ Split layout (old on
 * the left, new on the right). The logic is in diff.ts; this file only lays it out.
 */
import { Fragment, useState, type ReactNode } from "react";
import { collapseContext, type DiffLine, type FileChange, type Lang, langFor, type Row, splitPairs, tokenize } from "./diff.js";

export type CodeLayout = "inline" | "split";

const SIGN = { add: "+", del: "−", ctx: " " } as const;

function Code({ text, lang }: { text: string; lang: Lang }) {
  if (text === "") return <> </>;
  return (
    <>
      {tokenize(text, lang).map((t, i) =>
        t.kind === "text" ? (
          <Fragment key={i}>{t.text}</Fragment>
        ) : (
          <span key={i} className={`ed-tok-${t.kind}`}>
            {t.text}
          </span>
        ),
      )}
    </>
  );
}

function GapRow({ n, cols, onExpand }: { n: number; cols: number; onExpand: () => void }) {
  return (
    <tr className="ed-cd-gap">
      <td colSpan={cols}>
        <button type="button" data-testid="history-code-expand" onClick={onExpand}>
          Show {n} unchanged line{n === 1 ? "" : "s"}
        </button>
      </td>
    </tr>
  );
}

function inlineBody(rows: Row[], lang: Lang, onExpand: (id: number) => void): ReactNode[] {
  return rows.map((r) => {
    if (r.type === "gap") return <GapRow key={`gap-${r.id}`} n={r.lines.length} cols={3} onExpand={() => onExpand(r.id)} />;
    const l = r.line;
    return (
      <tr key={`${l.kind}:${l.oldNo ?? "-"}:${l.newNo ?? "-"}`} data-kind={l.kind}>
        <td className="ed-cd-no">{l.oldNo}</td>
        <td className="ed-cd-no">{l.newNo}</td>
        <td className={`ed-cd-code ed-cd-${l.kind}`}>
          <span className="ed-cd-sign" aria-hidden="true">
            {SIGN[l.kind]}
          </span>
          <Code text={l.text} lang={lang} />
        </td>
      </tr>
    );
  });
}

/** Split rows: walk the folded rows, pairing each run of visible lines old ↔ new. */
function splitBody(rows: Row[], lang: Lang, onExpand: (id: number) => void): ReactNode[] {
  const out: ReactNode[] = [];
  let run: DiffLine[] = [];
  const cell = (l: DiffLine | undefined, side: "old" | "new") =>
    l ? (
      <>
        <td className="ed-cd-no">{side === "old" ? l.oldNo : l.newNo}</td>
        <td className={`ed-cd-code ed-cd-${l.kind}`}>
          <Code text={l.text} lang={lang} />
        </td>
      </>
    ) : (
      <>
        <td className="ed-cd-no" />
        <td className="ed-cd-code ed-cd-empty" />
      </>
    );
  const flush = () => {
    for (const p of splitPairs(run)) {
      out.push(
        <tr key={`${p.left?.oldNo ?? "-"}:${p.right?.newNo ?? "-"}`} data-kind={p.left?.kind === "ctx" ? "ctx" : "change"}>
          {cell(p.left, "old")}
          {cell(p.right, "new")}
        </tr>,
      );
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

function FileView({ f, layout }: { f: FileChange; layout: CodeLayout }) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const lang = langFor(f.file);
  const cols = layout === "split" ? 4 : 3;
  const name = f.file || "Changed file";
  return (
    <section className="ed-cd-file" data-testid="history-code-file" data-file={f.file}>
      <div className="ed-cd-fh">
        <span className="ed-mono ed-cd-name" title={f.file || undefined}>
          {name}
        </span>
        <span className="ed-cd-stat">
          <span className="a">+{f.added}</span> <span className="r">−{f.removed}</span>
        </span>
      </div>
      <div className="ed-cd-scroll">
        <table className={`ed-cd-table ed-cd-${layout}`} aria-label={`Lines changed in ${name}`}>
          {layout === "split" && (
            <colgroup>
              <col className="ed-cd-col-no" />
              <col />
              <col className="ed-cd-col-no" />
              <col />
            </colgroup>
          )}
          <tbody>
            {f.hunks.map((h, hi) => {
              const ids = new Set([...expanded].filter((k) => k.startsWith(`${hi}:`)).map((k) => Number(k.split(":")[1])));
              const rows = collapseContext(h.lines, undefined, ids);
              const onExpand = (id: number) => setExpanded((s) => new Set([...s, `${hi}:${id}`]));
              return (
                <Fragment key={hi}>
                  {hi > 0 && (
                    <tr className="ed-cd-hunk" aria-hidden="true">
                      <td colSpan={cols}>⋯</td>
                    </tr>
                  )}
                  {layout === "split" ? splitBody(rows, lang, onExpand) : inlineBody(rows, lang, onExpand)}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Every file a step changed, in one layout the person can switch. */
export function CodeDiff({ files, layout: initial = "inline" }: { files: readonly FileChange[]; layout?: CodeLayout }) {
  const [layout, setLayout] = useState<CodeLayout>(initial);
  return (
    <div className="ed-cd" data-testid="history-code" data-layout={layout} aria-label="What this change did to the code" role="group">
      <div className="ed-cd-bar">
        <span className="ed-cd-total">
          {files.length} file{files.length === 1 ? "" : "s"}
        </span>
        <span className="v-iseg ed-cd-toggle" role="group" aria-label="Code layout">
          {(["inline", "split"] as const).map((l) => (
            <button
              key={l}
              type="button"
              aria-pressed={layout === l}
              className={layout === l ? "on" : undefined}
              onClick={() => setLayout(l)}
              data-testid={`history-code-${l}`}
            >
              {l === "inline" ? "Inline" : "Split"}
            </button>
          ))}
        </span>
      </div>
      {files.map((f, i) => (
        <FileView key={`${layout}:${f.file}:${i}`} f={f} layout={layout} />
      ))}
    </div>
  );
}
