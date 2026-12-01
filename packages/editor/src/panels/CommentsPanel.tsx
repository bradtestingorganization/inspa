/**
 * The Comments panel (master doc › E08 Panels, PN-9; ⌘6): every pin on the canvas (`GET /api/session/notes`), numbered
 * as its pin is, with the element it is on, its first words and the screen. Filters: Open, Resolved and All. A row's
 * click flies to the screen the pin is on, selects its element and opens its thread; the open row says Resolve (or
 * Reopen) and Delete. Reviewers' @agent requests wait under Proposed runs until an editor runs or declines them (PP-7),
 * when the host can list them.
 *
 * A pin has its author and a thread (E13 PP-5, PP-6): the row says who and how many replies; its thread opens on the
 * canvas. Reviewers' @agent asks come from `GET /api/session/asks`. Viewers can read and not write.
 * Empty: "No comments. Press C and click anything." (E08).
 */
import { PROTOCOL_VERSION } from "@inspa/protocol";
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { overlayLink, onOverlayLink } from "../layers/overlayLink.js";
import type { ElementRef } from "../overlay/selection.js";
import { useCommands, useDoc, useView, useViewApi } from "../stores.js";
import { peopleApi } from "../people/api.js";
import { MentionField } from "../people/MentionField.js";
import { mentionsIn } from "../people/mentions.js";
import { can } from "../people/roles.js";
import { authorsOf, useThreads } from "../people/threads.js";
import { useRole, useYou } from "../people/useRole.js";
import type { ComposerCommands } from "../composer/Composer.js";
import "./commands.js";
import "./library.css";
import type { PinNote, ProposedRun } from "./commands.js";
import { useFrameBridge } from "./frameBridge.js";
import type { PanelCamera } from "./flights.js";
import { flyTarget } from "./geometry.js";
import { railCounts } from "./counts.js";
import { canvasSize, PanelHeader } from "./PanelHeader.js";
import { Marked, PanelError, PanelSearch, PanelState, Skeleton } from "./PanelParts.js";

type Filter = "open" | "resolved" | "all";
const FILTERS: readonly { id: Filter; label: string }[] = [
  { id: "open", label: "Open" },
  { id: "resolved", label: "Resolved" },
  { id: "all", label: "All" },
];

/** The pins a filter keeps, newest first (the highest number is the latest). */
export function filterNotes(notes: readonly PinNote[], filter: Filter, query: string): PinNote[] {
  const q = query.trim().toLowerCase();
  return notes
    .filter((n) => (filter === "all" ? true : filter === "resolved" ? !!n.resolved : !n.resolved))
    .filter((n) => !q || n.text.toLowerCase().includes(q) || (n.component ?? "").toLowerCase().includes(q))
    .sort((a, b) => b.n - a.n);
}

/** The pins grouped by the component they are on, in the order their first pin appears (newest first). */
export function groupByComponent(notes: readonly PinNote[]): [string, PinNote[]][] {
  const by = new Map<string, PinNote[]>();
  for (const n of notes) {
    const name = n.component || "Element";
    by.set(name, [...(by.get(name) ?? []), n]);
  }
  return [...by];
}

/** What counts toward the rail's orange badge: the open pins. */
export const openCount = (notes: readonly PinNote[]): number => notes.filter((n) => !n.resolved).length;

export function CommentsPanel({ title, width, camera, onClose }: { title: string; width: number; camera: PanelCamera; onClose: () => void }) {
  const commands = useCommands() as ReturnType<typeof useCommands> & ComposerCommands;
  const role = useRole();
  const you = useYou();
  const view = useViewApi();
  const frames = useDoc((s) => s.frames);
  const selected = useView((s) => s.selected);
  const store = useThreads();
  const notes = {
    state:
      store.status === "ready"
        ? ({ status: "ready", data: store.notes } as const)
        : store.status === "error"
          ? ({ status: "error", message: store.message } as const)
          : ({ status: store.status } as const),
    set: store.set,
    reload: () => void store.load(),
  };
  const runs = store.asks;
  const [declining, setDeclining] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const { bridge, frame } = useFrameBridge();
  const [filter, setFilter] = useState<Filter>("open");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const [want, setWant] = useState<PinNote | null>(null);

  // The pin's element is selected once the frame it is on is the selected one and its bridge is up.
  useEffect(() => {
    if (!want || !bridge || !frame) return;
    const onRoute = !want.route || frame.route === want.route;
    if (!onRoute) return;
    bridge.post({ type: "inspa:select-src", version: PROTOCOL_VERSION, src: want.src });
    setWant(null);
  }, [want, bridge, frame]);

  const all = notes.state.status === "ready" ? notes.state.data : [];
  const shown = useMemo(() => filterNotes(all, filter, query), [all, filter, query]);
  const ready = notes.state.status === "ready";
  useEffect(() => {
    if (ready) railCounts.getState().setComments(openCount(all));
  }, [ready, all]);
  const counts = useMemo(() => ({ open: openCount(all), resolved: all.length - openCount(all), all: all.length }), [all]);

  const fly = (n: PinNote) => {
    setOpen(n.id);
    store.openThread(n.id);
    const target = frames.find((f) => !f.draft && n.route && f.route === n.route) ?? frames.find((f) => f.id === selected);
    if (target) {
      view.getState().select(target.id);
      const { w, h } = canvasSize(list.current);
      camera.fly(flyTarget(view.getState().camera, target, w, h, width));
    }
    setWant(n);
  };
  const act = (fn: Promise<PinNote[]>) =>
    fn.then(
      (next) => {
        notes.set(next);
        setNote(null);
      },
      (e: unknown) => setNote(e instanceof Error ? e.message : "Couldn't change the comment"),
    );

  const decide = (r: ProposedRun, status: "ran" | "declined", why?: string) =>
    peopleApi.decide(r.id, status, why?.trim() || undefined, you).then(
      () => {
        setDeclining(null);
        void store.load();
      },
      (e: unknown) => setNote(e instanceof Error ? e.message : "Could not answer the proposal"),
    );
  /** PP-7: an editor runs a reviewer's ask with their own agent, in the thread's context. */
  const runIt = (r: ProposedRun) => {
    const thread = notes.state.status === "ready" ? notes.state.data.find((n) => n.id === r.noteId) : undefined;
    const target = frames.find((f) => !f.draft && f.src && r.route && f.route === r.route);
    const text = [r.text.replace(/(^|\s)@agent\b/gi, " ").trim(), ...(thread ? [`(Comment ${thread.n}: ${thread.text})`] : [])].join("\n");
    void commands.prompt?.({
      text,
      target: {
        frameId: target?.id ?? null,
        name: r.component || "Element",
        ...(r.src ? { element: { src: r.src, name: r.component || "Element", isComponent: !!r.component, box: { x: 0, y: 0, width: 0, height: 0 } } } : {}),
      },
      mode: "ask",
      x3: false,
      agent: "claude",
      mentions: [],
    });
    void decide(r, "ran");
  };

  const body = () => {
    if (notes.state.status === "none")
      return <PanelState title="Comments aren't available here" body="This project can't list its comments yet." testid="comments-none" />;
    if (notes.state.status === "loading") return <Skeleton label={title} thumb={false} />;
    if (notes.state.status === "error") return <PanelError title="Comments didn't load" message={notes.state.message} onRetry={notes.reload} />;
    if (!all.length && !runs.length) {
      return <PanelState title="No comments" body="Press C and click anything." testid="comments-empty" />;
    }
    return (
      <div ref={list} className="v-list" data-testid="comments-list">
        {runs.length > 0 && (
          <div className="ed-pan-group" role="group" aria-label="Proposed runs">
            <span className="v-gh">
              Proposed runs<span className="r">{runs.length}</span>
            </span>
            {runs.map((r) => (
              <div key={r.id} className="v-thr v-thr--prop" data-testid="comments-proposed">
                <span className="t">
                  <span className="v-thr-pin v-thr-pin--agent" aria-hidden="true" />
                  <b>{r.from}</b>
                  {r.role && <span className="on">{r.role}</span>}
                  {r.at && <span className="r">{r.at}</span>}
                </span>
                <p>{r.text}</p>
                <span className="a">
                  {declining === r.id ? (
                    <>
                      <input
                        className="v-thread-f"
                        autoFocus
                        value={reason}
                        placeholder="Why? It goes back to the thread"
                        aria-label="Reason for declining"
                        data-testid="comments-decline-reason"
                        onChange={(e) => setReason(e.target.value)}
                        onKeyDown={(e) => e.key === "Enter" && void decide(r, "declined", reason)}
                      />
                      <button type="button" className="v-tb v-tb--sm" data-testid="comments-decline-send" onClick={() => void decide(r, "declined", reason)}>
                        Decline
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="v-tb v-tb--sm v-tb--primary"
                        disabled={!can(role, "prompt") || !commands.prompt}
                        title={can(role, "prompt") ? undefined : "Only an editor can run it"}
                        data-testid="comments-run"
                        onClick={() => runIt(r)}
                      >
                        Run it
                      </button>
                      <button
                        type="button"
                        className="v-tb v-tb--sm"
                        disabled={!can(role, "prompt")}
                        data-testid="comments-decline"
                        onClick={() => {
                          setDeclining(r.id);
                          setReason("");
                        }}
                      >
                        Decline
                      </button>
                    </>
                  )}
                </span>
              </div>
            ))}
          </div>
        )}
        {!shown.length ? (
          <div className="v-pstate" data-testid="comments-none-match">
            <b>{query.trim() ? `No comments match "${query.trim()}"` : filter === "resolved" ? "Nothing resolved yet" : "No open comments"}</b>
          </div>
        ) : (
          groupByComponent(shown).map(([name, list]) => (
            <div key={name} className="ed-pan-group" role="group" aria-label={name}>
              <span className="v-gh" data-testid="comments-group">
                {name}
                <span className="r">{list.length}</span>
              </span>
              {list.map((n) => (
                <div key={n.id} role="group" aria-label={`Pin ${n.n}`}>
                  <button
                    type="button"
                    className={`v-thr${open === n.id ? " v-thr--on" : ""}`}
                    aria-pressed={open === n.id}
                    data-testid="comments-row"
                    data-note={n.id}
                    onClick={() => fly(n)}
                  >
                    <span className="t">
                      <span className="v-thr-pin">{n.n}</span>
                      <b>{n.component || "Element"}</b>
                      {n.author && <span className="on">{n.author === you ? "You" : n.author}</span>}
                      {n.detached && <span className="on">moved</span>}
                      {!!n.replies?.length && <span className="r">{n.replies.length === 1 ? "1 reply" : `${n.replies.length} replies`}</span>}
                      {n.resolved && <span className="on">resolved</span>}
                    </span>
                    <p>
                      <Marked text={n.text} query={query} />
                    </p>
                    {n.route && <span className="m">{n.route}</span>}
                  </button>
                  {open === n.id && (
                    <div className="ed-lib-actions">
                      {can(role, "comment") && (
                        <button
                          type="button"
                          className="v-tb v-tb--sm"
                          data-testid="comments-resolve"
                          onClick={() => void act(peopleApi.resolve(n.id, !n.resolved, you))}
                        >
                          {n.resolved ? "Reopen" : "Resolve"}
                        </button>
                      )}
                      {can(role, "edit") && (
                        <button type="button" className="v-tb v-tb--sm" data-testid="comments-delete" onClick={() => void act(peopleApi.remove(n.id))}>
                          Delete
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          ))
        )}
      </div>
    );
  };

  const compose = useStore(railCounts, (r) => r.compose);
  return (
    <>
      <PanelHeader title={title} count={notes.state.status === "ready" ? counts.open : undefined} onClose={onClose} />
      <PanelSearch value={query} onChange={setQuery} label="Find a comment" testid="comments-search" />
      <div className="v-filters" role="group" aria-label="Show">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            className="v-filter"
            aria-pressed={filter === f.id}
            data-testid={`comments-filter-${f.id}`}
            onClick={() => setFilter(f.id)}
          >
            {f.label}
            {counts[f.id] > 0 && notes.state.status === "ready" ? ` ${counts[f.id]}` : ""}
          </button>
        ))}
      </div>
      {body()}
      {can(role, "comment") ? (
        <Compose
          focusKey={compose}
          frameRoute={frame?.route}
          onPosted={(next) => {
            notes.set(next);
            setFilter("open");
            if (next.length) store.openThread(next.reduce((m, x) => (x.n > m.n ? x : m), next[0]!).id);
          }}
          onError={setNote}
        />
      ) : role === "viewer" ? (
        <div className="ed-ro-note" data-testid="comments-readonly">
          Viewers can read comments, not write them.
        </div>
      ) : null}
      {note && (
        <div className="ed-lib-note ed-lib-note--err" role="alert">
          {note}
        </div>
      )}
    </>
  );
}

/** The selected element on this window's overlay, or none. */
function useSelectedElement(): ElementRef | null {
  const view = useViewApi();
  const [el, setEl] = useState<ElementRef | null>(null);
  useEffect(() => {
    let off: (() => void) | null = null;
    const attach = () => {
      off?.();
      const link = overlayLink(view);
      if (!link) return setEl(null);
      setEl(link.store.getState().selection[0] ?? null);
      off = link.store.subscribe((s, p) => s.selection !== p.selection && setEl(s.selection[0] ?? null));
    };
    attach();
    const un = onOverlayLink(view, attach);
    return () => {
      off?.();
      un();
    };
  }, [view]);
  return el;
}

/** Add a comment (C): pins it to the selected element, as the classic Note tool did. @ names someone. */
function Compose({
  focusKey,
  frameRoute,
  onPosted,
  onError,
}: {
  focusKey: number;
  frameRoute: string | undefined;
  onPosted: (notes: PinNote[]) => void;
  onError: (m: string | null) => void;
}) {
  const el = useSelectedElement();
  const you = useYou();
  const notes = useThreads((s) => s.notes);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focusKey > 0) wrap.current?.querySelector("input")?.focus();
  }, [focusKey]);
  const post = () => {
    if (!el || !text.trim() || busy) return;
    setBusy(true);
    onError(null);
    peopleApi
      .addNote({
        src: el.src,
        ...(el.nth ? { nth: el.nth } : {}),
        text: text.trim(),
        author: you,
        mentions: mentionsIn(text, authorsOf(notes)),
        ...(el.isComponent ? { component: el.name } : {}),
        ...(frameRoute ? { route: frameRoute } : {}),
      })
      .then(
        (next) => {
          setText("");
          onPosted(next);
        },
        (e: unknown) => onError(e instanceof Error ? e.message : "Could not add the comment"),
      )
      .finally(() => setBusy(false));
  };
  return (
    <div ref={wrap} className="ed-lib-form ed-comment-compose" data-testid="comments-compose">
      <MentionField
        value={text}
        onChange={setText}
        onSend={post}
        label="Add a comment"
        placeholder={el ? `Comment on ${el.name}` : "Select an element, then write"}
        disabled={busy}
      />
      <button type="button" className="v-tb v-tb--sm v-tb--fill" disabled={!el || !text.trim() || busy} data-testid="comments-post" onClick={post}>
        Post
      </button>
    </div>
  );
}
