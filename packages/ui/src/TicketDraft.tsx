/**
 * Tickets (#1359, ui-revamp §11.5): a designer sees a problem they will not fix now and hands it to
 * an engineer, without leaving the tool or describing where it is.
 *
 * - {@link TicketDraftSheet}: the draft. Filled in: a screenshot of the selection, the component
 *   and `file:line`, the screen with its viewport and theme, the design check's findings for it and
 *   the session. The designer writes the title (prefilled with the omnibar's text) and an optional
 *   note. **Create issue** files a GitHub issue through `gh` (the handoff's connection); without
 *   it, **Copy as Markdown** puts the same content on the clipboard.
 * - {@link useTickets}: the issues Inspa remembers (number, title, URL, page, session; nothing else
 *   is stored), for the chips.
 * - {@link TicketChips}: `#431 Rows too tall` on a screen's frame header and on a session; a click
 *   opens the issue.
 *
 * The Markdown is core's `ticketBody` (`@inspa/core/tickets`), the builder the server files with.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { findingLine, ticketLabel, ticketLocation, ticketMarkdown } from "@inspa/core/tickets";
import type { TicketDraft, TicketFinding, TicketRef, TicketsApi } from "./api/tickets.js";
import type { CheckItem } from "./designCheckModel.js";
import { shortValue, tokenLabel } from "./designCheckModel.js";
import { Icon } from "./Icon.js";
import { Dialog } from "./kit/Dialog.js";
import { routePath } from "./sessionScreens.js";

/** What a ticket is about: what the host (the editor or the canvas home) knows when the draft opens. */
export interface TicketSubject {
  /** The title to start from: the omnibar's text, or empty. */
  title: string;
  /** The selected element, for an element ticket. */
  element?: { component?: string; tag?: string; src: string };
  /** The screen it is on. */
  screen?: { route: string; viewport?: string; theme?: string; dataState?: string };
  /** The design check's findings for the selection (an element's own, or the screen's); absent = not checked from here. */
  findings?: TicketFinding[];
  session?: { id?: string; name: string };
  /** Take the screenshot of the selection (the screenshot browser the handoff uses). Omitted = no screenshot. */
  shot?: () => Promise<Blob>;
}

/** The design check's items as ticket findings; `src` narrows them to one element. */
export function findingsFor(items: readonly CheckItem[] | null | undefined, src?: string): TicketFinding[] {
  return (items ?? [])
    .filter((i) => !i.intentional && (src === undefined || i.src === src))
    .map((i) => ({ kind: i.kind, prop: i.prop, value: shortValue(i.kind, i.value), ...(i.fix ? { suggestion: tokenLabel(i.fix.token) } : {}), where: i.where }));
}

/** The draft the sheet files or copies. */
export function draftOf(subject: TicketSubject, title: string, note: string, screenshot: boolean): TicketDraft {
  return {
    title: title.replace(/\s+/g, " ").trim(),
    ...(note.trim() ? { note: note.trim() } : {}),
    ...(subject.element ? { element: subject.element } : {}),
    ...(subject.screen ? { screen: subject.screen } : {}),
    ...(subject.findings ? { findings: subject.findings } : {}),
    ...(subject.session ? { session: subject.session.name } : {}),
    ...(screenshot ? { screenshot: true } : {}),
  };
}

export interface TicketDraftSheetProps {
  subject: TicketSubject;
  /** File the issue; resolves with it. Omitted = issues can't be filed from this server at all. */
  onCreate?: (draft: TicketDraft) => Promise<TicketRef>;
  /** Why issues can't be filed right now (no `gh`, not signed in), `null` when they can, `undefined` while that is being checked. */
  unavailable?: string | null;
  /** Put text on the clipboard. Default: `navigator.clipboard`. */
  copy?: (text: string) => Promise<void>;
  onCreated?: (ticket: TicketRef) => void;
  onClose: () => void;
}

const copyToClipboard = (text: string) => navigator.clipboard.writeText(text);

export function TicketDraftSheet({ subject, onCreate, unavailable, copy = copyToClipboard, onCreated, onClose }: TicketDraftSheetProps) {
  const [title, setTitle] = useState(subject.title);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ kind: "note" | "error"; text: string } | null>(null);
  /** The screenshot: its object URL, or why there is none. */
  const [shot, setShot] = useState<{ url?: string; note?: string }>(subject.shot ? {} : { note: "No screenshot for this" });
  const input = useRef<HTMLInputElement>(null);
  const take = useRef(subject.shot);
  useEffect(() => {
    const shoot = take.current;
    if (!shoot) return;
    let live = true;
    let url: string | undefined;
    shoot().then(
      (blob) => {
        if (!live) return;
        url = URL.createObjectURL(blob);
        setShot({ url });
      },
      (e: unknown) => live && setShot({ note: `No screenshot: ${e instanceof Error ? e.message : String(e)}` }),
    );
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, []);

  const draft = useMemo(() => draftOf(subject, title, note, !!shot.url), [subject, title, note, shot.url]);
  const cantCreate = !onCreate ? "Issues can't be filed from here. Copy the ticket as Markdown instead." : unavailable === undefined ? "Checking the GitHub connection…" : unavailable;
  const noTitle = !draft.title;
  const create = async () => {
    if (!onCreate || cantCreate || noTitle || busy) return;
    setBusy(true);
    setStatus(null);
    try {
      const ticket = await onCreate(draft);
      onCreated?.(ticket);
      onClose();
    } catch (e) {
      setStatus({ kind: "error", text: e instanceof Error ? e.message : String(e) });
      setBusy(false);
    }
  };
  const copyMarkdown = async () => {
    if (noTitle) return;
    try {
      await copy(ticketMarkdown(draft));
      setStatus({ kind: "note", text: "Copied the ticket as Markdown" });
    } catch {
      setStatus({ kind: "error", text: "The clipboard isn't available here" });
    }
  };

  const el = subject.element;
  const screen = subject.screen;
  const how = screen ? [screen.viewport, screen.theme ? `${screen.theme} theme` : "", screen.dataState ? `${screen.dataState} data` : ""].filter(Boolean).join(" · ") : "";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      title="Create a ticket"
      description="An issue for an engineer, with where this is. Nothing about it is kept in Inspa but its number."
      className="ip-ticket"
      initialFocus={input}
      onSubmit={(e) => {
        e.preventDefault();
        void create();
      }}
      data-testid="ticket-draft"
    >
      <figure className="ip-ticket-shot" data-testid="ticket-shot" data-state={shot.url ? "ready" : shot.note ? "none" : "loading"}>
        {shot.url ? <img src={shot.url} alt={el ? "Screenshot of the selected element" : "Screenshot of the screen"} /> : <figcaption>{shot.note ?? "Taking the screenshot…"}</figcaption>}
      </figure>
      <dl className="ip-ticket-facts" data-testid="ticket-facts">
        {el && (
          <div>
            <dt>Element</dt>
            <dd>
              {el.component ? `<${el.component}>` : el.tag ? `<${el.tag}>` : "Element"} <span className="ip-omni-detail">{ticketLocation(el.src)}</span>
            </dd>
          </div>
        )}
        {screen && (
          <div>
            <dt>Screen</dt>
            <dd>
              {screen.route}
              {how ? <span className="ip-ticket-how"> · {how}</span> : null}
            </dd>
          </div>
        )}
        {subject.session && (
          <div>
            <dt>Session</dt>
            <dd>{subject.session.name}</dd>
          </div>
        )}
        <div>
          <dt>Design check</dt>
          <dd>
            {subject.findings?.length ? (
              <ul className="ip-ticket-findings" data-testid="ticket-findings">
                {subject.findings.map((f, i) => (
                  <li key={i}>{findingLine(f).replace(/`/g, "")}</li>
                ))}
              </ul>
            ) : subject.findings ? (
              "No off-system values found here"
            ) : (
              "Not checked from here: it runs on an open screen"
            )}
          </dd>
        </div>
      </dl>
      <label className="ip-ticket-field">
        Title
        <input ref={input} className="ip-palette-input" aria-label="Ticket title" value={title} maxLength={200} placeholder="What is wrong, in a few words" onChange={(e) => setTitle(e.target.value)} disabled={busy} />
      </label>
      <label className="ip-ticket-field">
        Note (optional)
        <textarea aria-label="Note for the engineer" rows={3} value={note} maxLength={4000} onChange={(e) => setNote(e.target.value)} disabled={busy} />
      </label>
      {(status || cantCreate) && (
        <p className="ip-ticket-status" role={status?.kind === "error" ? "alert" : "status"} data-testid="ticket-status" data-kind={status?.kind ?? "note"}>
          {status?.text ?? cantCreate}
        </p>
      )}
      <div className="ip-create-component-actions">
        <button type="button" className="ip-cancel" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="button" className="ip-toggle" data-testid="ticket-copy" onClick={() => void copyMarkdown()} disabled={noTitle || busy}>
          Copy as Markdown
        </button>
        <button type="submit" className="ip-submit" data-testid="ticket-create" disabled={!!cantCreate || noTitle || busy}>
          {busy ? "Creating…" : "Create issue"}
        </button>
      </div>
    </Dialog>
  );
}

export interface Tickets {
  /** The issues Inspa remembers for this project, oldest first. */
  list: TicketRef[];
  /** Why issues can't be filed (no `gh`); `null` = they can; `undefined` = not asked yet ({@link Tickets.check}). */
  unavailable: string | null | undefined;
  /** Ask whether `gh` can file issues (it runs `gh`, so only when a draft opens). */
  check: () => void;
  /** File the draft; the new ticket joins the list. Undefined when the server has no ticket routes. */
  create?: (draft: TicketDraft, at: { session?: string; route?: string }) => Promise<TicketRef>;
  /** The list changed on the server (a session was started from an issue). */
  set: (list: TicketRef[]) => void;
}

/** The project's tickets, loaded once (the local list only: `gh` is not run until a draft opens). */
export function useTickets(api: TicketsApi): Tickets {
  const [list, setList] = useState<TicketRef[]>([]);
  const [unavailable, setUnavailable] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (!api.listTickets) return;
    let live = true;
    api.listTickets().then(
      (r) => live && setList(r.tickets),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api]);
  const check = useCallback(() => {
    if (!api.listTickets) return;
    setUnavailable(undefined);
    api.listTickets({ checkGh: true }).then(
      (r) => {
        setList(r.tickets);
        setUnavailable(r.unavailable ?? null);
      },
      (e: unknown) => setUnavailable(e instanceof Error ? e.message : String(e)),
    );
  }, [api]);
  const create = useMemo(() => {
    const file = api.createTicket;
    if (!file) return undefined;
    return async (draft: TicketDraft, at: { session?: string; route?: string }) => {
      const made = await file({ draft, ...at });
      setList(made.tickets.length ? made.tickets : (cur) => [...cur, made.ticket]);
      return made.ticket;
    };
  }, [api]);
  return { list, unavailable, check, set: setList, ...(create ? { create } : {}) };
}

/** The tickets filed from a page (its frame header's chips). */
export function ticketsOnRoute(list: readonly TicketRef[], route: string | null | undefined): TicketRef[] {
  const at = routePath(route);
  return at ? list.filter((t) => !t.started && t.route === at) : [];
}

/** A session's tickets: the issue it was started from first, then the ones filed in it. */
export function ticketsOfSession(list: readonly TicketRef[], session: string | null | undefined): TicketRef[] {
  if (!session) return [];
  const mine = list.filter((t) => t.session === session);
  const from = mine.filter((t) => t.started).slice(-1);
  return [...from, ...mine.filter((t) => !t.started && !from.some((f) => f.number === t.number))];
}

/** Ticket chips: `#431 Rows too tall`. A click opens the issue in a new tab. */
export function TicketChips({ tickets, max = 3 }: { tickets: readonly TicketRef[]; max?: number }) {
  if (!tickets.length) return null;
  const shown = tickets.slice(-max);
  return (
    <span className="ip-ticket-chips" data-testid="ticket-chips">
      {shown.map((t) => {
        const label = ticketLabel(t);
        const body = (
          <>
            <Icon name="ticket" />
            <span className="ip-ticket-chip-label">{label}</span>
          </>
        );
        return t.url ? (
          <a key={`${t.number}-${t.started ? "s" : "f"}`} className="ip-ticket-chip" data-testid="ticket-chip" href={t.url} target="_blank" rel="noreferrer" title={`${t.started ? "This session was started from this issue" : "Ticket filed from here"}. Open ${label}`} onPointerDown={(e) => e.stopPropagation()}>
            {body}
          </a>
        ) : (
          <span key={`${t.number}-${t.started ? "s" : "f"}`} className="ip-ticket-chip" data-testid="ticket-chip" title={label}>
            {body}
          </span>
        );
      })}
      {tickets.length > shown.length && <span className="ip-ticket-more">+{tickets.length - shown.length}</span>}
    </span>
  );
}
