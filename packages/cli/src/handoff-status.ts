/**
 * What Create PR shows (protocol `commands/handoff.ts`): where the pull request would go, how far the one being created
 * is, and what came of it. It is kept here, not in the page: closing the pop-up or the tab does not stop a hand-off.
 *
 * - `GET /api/session/handoff` → {@link HandoffStatus}
 * - `GET /api/session/handoff/picture/<file>.png`: a picture of the last hand-off, from its screenshots ref
 * - `POST /api/session/handoff/connect`: sign in to GitHub (github-account.ts). Its code and address are in the status.
 */
import { execFile } from "node:child_process";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, dirname } from "node:path";
import * as core from "@inspa/core";
import type { HandoffStatus } from "@inspa/protocol";
import { githubAccount, type GithubAccount } from "./github-account.js";
import { sendJson } from "./http.js";

export const HANDOFF_PATH = "/api/session/handoff";

const git = (cwd: string, args: string[]) =>
  new Promise<Buffer | null>((done) =>
    execFile("git", args, { cwd, windowsHide: true, encoding: "buffer", maxBuffer: 64 * 1024 * 1024 }, (e, out) => done(e ? null : out)),
  );

/** What went wrong and what to do about it. What git or `gh` printed is never shown. */
const PROBLEMS: Record<core.HandoffProblem, string> = {
  "no-remote": "This project isn't on GitHub yet, so there is nowhere to send a pull request. Save the changes as a file and give it to your engineers.",
  "no-base": "The branch this design started from isn't on GitHub yet. Ask an engineer to put it there, then try again.",
  "no-access": "Your GitHub account can't add changes to this project. Ask its owner for access, then try again.",
  "not-allowed":
    "This project's organization on GitHub hasn't approved Inspa yet. Ask one of its owners to approve it (Settings, then Third-party Access), then try again.",
  "sign-in": "GitHub didn't accept the sign-in on this computer. Connect GitHub, then try again.",
  behind:
    "Someone else changed this pull request since you last sent it, so nothing was sent over their work. Make a copy of this design and create a new pull request from it.",
  "own-checks": "This project checks changes before they are sent, and these didn't pass. Ask an engineer to look, then try again.",
  refused: "This project's rules on GitHub didn't let the changes in. Ask an engineer to look, then try again.",
  offline: "GitHub can't be reached. Check your internet connection, then try again.",
  "not-opened": "Your changes are there, and one step is left: open the pull request on its page.",
  failed: "GitHub didn't take the changes. Try again in a moment.",
};

/** The project folder's name as one GitHub takes; a design's folder is inside the project's. Undefined without a commit to send. */
async function nameOnGithub(root: string): Promise<string | undefined> {
  if (!(await git(root, ["rev-parse", "--verify", "--quiet", "HEAD"]))) return undefined;
  const dir = (await git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]))?.toString().trim();
  const slug = basename(dir && basename(dir) === ".git" ? dirname(dir) : root)
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$|\.git$/g, "")
    .slice(0, 100);
  return slug || "my-project";
}

type Progress = NonNullable<HandoffStatus["progress"]>;

export function createHandoffStatus(o: {
  root: string;
  session: () => core.Session | undefined;
  /** The branch the pull request goes into. */
  into: () => Promise<string>;
  prReader: core.PrReader | null;
  /** Default: the one this computer has. */
  github?: GithubAccount;
}) {
  let last: { id: string; sha: string; progress: Progress; screenshotsRef?: string } | undefined;
  const github = o.github ?? githubAccount();

  const shaOf = (s: core.Session) => s.checkpoints[s.cur]!.sha;

  async function status(): Promise<HandoffStatus> {
    const s = o.session();
    const remote = (await git(o.root, ["remote", "get-url", "origin"]))?.toString().trim() || null;
    const repo = remote ? (core.githubRepoUrl(remote)?.replace("https://github.com/", "") ?? null) : null;
    // What came of the last one stands until the session changes.
    const live = s && last?.id === s.id && (last.progress.state === "running" || last.sha === shaOf(s)) ? last.progress : null;
    const { status, pr, changedSinceHandoff } = s ? await core.sessionStatus(s, live ? null : o.prReader) : { status: "draft" as const };
    return {
      into: await o.into(),
      repo,
      hosted: !!remote,
      ...(remote ? {} : { publishAs: await nameOnGithub(o.root) }),
      ...(pr?.url ? { pr: { number: pr.number, url: pr.url, open: status !== "shipped" && status !== "closed", changed: !!changedSinceHandoff } } : {}),
      progress: live,
      connect: github.connecting(),
    };
  }

  return {
    running: (s: core.Session) => last?.id === s.id && last.progress.state === "running",
    /** A hand-off of `s` starts; the calls it answers with keep the status. */
    begin(s: core.Session, asked: { draft: boolean; pictures: boolean }) {
      const branch = s.design?.branch ?? `inspa/${core.handoffSlug(s.name)}`;
      const mine: NonNullable<typeof last> = (last = {
        id: s.id,
        sha: shaOf(s),
        progress: { state: "running", step: "check", branch, draft: asked.draft, ...(asked.pictures ? { pictures: { done: 0, total: 0 } } : {}) },
      });
      if (github.connecting()?.state !== "waiting") github.cancel();
      return {
        progress(p: core.HandoffProgress) {
          const now = mine.progress;
          now.step = p.step;
          if (p.step === "check" && p.lines !== undefined) now.lines = p.lines;
          if (p.step === "pictures" && asked.pictures) now.pictures = { done: p.done, total: p.total };
          if (p.step === "push" && p.output) now.output = p.output;
        },
        async done(r: core.SessionHandoffResult) {
          // The first page that has both: one that couldn't be opened has no picture.
          const before = r.screenshotsRef
            ? r.screenshots.find((f) => /^shot-\d+-before\.png$/.test(f) && r.screenshots.includes(f.replace("before", "after")))
            : undefined;
          const after = before?.replace("before", "after");
          const url = (f: string) => `${HANDOFF_PATH}/picture/${f}?v=${r.commits.at(-1)?.slice(0, 12)}`;
          // Not on the remote: the changes can still be sent as a patch.
          const patch = core.reachedRemote(r) ? null : await git(s.root, ["format-patch", "--stdout", "--binary", `${r.commits[0]}^..${r.commits.at(-1)}`]);
          if (r.screenshotsRef) mine.screenshotsRef = r.screenshotsRef;
          mine.progress = {
            ...mine.progress,
            state: "done",
            branch: r.branch,
            result: {
              prUrl: r.prUrl,
              pushed: core.reachedRemote(r),
              ...(r.addedToPr ? { added: true } : {}),
              ...(r.compareUrl ? { compareUrl: r.compareUrl } : {}),
              ...(r.problem ? { reason: PROBLEMS[r.problem], problem: r.problem } : r.manualReason ? { reason: r.manualReason } : {}),
              ...(r.warning ? { warning: r.warning } : {}),
              // Without `gh`, Inspa's own sign-in is the way on.
              ...(r.needsGithub ? { needsGithub: github.ownSignIn ? ("sign-in" as const) : r.needsGithub } : {}),
              ...(r.screenshotsSkipped ? { picturesSkipped: r.screenshotsSkipped } : {}),
              ...(before && after ? { before: url(before), after: url(after) } : {}),
              ...(patch ? { patch: patch.toString() } : {}),
            },
          };
        },
        failed(e: unknown) {
          const known = e instanceof core.HandoffError || e instanceof core.SessionConflictError;
          const error = known ? e.message : "Inspa couldn't get your changes ready. Nothing was sent. Try again.";
          mine.progress = { ...mine.progress, state: "failed", error };
        },
      };
    },
    async handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
      if (path === HANDOFF_PATH && req.method === "GET") sendJson(res, 200, await status());
      else if (path === `${HANDOFF_PATH}/connect` && req.method === "POST") {
        github.connect();
        sendJson(res, 200, { ok: true });
      } else if (path.startsWith(`${HANDOFF_PATH}/picture/`) && req.method === "GET") {
        const file = /^shot-\d+-(before|after)\.png$/.exec(path.slice(`${HANDOFF_PATH}/picture/`.length))?.[0];
        const png = file && last?.screenshotsRef ? await git(o.root, ["cat-file", "blob", `${last.screenshotsRef}:${file}`]) : null;
        if (!png) sendJson(res, 404, { error: "No such picture" });
        else res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" }).end(png);
      } else return false;
      return true;
    },
  };
}
