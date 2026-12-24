/**
 * `GET /api/session/reviews`: what reviewers wrote on the open design's pull request (core `session/reviews.ts`). GitHub
 * is asked at most every {@link ASK_MS}; which comments are fixed is worked out each time.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import * as core from "@inspa/core";
import type { Reviews } from "@inspa/protocol";
import { sendJson } from "./http.js";

export const REVIEWS_PATH = "/api/session/reviews";
const ASK_MS = 20_000;

type Read = Awaited<ReturnType<core.ReviewReader>>;

export function createReviews(o: {
  session: () => core.Session | undefined;
  read: core.ReviewReader | null;
  /** The pull request the project was opened from, when the design's changes go on it. */
  openedFrom?: () => Promise<string | undefined>;
  now?: () => number;
}) {
  const now = o.now ?? Date.now;
  let last: { url: string; root: string; at: number; read: Promise<Read> } | undefined;
  /** The last answer GitHub gave: it stands while GitHub can't be reached. */
  let known: { url: string; read: NonNullable<Read> } | undefined;

  const ask = async (root: string, url: string): Promise<Read> => {
    const got = await o.read!(root, url);
    return got && { ...got, comments: await core.placeReviews(root, got.comments) };
  };

  async function reviews(): Promise<Reviews> {
    const none: Reviews = { pr: null, comments: [], others: 0 };
    const s = o.session();
    const url = s && (s.handoff?.prUrl ?? (await o.openedFrom?.()));
    if (!s || !url || !o.read) return none;
    if (last?.url !== url || last.root !== s.root || now() - last.at > ASK_MS) last = { url, root: s.root, at: now(), read: ask(s.root, url) };
    const got = await last.read;
    if (got) known = { url, read: got };
    const shown = got ?? (known?.url === url ? known.read : undefined);
    if (shown && !shown.open) return none;
    return {
      pr: { number: s.handoff?.prNumber ?? Number(/\d+$/.exec(url)?.[0] ?? 0), url },
      ...core.reviewsNow(s, shown?.comments ?? []),
      ...(got ? {} : { error: "The comments couldn't be read from GitHub. Inspa tries again by itself." }),
    };
  }

  return {
    async handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
      if (path !== REVIEWS_PATH || req.method !== "GET") return false;
      sendJson(res, 200, await reviews());
      return true;
    },
  };
}
