/**
 * Session status (#1378): where a design session stands, read from what happened to it and
 * never typed or picked by hand.
 *
 *   Draft       no handoff yet
 *   In review   the handoff's PR is open
 *   Approved    the PR is open and approved
 *   Shipped     the PR is merged
 *   Closed      the PR was closed without merging
 *   Handed off  the session was handed off, and the PR's state can't be read (no `gh`, not signed
 *               in, offline, or no PR was opened for the branch): the last four collapse to this
 *
 * The handoff is the record {@link recordHandoff} leaves on the session; the PR's state comes
 * from `gh pr view`, behind the injectable {@link PrReader} so tests never run the real `gh`.
 *
 *   const info = await sessionStatus(session);              // asks gh
 *   const info = await sessionStatus(session, null);        // never asks: Draft or Handed off
 *   const info = await sessionStatus(session, myReader);    // tests
 */
import { execFile } from "node:child_process";
import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { routeMatches } from "../screen-scope.js";
import type { CommandRunner } from "../handoff.js";
import { deleteSession, liveSteps, type Session, type SessionHandoffRecord } from "./session.js";

export type SessionStatus = "draft" | "in-review" | "approved" | "shipped" | "closed" | "handed-off";

/** The words the designer reads for each status. */
export const SESSION_STATUS_LABELS: Record<SessionStatus, string> = {
  draft: "Draft",
  "in-review": "In review",
  approved: "Approved",
  shipped: "Shipped",
  closed: "Closed",
  "handed-off": "Handed off",
};

/**
 * A PR's checks rolled up to one answer (#1510): failing when any check failed, else running
 * while any is still going, else passing.
 */
export interface PrChecks {
  state: "passing" | "failing" | "running";
  /** How many checks the PR has. */
  total: number;
  /** How many of them failed. */
  failed: number;
  /** The first failing check's name. */
  failing?: string;
}

/** A pull request as `gh pr view` reports it. */
export interface PullRequestState {
  number: number;
  url: string;
  state: "open" | "closed" | "merged";
  /** The review decision is "approved". */
  approved: boolean;
  title?: string;
  /** It is still a draft pull request. */
  draft?: boolean;
  /** Its checks; absent when it has none (or `gh` didn't report them). */
  checks?: PrChecks;
}

/**
 * Reads the state of the PR `ref` (a PR URL, a number, or the handoff branch) of the repo at
 * `root`. Resolves with undefined when it can't be read: `gh` missing or signed out, offline,
 * or no such PR. It never throws.
 */
export type PrReader = (root: string, ref: string) => Promise<PullRequestState | undefined>;

/** How long one `gh pr view` may take before the status falls back to "Handed off". */
export const GH_PR_TIMEOUT_MS = 10_000;

/** Runs `gh` for {@link ghPrReader}: a program that is not there answers 127, as `defaultRunner` does. */
export const ghRunner: CommandRunner = (cmd, args, { cwd }) =>
  new Promise((done) => {
    execFile(cmd, args, { cwd, timeout: GH_PR_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === "number" ? error.code : typeof error.code === "string" ? 127 : 1) : 0;
      done({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
  });

/** The fields the one `gh pr view` call asks for. */
export const GH_PR_FIELDS = "number,url,state,reviewDecision,title,isDraft,statusCheckRollup";

const FAILED_CHECK = new Set(["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"]);
const PASSED_CHECK = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);

/**
 * `gh`'s `statusCheckRollup` (check runs: `name`, `status`, `conclusion`; commit statuses:
 * `context`, `state`) as one {@link PrChecks}, or undefined when there are no checks. Pure.
 */
export function rollUpChecks(v: unknown): PrChecks | undefined {
  if (!Array.isArray(v)) return undefined;
  let total = 0;
  let failed = 0;
  let running = 0;
  let failing: string | undefined;
  for (const raw of v) {
    if (!raw || typeof raw !== "object") continue;
    const c = raw as Record<string, unknown>;
    const up = (x: unknown) => (typeof x === "string" ? x.toUpperCase() : "");
    // A check run has a conclusion once it is done; a commit status only ever has a state.
    const result = up(c.conclusion) || up(c.state);
    total++;
    if (FAILED_CHECK.has(result)) {
      failed++;
      const name = [c.name, c.context, c.workflowName].find((n): n is string => typeof n === "string" && n.trim() !== "");
      failing ??= name?.trim();
    } else if (!PASSED_CHECK.has(result)) running++;
  }
  if (total === 0) return undefined;
  return { state: failed ? "failing" : running ? "running" : "passing", total, failed, ...(failing ? { failing } : {}) };
}

/** The `gh pr view --json …` ({@link GH_PR_FIELDS}) answer as a {@link PullRequestState}, or undefined when it isn't one. */
export function parsePrView(json: string): PullRequestState | undefined {
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  const state = typeof o.state === "string" ? o.state.toLowerCase() : "";
  if (typeof o.number !== "number" || !Number.isInteger(o.number) || (state !== "open" && state !== "closed" && state !== "merged")) return undefined;
  const checks = rollUpChecks(o.statusCheckRollup);
  return {
    number: o.number,
    url: typeof o.url === "string" ? o.url : "",
    state,
    approved: typeof o.reviewDecision === "string" && o.reviewDecision.toUpperCase() === "APPROVED",
    ...(typeof o.title === "string" && o.title.trim() ? { title: o.title.trim() } : {}),
    ...(o.isDraft === true ? { draft: true } : {}),
    ...(checks ? { checks } : {}),
  };
}

/** The default {@link PrReader}: `gh pr view <ref> --json …` in the repo. `run` is injectable (tests pass a mocked `gh`). */
export function ghPrReader(run: CommandRunner = ghRunner): PrReader {
  return async (root, ref) => {
    try {
      const r = await run("gh", ["pr", "view", ref, "--json", GH_PR_FIELDS], { cwd: root });
      return r.code === 0 ? parsePrView(r.stdout) : undefined;
    } catch {
      return undefined;
    }
  };
}

/** The status a handoff record and its PR's state (when readable) add up to. Pure. */
export function derivedStatus(handoff: SessionHandoffRecord | undefined, pr: PullRequestState | undefined): SessionStatus {
  if (!handoff) return "draft";
  if (!pr) return "handed-off";
  if (pr.state === "merged") return "shipped";
  if (pr.state === "closed") return "closed";
  return pr.approved ? "approved" : "in-review";
}

export interface SessionStatusInfo {
  status: SessionStatus;
  /** {@link SESSION_STATUS_LABELS} of `status`. */
  label: string;
  /** The handoff branch, once handed off. */
  branch?: string;
  /**
   * The handoff's PR: from `gh` when it answered, else what the handoff recorded. `title`,
   * `draft` and `checks` (#1510) are there only when `gh` answered.
   */
  pr?: { number: number; url?: string; title?: string; draft?: boolean; checks?: PrChecks };
  /** Handed off, and the session's current step is no longer the one that was handed off. */
  changedSinceHandoff: boolean;
  /** How many steps were made after the handed-off one (0 when the session moved another way, e.g. an undo). */
  changesSinceHandoff: number;
}

/**
 * The session's status. `readPr` (default: `gh`) is asked only for a handed-off session;
 * `null` never asks, so a handed-off session reads "Handed off".
 */
export async function sessionStatus(s: Session, readPr: PrReader | null = ghPrReader()): Promise<SessionStatusInfo> {
  const h = s.handoff;
  if (!h) return { status: "draft", label: SESSION_STATUS_LABELS.draft, changedSinceHandoff: false, changesSinceHandoff: 0 };
  let pr: PullRequestState | undefined;
  if (readPr) {
    try {
      pr = await readPr(s.root, h.prUrl ?? h.branch);
    } catch {
      pr = undefined;
    }
  }
  const status = derivedStatus(h, pr);
  const number = pr?.number ?? h.prNumber;
  const url = pr?.url || h.prUrl;
  const current = s.checkpoints[s.cur]?.sha;
  const changed = current !== h.sha;
  // Steps after the handed-off one count only while that step is still in the session as it was.
  const sameLine = s.checkpoints[h.step]?.sha === h.sha;
  return {
    status,
    label: SESSION_STATUS_LABELS[status],
    branch: h.branch,
    ...(number !== undefined
      ? {
          pr: {
            number,
            ...(url ? { url } : {}),
            ...(pr?.title ? { title: pr.title } : {}),
            ...(pr?.draft ? { draft: true } : {}),
            ...(pr?.checks ? { checks: pr.checks } : {}),
          },
        }
      : {}),
    changedSinceHandoff: changed,
    changesSinceHandoff: changed && sameLine ? liveSteps(s).filter((n) => n > h.step).length : 0,
  };
}

/** A step's route without its query (`/invoices?state=empty` → `/invoices`), or undefined when it has none. */
export function routePath(route: string | undefined): string | undefined {
  if (!route || !route.startsWith("/")) return undefined;
  try {
    return new URL(route, "http://x").pathname;
  } catch {
    return undefined;
  }
}

/** The pages the session changes: those its steps (1..current) were made on and every other one they show on. What was taken back doesn't count. */
export function sessionScreens(s: Pick<Session, "checkpoints" | "cur">): string[] {
  const out = new Set<string>();
  const gone = new Set<number>();
  for (let n = s.cur; n > 0; n--) {
    const back = s.checkpoints[n]?.reverts;
    if (gone.has(n) || !back?.length) continue;
    gone.add(n);
    for (const b of back) gone.add(b);
  }
  for (let n = 1; n <= s.cur; n++) {
    const step = s.checkpoints[n];
    if (!step || gone.has(n)) continue;
    const p = routePath(step.route);
    if (p && !p.startsWith("/__inspa/")) out.add(p);
    for (const page of step.pages ?? []) if (!p || !routeMatches(page, p)) out.add(page);
  }
  return [...out];
}

/**
 * Discard a session (#1378): its checkpoints' private ref, its metadata, its designer notes and
 * its screenshots, i.e. everything Inspa keeps for it under `.inspa/`. The working tree,
 * branches (a handoff branch included) and pull requests are not touched.
 */
export async function discardSession(s: Session): Promise<void> {
  await deleteSession(s);
  const scratch = join(resolve(s.root), ".inspa");
  await rm(join(scratch, "session-notes", `${s.id}.json`), { force: true });
  await rm(join(scratch, "sessions", s.id), { recursive: true, force: true });
}
