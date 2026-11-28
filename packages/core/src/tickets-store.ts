/**
 * Tickets (#1359): filing an issue and remembering it. The pure part (the draft, its Markdown,
 * the parsers) is `./tickets.ts`.
 *
 * - **Where it goes:** a GitHub issue through `gh`, the connection the handoff uses. Every `gh`
 *   call goes through an injectable {@link CommandRunner} (as `ghPrReader` in `session/status.ts`
 *   does), so tests run a mocked `gh` and never the real one.
 * - **What is kept:** `<root>/.inspa/tickets.json`, a list of {@link TicketRef}: the issue's
 *   number, title and URL, the page it was filed from and the session's id. Nothing else about a
 *   ticket is stored; the issue itself is the record.
 *
 *   const tracker = ghIssues();                       // or ghIssues(mockedRunner) in tests
 *   if (await tracker.available(root)) {
 *     const issue = await tracker.create(root, { title, body: ticketBody(draft) });
 *     await recordTicket(root, { ...issue, title, route: "/invoices", session: session.id });
 *   }
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import type { CommandRunner } from "./handoff.js";
import { ensureScratchDir } from "./scratch.js";
import { parseIssueList, parseIssueUrl, parseTicketRefs, type TicketRef } from "./tickets.js";

/** How long one `gh` call may take. */
export const GH_ISSUE_TIMEOUT_MS = 20_000;
/** Most open issues listed after `#` in the omnibar. */
export const MAX_OPEN_ISSUES = 50;
/** Most ticket refs kept in `.inspa/tickets.json` (the oldest go first). */
export const MAX_TICKET_REFS = 500;

const ghRunner: CommandRunner = (cmd, args, { cwd }) =>
  new Promise((done) => {
    execFile(cmd, args, { cwd, timeout: GH_ISSUE_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      const spawnFailed = error && typeof (error as NodeJS.ErrnoException).code === "string";
      const code = error ? (spawnFailed ? 127 : typeof error.code === "number" ? error.code : 1) : 0;
      done({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") || (spawnFailed ? error.message : "") });
    });
  });

/** `gh` said no: its message, for the designer. */
export class TicketError extends Error {
  override name = "TicketError";
}

/** Where tickets are filed and read from. The default is GitHub through `gh` ({@link ghIssues}). */
export interface IssueTracker {
  /** Why issues can't be filed from here (no `gh`, not signed in), or null when they can. Never throws. */
  unavailable(root: string): Promise<string | null>;
  /** File the issue. Throws a {@link TicketError} with `gh`'s message when it fails. */
  create(root: string, issue: { title: string; body: string }): Promise<{ number: number; url: string }>;
  /** The open issues, newest first. Throws a {@link TicketError} when they can't be read. */
  open(root: string): Promise<Array<Pick<TicketRef, "number" | "title" | "url">>>;
}

const said = (r: { stdout: string; stderr: string }) => (r.stderr || r.stdout).trim().split("\n")[0] ?? "";

/** GitHub issues through the `gh` CLI in the repo at `root`. `run` is injectable (tests pass a mocked `gh`). */
export function ghIssues(run: CommandRunner = ghRunner): IssueTracker {
  const unavailable = async (root: string): Promise<string | null> => {
    try {
      const version = await run("gh", ["--version"], { cwd: root });
      if (version.code !== 0) return "The GitHub CLI (gh) isn't installed. Install it and run `gh auth login`, or copy the ticket as Markdown.";
      const auth = await run("gh", ["auth", "status"], { cwd: root });
      if (auth.code !== 0) return "gh isn't signed in. Run `gh auth login`, or copy the ticket as Markdown.";
      return null;
    } catch (e) {
      return `gh couldn't be run: ${(e as Error).message}`;
    }
  };
  return {
    unavailable,
    async create(root, issue) {
      const why = await unavailable(root);
      if (why) throw new TicketError(why);
      // The body goes through a file: no length limit of the command line, no quoting.
      const tmp = await mkdtemp(join(tmpdir(), "inspa-ticket-"));
      try {
        const bodyFile = join(tmp, "body.md");
        await writeFile(bodyFile, issue.body, "utf8");
        const r = await run("gh", ["issue", "create", "--title", issue.title, "--body-file", bodyFile], { cwd: root });
        if (r.code !== 0) throw new TicketError(`gh couldn't create the issue: ${said(r) || `exit ${r.code}`}`);
        const made = parseIssueUrl(r.stdout);
        if (!made) throw new TicketError("gh created the issue but didn't print its address.");
        return made;
      } finally {
        await rm(tmp, { recursive: true, force: true });
      }
    },
    async open(root) {
      const why = await unavailable(root);
      if (why) throw new TicketError(why);
      const r = await run("gh", ["issue", "list", "--state", "open", "--limit", String(MAX_OPEN_ISSUES), "--json", "number,title,url"], { cwd: root });
      if (r.code !== 0) throw new TicketError(`gh couldn't list the issues: ${said(r) || `exit ${r.code}`}`);
      return parseIssueList(r.stdout);
    },
  };
}

function ticketsFile(root: string): string {
  return join(resolve(root), ".inspa", "tickets.json");
}

/** The tickets Inspa remembers for this project, oldest first. A missing or unreadable file → none. */
export async function readTickets(root: string): Promise<TicketRef[]> {
  try {
    const v: unknown = JSON.parse(await readFile(ticketsFile(root), "utf8"));
    return parseTicketRefs(v && typeof v === "object" && !Array.isArray(v) ? (v as { tickets?: unknown }).tickets : v);
  } catch {
    return [];
  }
}

/** Saves go out one at a time per project, so two tickets filed together both land. */
const writing = new Map<string, Promise<unknown>>();

/**
 * Remember a ticket (filed here, or the issue a session was started from). The same issue for the
 * same purpose replaces its earlier record. Resolves with the whole list.
 */
export async function recordTicket(root: string, ticket: TicketRef): Promise<TicketRef[]> {
  const [clean] = parseTicketRefs([ticket]);
  if (!clean) throw new TicketError("A ticket needs an issue number.");
  const key = resolve(root);
  const run = (writing.get(key) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    await ensureScratchDir(root);
    const same = (t: TicketRef) => t.number === clean.number && !!t.started === !!clean.started && (clean.started ? t.session === clean.session : true);
    const next = [...(await readTickets(root)).filter((t) => !same(t)), clean].slice(-MAX_TICKET_REFS);
    await writeFileAtomic(ticketsFile(root), `${JSON.stringify({ tickets: next }, null, 2)}\n`);
    return next;
  });
  writing.set(key, run);
  return run;
}
