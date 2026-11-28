/**
 * Find and replace text (#402): a panel over the canvas with Find, Replace, "Match case" and
 * "Whole word". It lists every match in the app's visible copy (JSX text, rendered props,
 * constants, label maps, seed data: core's `findTextMatches`), one row per match with its
 * file:line and the text around it. Hovering a row outlines an element that renders it (the
 * page audit's `inspa:highlight`). Untick rows, then **Replace N** rewrites the rest as one
 * History step, no agent.
 */
import { useEffect, useRef, useState } from "react";
import { ApiError, type ReplaceTextRequest, type ReplaceTextResponse, type TextMatchInfo, type TextSearchOptions, type TextSearchResult } from "./api.js";
import { PROTOCOL_VERSION, type UiToOverlayMessage } from "./protocol.js";

export interface ReplaceTextProps {
  findText: (find: string, opts: TextSearchOptions) => Promise<TextSearchResult>;
  replaceText: (req: ReplaceTextRequest) => Promise<ReplaceTextResponse>;
  /** Post to the canvas frame (to outline a match's element). */
  send: (msg: UiToOverlayMessage) => void;
  /** The current route, recorded on the step. */
  route?: () => { route?: string };
  /** Another edit is running: Replace waits. */
  busy?: boolean;
  /** The replacement is on disk and a step: show it like any other edit. */
  onApplied: (res: ReplaceTextResponse) => void;
  onClose: () => void;
}

type Search = { kind: "idle" } | { kind: "loading" } | { kind: "ok"; result: TextSearchResult } | { kind: "error"; message: string };

const KIND_LABEL: Record<string, string> = { "jsx-text": "text", prop: "prop", constant: "constant", data: "data" };

export function ReplaceText({ findText, replaceText, send, route, busy, onApplied, onClose }: ReplaceTextProps) {
  const [find, setFind] = useState("");
  const [replace, setReplace] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [search, setSearch] = useState<Search>({ kind: "idle" });
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const [applying, setApplying] = useState(false);
  const [note, setNote] = useState<{ error: boolean; message: string } | null>(null);
  const [again, setAgain] = useState(0);
  const findRef = useRef<HTMLInputElement>(null);
  const sendRef = useRef(send);
  sendRef.current = send;

  useEffect(() => {
    findRef.current?.focus();
    return () => sendRef.current({ type: "inspa:highlight", version: PROTOCOL_VERSION, src: null });
  }, []);

  // Search as the designer types (debounced), and again after a replace.
  useEffect(() => {
    if (!find.trim()) {
      setSearch({ kind: "idle" });
      return;
    }
    let live = true;
    setSearch((s) => (s.kind === "ok" ? s : { kind: "loading" }));
    const t = setTimeout(() => {
      findText(find, { matchCase, wholeWord }).then(
        (result) => {
          if (!live) return;
          setSearch({ kind: "ok", result });
          setUnticked(new Set());
        },
        (e: unknown) => live && setSearch({ kind: "error", message: e instanceof Error ? e.message : String(e) }),
      );
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [find, matchCase, wholeWord, findText, again]);

  const matches = search.kind === "ok" ? search.result.matches : [];
  const ticked = matches.filter((m) => !unticked.has(m.id));
  const files = new Set(ticked.map((m) => m.file)).size;
  const canReplace = ticked.length > 0 && replace !== find && !applying && !busy;

  const toggle = (id: string) =>
    setUnticked((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const hover = (m: TextMatchInfo | null) =>
    send(m?.src ? { type: "inspa:highlight", version: PROTOCOL_VERSION, src: m.src } : { type: "inspa:highlight", version: PROTOCOL_VERSION, src: null });

  const apply = async () => {
    if (!canReplace) return;
    setApplying(true);
    setNote(null);
    hover(null);
    try {
      const res = await replaceText({ find, replace, matchCase, wholeWord, ids: ticked.map((m) => m.id), ...(route?.() ?? {}) });
      setNote({ error: false, message: `${res.message}. Undo reverts all of it.` });
      onApplied(res);
      setAgain((n) => n + 1);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setNote({ error: true, message: `Couldn't replace: ${message}` });
      if (e instanceof ApiError && e.reason === "stale") setAgain((n) => n + 1);
    } finally {
      setApplying(false);
    }
  };

  const summary =
    search.kind === "idle"
      ? "Type the text to find"
      : search.kind === "loading"
        ? "Searching…"
        : search.kind === "error"
          ? `Couldn't search: ${search.message}`
          : matches.length === 0
            ? "No matches in the app's visible text"
            : `${matches.length}${search.result.truncated ? "+" : ""} match${matches.length === 1 ? "" : "es"} in ${new Set(matches.map((m) => m.file)).size} file${new Set(matches.map((m) => m.file)).size === 1 ? "" : "s"}`;

  return (
    <section className="ip-audit ip-replace" aria-label="Find and replace text" data-testid="replace-text">
      <header className="ip-audit-head">
        <strong>Find and replace text</strong>
        <span className="ip-audit-summary" data-testid="replace-summary">
          {summary}
        </span>
        <button type="button" className="ip-audit-close" aria-label="Close find and replace" title="Close" onClick={onClose}>
          ×
        </button>
      </header>
      <form
        className="ip-replace-form"
        onSubmit={(e) => {
          e.preventDefault();
          void apply();
        }}
      >
        <label>
          <span>Find</span>
          <input ref={findRef} type="text" value={find} onChange={(e) => setFind(e.target.value)} aria-label="Find" spellCheck={false} maxLength={200} />
        </label>
        <label>
          <span>Replace</span>
          <input type="text" value={replace} onChange={(e) => setReplace(e.target.value)} aria-label="Replace" spellCheck={false} maxLength={200} />
        </label>
        <div className="ip-replace-opts">
          <label>
            <input type="checkbox" checked={matchCase} onChange={(e) => setMatchCase(e.target.checked)} /> Match case
          </label>
          <label>
            <input type="checkbox" checked={wholeWord} onChange={(e) => setWholeWord(e.target.checked)} /> Whole word
          </label>
          <button type="submit" className="ip-replace-apply" disabled={!canReplace} data-testid="replace-apply" title={files ? `One History step across ${files} file${files === 1 ? "" : "s"}` : undefined}>
            {applying ? "Replacing…" : `Replace ${ticked.length}`}
          </button>
        </div>
      </form>
      {note && (
        <p className={note.error ? "ip-audit-note" : "ip-replace-done"} role="status" data-testid="replace-note">
          {note.message}
        </p>
      )}
      {search.kind === "ok" && search.result.truncated && <p className="ip-audit-note">Many matches: only the first are listed.</p>}
      {matches.length > 0 && (
        <ul className="ip-audit-list ip-replace-list">
          {matches.map((m) => (
            <li
              key={m.id}
              className="ip-replace-row"
              data-testid="replace-match"
              data-file={m.file}
              onMouseEnter={() => hover(m)}
              onMouseLeave={() => hover(null)}
            >
              <label>
                <input
                  type="checkbox"
                  checked={!unticked.has(m.id)}
                  onChange={() => toggle(m.id)}
                  onFocus={() => hover(m)}
                  onBlur={() => hover(null)}
                  aria-label={`Replace in ${m.file}:${m.line}`}
                />
                <span className="ip-replace-text">
                  {m.before}
                  <mark>{m.match}</mark>
                  {m.after}
                </span>
              </label>
              <span className="ip-audit-where">
                <code>
                  {m.file}:{m.line}
                </code>{" "}
                {KIND_LABEL[m.kind] ?? m.kind}
                {m.via ? ` · ${m.via}` : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
