/**
 * The Code tab: the file behind what is picked (a component's use, an element, or a page), scrolled to its line, with
 * the lines you changed in green. The file's name picks another changed file; Open in editor goes to the same line.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { langFor, parseHunks, tokenize } from "../history/diff.js";
import { useOverlay } from "../overlay/selection.js";
import { useCommands, useSession } from "../stores.js";
import { parseSrcLocation } from "../usedOn.js";
import type { Inspected } from "./context.js";
import { pageFile } from "./context.js";

/** shortcut: only this many lines each side of the picked one are drawn, draw on scroll if files that long matter. */
const AROUND = 1500;

export function CodeTab({ what }: { what: Exclude<Inspected, { kind: "none" | "drawn" }> }) {
  const { readSource, sourceDiffs, openSource } = useCommands();
  const srcs = useOverlay((s) => s.srcs);
  const rev = useOverlay((s) => s.rev);
  const cur = useSession((s) => s.cur);
  const el = what.kind === "frame" ? null : what.kind === "multi" ? what.els[0]! : what.el;
  const page = what.kind === "frame" ? pageFile(what.frame, srcs) : null;
  const at = el ? parseSrcLocation(el.usage ?? el.src) : page ? { file: page, line: 1 } : null;
  const inside = el?.usage ? parseSrcLocation(el.src) : null;
  const key = at ? `${at.file}:${at.line}` : "";
  const [chosen, setChosen] = useState<{ key: string; file: string } | null>(null);
  const file = chosen?.key === key ? chosen.file : (at?.file ?? null);
  const line = file === at?.file ? at?.line : file === inside?.file ? inside?.line : undefined;
  const [code, setCode] = useState<{ file: string; text: string } | { file: string; error: string } | null>(null);
  const [diffs, setDiffs] = useState<ReadonlyArray<{ file: string; diff: string }> | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!file || !readSource) return;
    let live = true;
    readSource(file).then(
      (text) => live && setCode({ file, text }),
      (e: unknown) => live && setCode({ file, error: e instanceof Error ? e.message : "Couldn't read this file." }),
    );
    return () => {
      live = false;
    };
  }, [file, readSource, rev, cur]);
  useEffect(() => {
    let live = true;
    sourceDiffs?.().then(
      (d) => {
        if (!live) return;
        setDiffs(d);
        setFailed(false);
      },
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [sourceDiffs, rev, cur]);
  const added = useMemo(() => {
    const mine = diffs?.find((d) => d.file === file);
    return new Set(mine ? parseHunks(mine.diff).flatMap((h) => h.lines.flatMap((l) => (l.kind === "add" ? [l.newNo!] : []))) : []);
  }, [diffs, file]);
  const shown = code && code.file === file ? code : null;
  const text = shown && "text" in shown ? shown.text : null;
  const lines = useMemo(() => text?.replace(/\r?\n$/, "").split(/\r?\n/) ?? [], [text]);
  // The picked line, or a file's first change, a third of the way down.
  const box = useRef<HTMLDivElement>(null);
  const goal = line ?? Math.min(...added);
  useEffect(() => {
    const b = box.current;
    const row = b?.querySelector<HTMLElement>(`[data-line="${goal}"]`);
    if (b && row) b.scrollTop = row.offsetTop - b.offsetTop - b.clientHeight / 3;
  }, [file, goal, lines.length > 0]);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);

  if (!file || !readSource) return <p className="ed-insp-note ed-insp-none">Click something on the page to see its code.</p>;
  const files = [...new Set([at!.file, ...(inside ? [inside.file] : []), ...(diffs ?? []).map((d) => d.file)])];
  const name = (f: string) => f.replace(/^.*\//, "");
  const lang = langFor(file);
  const from = Math.max(0, (line ?? 1) - AROUND);
  return (
    <div className="ed-code" role="tabpanel" aria-label="Code" data-testid="editor-inspector-code">
      <div className="ed-code-h">
        {files.length > 1 ? (
          <select
            className="f"
            aria-label="File"
            title={file}
            value={file}
            data-testid="editor-code-file"
            onChange={(e) => setChosen({ key, file: e.target.value })}
          >
            {files.map((f) => (
              <option key={f} value={f}>
                {name(f)}
              </option>
            ))}
          </select>
        ) : (
          <span className="f" title={file} data-testid="editor-code-file">
            {name(file)}
          </span>
        )}
        <button
          type="button"
          className="v-tb v-tb--sm"
          disabled={text === null}
          data-testid="editor-code-copy"
          onClick={() =>
            void navigator.clipboard.writeText(text!).then(
              () => setCopied(true),
              () => undefined,
            )
          }
        >
          {copied ? "Copied" : "Copy"}
        </button>
        {openSource && (
          <button type="button" className="v-tb v-tb--sm" data-testid="editor-code-open" onClick={() => openSource(`${file}:${line ?? 1}`)}>
            Open in editor
          </button>
        )}
      </div>
      <div ref={box} className="ed-code-b" tabIndex={0} role="region" aria-label={`The code of ${name(file)}`} data-testid="editor-code-lines">
        {shown && "error" in shown && <p className="ed-code-e">{shown.error}</p>}
        {lines.slice(from, (line ?? 1) + AROUND).map((l, i) => {
          const n = from + i + 1;
          return (
            <div key={n} className="l" data-line={n} data-add={added.has(n) || undefined} data-at={n === line || undefined}>
              <span className="no" aria-hidden="true">
                {n}
              </span>
              <code>
                {tokenize(l, lang).map((t, j) => (
                  <span key={j} data-k={t.kind}>
                    {t.text}
                  </span>
                ))}
              </code>
            </div>
          );
        })}
      </div>
      <p className="ed-code-f">
        {added.size
          ? "Green lines are changes you made and have not sent yet."
          : failed
            ? "Couldn't read your changes, so none are marked here."
            : diffs
              ? "Nothing in this file has changed yet."
              : "Reading your changes…"}
      </p>
    </div>
  );
}
