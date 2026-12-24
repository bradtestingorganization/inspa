/**
 * The comments on the open design's pull request (`GET /api/session/reviews`, cli `reviews-api.ts`), kept fresh for Chat,
 * and Ask to fix: the comment goes to the agent as a message, and once the fix is in the design the same pull request
 * gets it. It is sent by itself only when the fixes asked for here are all that is new, and people of the project wrote
 * the comments; else Chat has a button for it.
 */
import { isLive, NO_REVIEWS, needsYou, reviews, toast, type ReviewCommands, type RunsHost, type SessionStore } from "@inspa/editor";
import type { ReviewComment, Reviews } from "@inspa/protocol";
import { useEffect, useMemo } from "react";
import type { InspaApi } from "../api.js";
import { handoffCommands } from "./handoffHost.js";
import { PROMPT_EVENT, type PromptDetail } from "./hostRuns.js";

export const REVIEWS_POLL_MS = 30_000;

/** Whether what is fixed goes to the pull request without being asked again. */
export function sendsItself(r: Pick<Reviews, "comments" | "others">, asked: ReadonlySet<string>): boolean {
  const fixed = r.comments.filter((c) => c.fix === "changed");
  return fixed.length > 0 && r.others === 0 && fixed.every((c) => c.team && asked.has(c.id));
}

/** The message that asks for the fix. The comment itself goes beside it, never as the designer's words. */
export function fixMessage(c: ReviewComment, about: string): PromptDetail {
  const { id, file, line, said, page } = c;
  return {
    prompt: `Fix ${said[0]!.author}'s comment on ${about}`,
    review: { id, said, ...(file ? { file } : {}), ...(line ? { line } : {}) },
    target: { kind: "open", ...(page ? { visible: [page], focus: page } : {}) },
    ...(page ? { route: page } : {}),
  };
}

export interface ReviewsHost extends ReviewCommands {
  refresh(): Promise<void>;
}

export function createReviewsHost(
  send: () => Promise<string | null>,
  runs: Pick<RunsHost, "store">,
  read: () => Promise<Reviews> = async () => {
    const res = await fetch("/api/session/reviews");
    if (!res.ok) throw new Error(`${res.status}`);
    return (await res.json()) as Reviews;
  },
): ReviewsHost {
  /** Asked for in this window. */
  const asked = new Set<string>();
  let seen: Set<string> | undefined;
  const key = (c: ReviewComment) => `${c.id} ${c.at}`;
  let turn = Promise.resolve();

  const load = async () => {
    const next = await read().catch(() => null);
    if (!next) return;
    reviews.setState({ error: undefined, ...next });
    const fresh = seen ? next.comments.filter((c) => !seen!.has(key(c))) : [];
    if (fresh.length && next.pr) toast(`${fresh.length === 1 ? "A new comment" : `${fresh.length} new comments`} on pull request ${next.pr.number}`);
    seen = next.pr ? new Set(next.comments.map(key)) : undefined;
  };

  const deliver = async () => {
    reviews.setState({ sending: true, failed: null });
    const failed = await send().catch((e: unknown) => (e as Error).message || "The pull request wasn't updated.");
    await load();
    // An edit is going: it is sent after that one.
    const later = !!failed && /still running/.test(failed);
    reviews.setState({ sending: false, failed: later ? null : failed });
    const { pr } = reviews.getState();
    if (!failed && pr) toast(`Pull request ${pr.number} has the fix`);
  };

  const refresh = () =>
    (turn = turn.then(async () => {
      await load();
      const s = reviews.getState();
      const busy = runs.store.getState().runs.some((r) => (isLive(r) || r.state === "queued") && !needsYou(r));
      if (!busy && !s.failed && sendsItself(s, asked)) await deliver();
    }));

  return {
    refresh,
    ask(c, about) {
      asked.add(c.id);
      reviews.setState({ failed: null });
      window.dispatchEvent(new CustomEvent(PROMPT_EVENT, { detail: fixMessage(c, about) }));
    },
    send: () => (turn = turn.then(deliver)),
  };
}

/** Keeps the comments of the open design, and gives Chat what can be done about them. */
export function useHostReviews(api: InspaApi, session: SessionStore, runs: RunsHost): ReviewCommands {
  const host = useMemo(() => {
    const { sendHandoff, handoffStatus } = handoffCommands(api);
    return createReviewsHost(async () => {
      if (!sendHandoff || !handoffStatus) return "Pull requests aren't ready yet.";
      await sendHandoff({ title: "", notes: "", pictures: false, draft: true, push: true });
      const done = (await handoffStatus()).progress?.result;
      return done && !done.pushed ? (done.reason ?? "The pull request wasn't updated.") : null;
    }, runs);
  }, [api, runs]);
  useEffect(() => {
    const again = () => void (document.visibilityState === "visible" && host.refresh());
    again();
    const timer = setInterval(again, REVIEWS_POLL_MS);
    window.addEventListener("focus", again);
    const off = session.subscribe((s, prev) => void ((s.cur !== prev.cur || s.steps.length !== prev.steps.length) && host.refresh()));
    // The last run going ended: what it was waiting for can be sent.
    const offRuns = runs.store.subscribe((s, prev) => void (s.runs.filter(isLive).length < prev.runs.filter(isLive).length && host.refresh()));
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", again);
      off();
      offRuns();
      reviews.setState(NO_REVIEWS, true);
    };
  }, [host, session, runs]);
  return host;
}
