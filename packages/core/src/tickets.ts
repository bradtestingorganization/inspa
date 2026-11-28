/**
 * Tickets (#1359, ui-revamp §11.5): a designer sees a problem they will not fix now and hands it
 * to an engineer as an issue, without describing where it is. This module is the pure part:
 * what a draft carries, the Markdown it becomes, and the parsers for what `gh` prints.
 * It imports nothing from Node, so the UI uses the same builder for "Copy as Markdown"
 * (`@inspa/core/tickets`). Filing and the local list are in `./tickets-store.ts`.
 *
 *   const draft = parseTicketDraft(body);            // 4xx on anything malformed
 *   if ("error" in draft) …
 *   ticketBody(draft)                                // the issue's body
 *   ticketMarkdown(draft)                            // "# title" + body, for the clipboard
 */
import { clipText, safeText } from "./pr-body.js";
import { DOCS_URL } from "./docs-url.js";

/** One design check finding listed on a ticket: an off-system value and the token that is nearest. */
export interface TicketFinding {
  /** `color`, `spacing`, `font-size`, `radius`… */
  kind: string;
  /** What is on the page now: `13px`, `#123456`. */
  value: string;
  /** The CSS property, when known: `padding`. */
  prop?: string;
  /** The token to use instead, when one is near: `space-3`. */
  suggestion?: string;
  /** `src/billing/InvoiceTable.tsx:42` of the element it is on. */
  where?: string;
}

/** Everything a ticket says. Only `title` is typed by the designer; the rest is filled in. */
export interface TicketDraft {
  title: string;
  /** The designer's optional note. */
  note?: string;
  /** The selected element: its component and where it is written. Absent for a screen or session ticket. */
  element?: { component?: string; tag?: string; src: string };
  /** The screen it is on, as the designer saw it. */
  screen?: { route: string; viewport?: string; theme?: string; dataState?: string };
  /** The design check's findings for the selection (or the screen): `[]` = checked and clean, absent = not checked. */
  findings?: TicketFinding[];
  /** The session's name. */
  session?: string;
  /** A screenshot was taken for the draft (it is shown there; `gh issue create` cannot attach one). */
  screenshot?: boolean;
}

export const MAX_TICKET_TITLE = 200;
export const MAX_TICKET_NOTE = 4_000;
export const MAX_TICKET_FINDINGS = 30;
const MAX_FIELD = 300;

/** The line every ticket ends with. */
export const TICKET_FOOTER = `_Filed from ${DOCS_URL ? `[Inspa](${DOCS_URL})` : "Inspa"} by a designer, from the running app._`;

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const str = (v: unknown, max = MAX_FIELD): string | undefined => (typeof v === "string" && oneLine(v) ? oneLine(v).slice(0, max) : undefined);
/** `src/a/B.tsx:12:5` → `src/a/B.tsx:12`. */
export const ticketLocation = (src: string): string => src.replace(/^(.+?:\d+):\d+$/, "$1");

/**
 * A well-formed draft from untrusted JSON, or why it isn't one. Unknown keys are dropped; a field
 * of the wrong type is an error (the caller answers 400), never silently ignored.
 */
export function parseTicketDraft(v: unknown): TicketDraft | { error: string } {
  if (!v || typeof v !== "object" || Array.isArray(v)) return { error: "Send a ticket draft: { title, … }." };
  const o = v as Record<string, unknown>;
  if (typeof o.title !== "string" || !oneLine(o.title)) return { error: "A ticket needs a title." };
  if (oneLine(o.title).length > MAX_TICKET_TITLE) return { error: `The title is longer than ${MAX_TICKET_TITLE} characters.` };
  const draft: TicketDraft = { title: oneLine(o.title) };
  if (o.note !== undefined && o.note !== null) {
    if (typeof o.note !== "string") return { error: `"note" must be text.` };
    if (o.note.length > MAX_TICKET_NOTE) return { error: `The note is longer than ${MAX_TICKET_NOTE} characters.` };
    if (o.note.trim()) draft.note = o.note.trim();
  }
  if (o.element !== undefined && o.element !== null) {
    const e = o.element as Record<string, unknown>;
    if (typeof e !== "object" || typeof e.src !== "string" || !/^[^\s:][^\n]*:\d+(?::\d+)?$/.test(e.src.trim())) return { error: `"element.src" must be a source location like src/App.tsx:12.` };
    const component = str(e.component);
    const tag = str(e.tag, 40);
    draft.element = { src: e.src.trim().slice(0, MAX_FIELD), ...(component ? { component } : {}), ...(tag ? { tag } : {}) };
  }
  if (o.screen !== undefined && o.screen !== null) {
    const s = o.screen as Record<string, unknown>;
    if (typeof s !== "object" || typeof s.route !== "string" || !s.route.startsWith("/")) return { error: `"screen.route" must be an app path like /invoices.` };
    const viewport = str(s.viewport, 80);
    const theme = str(s.theme, 80);
    const dataState = str(s.dataState, 80);
    draft.screen = { route: oneLine(s.route).slice(0, MAX_FIELD), ...(viewport ? { viewport } : {}), ...(theme ? { theme } : {}), ...(dataState ? { dataState } : {}) };
  }
  if (o.findings !== undefined && o.findings !== null) {
    if (!Array.isArray(o.findings)) return { error: `"findings" must be a list.` };
    const findings: TicketFinding[] = [];
    for (const raw of o.findings as unknown[]) {
      const f = raw as Record<string, unknown> | null;
      const kind = f && typeof f === "object" ? str(f.kind, 40) : undefined;
      const value = f && typeof f === "object" ? str(f.value, 120) : undefined;
      if (!kind || !value) return { error: `Each finding needs a "kind" and a "value".` };
      const prop = str(f!.prop, 60);
      const suggestion = str(f!.suggestion, 120);
      const where = str(f!.where);
      findings.push({ kind, value, ...(prop ? { prop } : {}), ...(suggestion ? { suggestion } : {}), ...(where ? { where } : {}) });
    }
    draft.findings = findings.slice(0, MAX_TICKET_FINDINGS);
  }
  const session = str(o.session, 200);
  if (o.session !== undefined && o.session !== null && typeof o.session !== "string") return { error: `"session" must be the session's name.` };
  if (session) draft.session = session;
  if (o.screenshot === true) draft.screenshot = true;
  return draft;
}

const code = (s: string) => `\`${s.replace(/`/g, "'")}\``;

/** One finding as a line: `padding: 13px → use space-3 (src/App.tsx:12)`. */
export function findingLine(f: TicketFinding): string {
  const what = f.prop ? `${f.prop}: ${f.value}` : `${f.kind}: ${f.value}`;
  return `${code(what)}${f.suggestion ? ` → use ${code(f.suggestion)}` : ""}${f.where ? ` (${code(f.where)})` : ""}`;
}

/**
 * The issue's body, in Markdown: the note, where it is (element, screen, session), then the
 * design check's findings. Designer text goes through {@link safeText}, so it can't open a tag
 * or a code fence, or mention anyone.
 */
export function ticketBody(draft: TicketDraft): string {
  const lines: string[] = [];
  if (draft.note) lines.push(safeText(clipText(draft.note, MAX_TICKET_NOTE)), "");
  lines.push("## Where", "");
  if (draft.element) {
    const name = draft.element.component ? `<${draft.element.component}>` : draft.element.tag ? `<${draft.element.tag}>` : "element";
    lines.push(`- **Element:** ${code(name)} at ${code(ticketLocation(draft.element.src))}`);
  }
  if (draft.screen) {
    const how = [draft.screen.viewport, draft.screen.theme ? `${draft.screen.theme} theme` : "", draft.screen.dataState ? `${draft.screen.dataState} data` : ""].filter(Boolean).map((x) => safeText(x as string));
    lines.push(`- **Screen:** ${code(draft.screen.route)}${how.length ? ` · ${how.join(" · ")}` : ""}`);
  }
  if (draft.session) lines.push(`- **Session:** ${safeText(draft.session)}`);
  if (!draft.element && !draft.screen && !draft.session) lines.push("- The whole app");
  lines.push("", "## Design check", "");
  if (draft.findings?.length) {
    lines.push(`${draft.findings.length} off-system ${draft.findings.length === 1 ? "value" : "values"} here:`, "");
    for (const f of draft.findings) lines.push(`- ${findingLine(f)}`);
  } else lines.push(draft.findings ? "_No off-system values found here._" : "_The design check wasn't run for this (it runs on an open screen)._");
  if (draft.screenshot) lines.push("", "_The designer has a screenshot of this in Inspa; ask them for it if the location above isn't enough._");
  lines.push("", TICKET_FOOTER);
  return lines.join("\n");
}

/** Title and body as one Markdown document: what "Copy as Markdown" puts on the clipboard. */
export function ticketMarkdown(draft: TicketDraft): string {
  return `# ${safeText(draft.title)}\n\n${ticketBody(draft)}\n`;
}

/** An issue as Inspa remembers it: enough to draw the chip (`#431 Rows too tall`) and open it. */
export interface TicketRef {
  number: number;
  title: string;
  url: string;
  /** The page it was filed from (no query), for the chip on that screen's frame header. */
  route?: string;
  /** Id of the session it was filed in, or the session that was started from it (`started`). */
  session?: string;
  /** The session was started from this issue: its handoff PR says `Closes #n`. */
  started?: true;
}

/** `https://github.com/acme/app/issues/431` (what `gh issue create` prints) → `{ number: 431, url }`. */
export function parseIssueUrl(stdout: string): { number: number; url: string } | undefined {
  const url = stdout.match(/https?:\/\/\S+\/issues\/(\d+)\b/g)?.pop();
  const n = url ? Number(/\/issues\/(\d+)$/.exec(url)?.[1]) : NaN;
  return url && Number.isInteger(n) && n > 0 ? { number: n, url } : undefined;
}

/** `gh issue list --json number,title,url` → the well-formed issues, in gh's order (newest first). */
export function parseIssueList(json: string): Array<Pick<TicketRef, "number" | "title" | "url">> {
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(v)) return [];
  const out: Array<Pick<TicketRef, "number" | "title" | "url">> = [];
  for (const raw of v as unknown[]) {
    const o = raw as Record<string, unknown> | null;
    if (!o || typeof o !== "object" || typeof o.number !== "number" || !Number.isInteger(o.number) || o.number < 1 || typeof o.title !== "string") continue;
    out.push({ number: o.number, title: oneLine(o.title).slice(0, MAX_TICKET_TITLE), url: typeof o.url === "string" && /^https?:\/\//.test(o.url) ? o.url : "" });
  }
  return out;
}

/** Keep only well-formed ticket refs from untrusted JSON (the local file, an API answer). */
export function parseTicketRefs(v: unknown): TicketRef[] {
  if (!Array.isArray(v)) return [];
  const out: TicketRef[] = [];
  for (const raw of v as unknown[]) {
    const o = raw as Record<string, unknown> | null;
    if (!o || typeof o !== "object" || typeof o.number !== "number" || !Number.isInteger(o.number) || o.number < 1) continue;
    out.push({
      number: o.number,
      title: typeof o.title === "string" ? oneLine(o.title).slice(0, MAX_TICKET_TITLE) : "",
      url: typeof o.url === "string" && /^https?:\/\//.test(o.url) ? o.url : "",
      ...(typeof o.route === "string" && o.route.startsWith("/") ? { route: o.route } : {}),
      ...(typeof o.session === "string" && o.session ? { session: o.session } : {}),
      ...(o.started === true ? { started: true as const } : {}),
    });
  }
  return out;
}

/** The chip's text: `#431 Rows too tall`. */
export function ticketLabel(t: Pick<TicketRef, "number" | "title">): string {
  return t.title ? `#${t.number} ${t.title}` : `#${t.number}`;
}

/** The name of a session started from an issue: the chip's text. */
export const sessionNameForIssue = ticketLabel;

/** The issue the session was started from (its handoff PR says `Closes #n`), or undefined. */
export function closesIssue(tickets: readonly TicketRef[], sessionId: string | undefined): number | undefined {
  if (!sessionId) return undefined;
  // The latest record wins: a session can be pointed at another issue later.
  for (let i = tickets.length - 1; i >= 0; i--) if (tickets[i]!.started && tickets[i]!.session === sessionId) return tickets[i]!.number;
  return undefined;
}
