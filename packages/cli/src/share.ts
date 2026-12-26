/**
 * Share links on Inspa Cloud (its repo: inspa-cloud, `docs/server.md`): sends a build of the app (core `pages/snapshot.ts`)
 * and gets back a link. Only files Cloud doesn't have yet are sent, so an update of a link is quick.
 */
import { createHash } from "node:crypto";
import path from "node:path";
import { buildSnapshot, SCRATCH_DIR, SnapshotBuildError, SnapshotRefusedError } from "@inspa/core";
import type { SharedLink, SharedLinkDetail, SharePage } from "@inspa/protocol";
import { api, CloudError, credentialsPath, readCredentials, type ApiReply, type CloudDeps } from "./cloud-auth.js";
import { shareData } from "./share-data.js";

/** Its message is a sentence for the person. */
export class ShareError extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message);
  }
}

export const SIGNED_OUT = "Sign in to Inspa Cloud first.";
export const NOT_ANSWERING = "Inspa Cloud isn't answering. Check your internet connection, then try again.";
const SENDING = 6;

/** One call to Cloud as the person signed in on this computer. */
export async function asPerson<T>(deps: CloudDeps, method: string, at: string, body?: unknown): Promise<T> {
  const who = readCredentials(credentialsPath(deps.env));
  if (!who) throw new ShareError(SIGNED_OUT, 401);
  let r: ApiReply;
  try {
    r = await api(deps, who.cloud, method, at, { token: who.token, body, timeoutMs: 30_000 });
  } catch (e) {
    if (e instanceof CloudError) throw new ShareError(NOT_ANSWERING, 502);
    throw e;
  }
  if (r.status === 401) throw new ShareError("Your sign-in to Inspa Cloud has ended. Sign in again.", 401);
  if (r.status >= 400) {
    const said: unknown = r.body?.message;
    throw new ShareError(typeof said === "string" ? said : "Inspa Cloud couldn't do that. Try again in a minute.", r.status < 500 ? r.status : 502);
  }
  return r.body as T;
}

export async function sendFile(deps: CloudDeps, sha: string, data: Buffer): Promise<void> {
  const who = readCredentials(credentialsPath(deps.env));
  if (!who) throw new ShareError(SIGNED_OUT, 401);
  let said: string | undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
    const res = await (deps.fetch ?? fetch)(`${who.cloud}/api/blobs/${sha}`, {
      method: "PUT",
      headers: { authorization: `Bearer ${who.token}`, "content-type": "application/octet-stream" },
      body: new Uint8Array(data),
      signal: AbortSignal.timeout(120_000),
    }).catch(() => undefined);
    if (res?.ok) return;
    const { message } = ((await res?.json().catch(() => undefined)) ?? {}) as { message?: string };
    said = message;
    // A refusal stays one; only a hiccup is worth another try.
    if (res && res.status < 500 && res.status !== 429) break;
  }
  throw new ShareError(said ?? NOT_ANSWERING, 502);
}

/** The project's folder name, also when `root` is a design's own copy of it. */
export function projectName(root: string): string {
  const at = path.resolve(root);
  const copy = at.lastIndexOf(`${path.sep}${SCRATCH_DIR}${path.sep}worktrees${path.sep}`);
  return path.basename(copy < 0 ? at : at.slice(0, copy)).slice(0, 100) || "project";
}

export async function readLinks(deps: CloudDeps, root: string): Promise<SharedLink[]> {
  const { shares } = await asPerson<{ shares: SharedLink[] }>(deps, "GET", `/api/shares?project=${encodeURIComponent(projectName(root))}`);
  return shares;
}

/** One link, or its comments (`/comments`, `/comments/<id>`). */
export const onLink = (deps: CloudDeps, method: string, link: string, body?: unknown): Promise<SharedLinkDetail> =>
  asPerson(deps, method, `/api/shares/${link}`, body);

export interface CreateLink {
  pages: SharePage[];
  /** The link this is the next version of. */
  link?: string;
  title?: string;
  password?: string;
  comments?: boolean;
  /** What changed, for the people who open it. */
  note?: string;
}

export async function createLink(deps: CloudDeps, root: string, opts: CreateLink): Promise<{ link: SharedLinkDetail; leftOut: string[] }> {
  // First: a build takes a while, and is for nothing without a sign-in.
  const { filesOrigin } = await asPerson<{ filesOrigin: string }>(deps, "GET", "/api/me");
  const made = await buildSnapshot({
    root,
    siteUrl: filesOrigin,
    frames: opts.pages.map(({ route, ...page }) => {
      const url = new URL(route, "http://app");
      return { ...page, route: url.pathname, search: url.search };
    }),
    data: shareData(root),
  }).catch((e: unknown) => {
    if (e instanceof SnapshotBuildError || e instanceof SnapshotRefusedError) throw new ShareError(e.message);
    throw e;
  });
  if (!made.ok) throw new ShareError(made.message);

  const files = made.files.map((f) => {
    const data = typeof f.data === "string" ? Buffer.from(f.data) : f.data;
    return { path: f.path, data, sha: createHash("sha256").update(data).digest("hex") };
  });
  const { missing } = await asPerson<{ missing: string[] }>(deps, "POST", "/api/versions", {
    id: made.id,
    kind: made.kind,
    project: projectName(root),
    title: opts.title ?? projectName(root),
    pages: made.pages,
    files: files.map((f) => ({ path: f.path, sha: f.sha, size: f.data.length })),
  });
  const bySha = new Map(files.map((f) => [f.sha, f.data]));
  const left = [...missing];
  await Promise.all(
    Array.from({ length: SENDING }, async () => {
      for (let sha = left.pop(); sha; sha = left.pop()) await sendFile(deps, sha, bySha.get(sha)!);
    }),
  );
  const link = await asPerson<SharedLinkDetail>(deps, "POST", `/api/versions/${made.id}/publish`, {
    share: opts.link,
    title: opts.title,
    password: opts.password,
    comments: opts.comments,
    note: opts.note,
  });
  return { link, leftOut: made.leftOut };
}
