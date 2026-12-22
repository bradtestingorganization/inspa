/**
 * IN-12 Code tab (master doc › E09 Inspector, #547): where the selection is written (file and line, a click opens it in
 * the editor app, and for an instance the call site too), and what this session changed in that file, as the diff's
 * hunks on the kit's `.v-code` block (each line keeps its "+" or "-", so colour is never the only sign). The diff is
 * the daemon's (`fileDiff`): a file nothing touched says so.
 */
import { useEffect, useState } from "react";
import { useOverlay, type ElementRef } from "../overlay/selection.js";
import { useCommands } from "../stores.js";
import { sourceLabel } from "./context.js";
import { parseSrcLocation } from "../usedOn.js";

type Load = { kind: "loading" } | { kind: "ok"; diff: string } | { kind: "error" };

/** The diff's lines, classed for the kit: added, removed, and the rest (hunk headers dimmed as comments). */
export function diffLines(diff: string): Array<{ text: string; cls: "a" | "r" | "p" | "" }> {
  return diff
    .split("\n")
    .filter((l, i, all) => l !== "" || i < all.length - 1)
    .map((text) => ({ text, cls: text.startsWith("@@") || text.startsWith("# ") ? "p" : text.startsWith("+") ? "a" : text.startsWith("-") ? "r" : "" }));
}

export function CodeTab({ els }: { els: readonly ElementRef[] }) {
  const { fileDiff, openSource } = useCommands();
  const el = els[0]!;
  const file = parseSrcLocation(el.src)?.file ?? null;
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const rev = useOverlay((s) => s.rev);
  useEffect(() => setLoad({ kind: "loading" }), [file, fileDiff, el.src]);
  useEffect(() => {
    if (!file || !fileDiff) return setLoad({ kind: "ok", diff: "" });
    let live = true;
    fileDiff(file).then(
      (diff) => live && setLoad({ kind: "ok", diff }),
      () => live && setLoad({ kind: "error" }),
    );
    return () => {
      live = false;
    };
  }, [file, fileDiff, el.src, rev]);
  const lines = load.kind === "ok" ? diffLines(load.diff) : [];
  const changed = lines.filter((l) => l.cls === "a" || l.cls === "r").length;
  return (
    <div data-testid="editor-inspector-code">
      <div className="v-sec">
        <span className="v-sh">Source</span>
        {els.map((e) => (
          <div key={`${e.src}#${e.nth}`} className="v-f v-f--ro" aria-readonly="true" data-testid="editor-code-src">
            <span className="k">{e.isComponent ? e.name : `<${e.name}>`}</span>
            <button type="button" className="tk ed-insp-link" disabled={!openSource} onClick={() => openSource?.(e.src)}>
              {sourceLabel(e.src)}
            </button>
          </div>
        ))}
        {el.usage && (
          <div className="v-f v-f--ro" aria-readonly="true" data-testid="editor-code-usage">
            <span className="k">Used</span>
            <button type="button" className="tk ed-insp-link" disabled={!openSource} onClick={() => openSource?.(el.usage!)}>
              {sourceLabel(el.usage)}
            </button>
          </div>
        )}
      </div>
      <div className="v-sec">
        <span className="v-sh">
          This session
          {file && <span className="n">{file.split("/").pop()}</span>}
        </span>
        {load.kind === "loading" && <p className="v-note">Reading the changes…</p>}
        {load.kind === "error" && <p className="v-note">Couldn't read the changes.</p>}
        {load.kind === "ok" && !lines.length && (
          <p className="v-note">{fileDiff ? "Nothing in this file has changed yet." : "Changes aren't available here."}</p>
        )}
      </div>
      {lines.length > 0 && (
        <>
          <pre className="v-code ed-insp-diff" data-testid="editor-code-diff" aria-label="Changes to this file this session">
            {lines.map((l, i) => (
              <span key={i} className={l.cls || undefined}>
                {l.text}
                {"\n"}
              </span>
            ))}
          </pre>
          <p className="v-codefoot">
            {changed === 1 ? "1 line changed this session" : `${changed} lines changed this session`}
            {openSource && (
              <>
                {" · "}
                <button type="button" onClick={() => openSource(el.src)}>
                  open in your editor
                </button>
              </>
            )}
          </p>
        </>
      )}
    </div>
  );
}
