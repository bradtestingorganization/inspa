/**
 * What Create PR shows (protocol `commands/handoff.ts`): where the pull request would go, how far the one being created
 * is, and what came of it. It is kept here, not in the page: closing the pop-up or the tab does not stop a hand-off.
 *
 * - `GET /api/session/handoff` → {@link HandoffStatus}
 * - `GET /api/session/handoff/picture/<file>.png`: a picture of the last hand-off, from its screenshots ref
 * - `POST /api/session/handoff/connect`: GitHub's own sign-in (`gh auth login`). Its code and address are in the status;
 *   `gh` keeps the login, Inspa never sees a token.
 */
import { execFile, spawn as nodeSpawn } from "node:child_process";
import type { IncomingMessage, ServerResponse } from "node:http";
import * as core from "@inspa/core";
import type { HandoffStatus } from "@inspa/protocol";
import { sendJson } from "./http.js";

/** One run of a login command: its exit code and what it printed. Tests pass a stub. */
export type LoginRunner = (
  cmd: { bin: string; args: string[]; stdin?: string },
  onLine: (line: string) => void,
  /** Aborted when the login took too long: the login is stopped. */
  signal?: AbortSignal,
) => Promise<{ code: number | null }>;

/** Spawn the login with no shell; stdout and stderr line by line; stdin closed after the key (if any). */
export const spawnLogin: LoginRunner = (cmd, onLine, signal) =>
  new Promise((resolve) => {
    let child;
    try {
      child = nodeSpawn(cmd.bin, cmd.args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, ...(signal ? { signal } : {}) });
    } catch (e) {
      onLine((e as Error).message);
      resolve({ code: null });
      return;
    }
    let buf = "";
    const feed = (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      let at;
      while ((at = buf.indexOf("\n")) >= 0) {
        onLine(buf.slice(0, at));
        buf = buf.slice(at + 1);
      }
    };
    child.stdout.on("data", feed);
    child.stderr.on("data", feed);
    child.on("error", (e) => {
      onLine(e.message);
      resolve({ code: null });
    });
    child.on("close", (code) => {
      if (buf) onLine(buf);
      resolve({ code });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(cmd.stdin ?? "");
  });

export const HANDOFF_PATH = "/api/session/handoff";
const LOGIN = { bin: "gh", args: ["auth", "login", "--hostname", "github.com", "--git-protocol", "https", "--web"] };
const LOGIN_TIMEOUT_MS = 15 * 60_000;

const git = (cwd: string, args: string[]) =>
  new Promise<Buffer | null>((done) =>
    execFile("git", args, { cwd, windowsHide: true, encoding: "buffer", maxBuffer: 64 * 1024 * 1024 }, (e, out) => done(e ? null : out)),
  );

/** What went wrong and what to do about it. What git or `gh` printed is never shown. */
const PROBLEMS: Record<core.HandoffProblem, string> = {
  "no-remote": "This project isn't on GitHub yet, so there is nowhere to send a pull request. Save the changes as a file and give it to your engineers.",
  "no-base": "The branch this design started from isn't on GitHub yet. Ask an engineer to put it there, then try again.",
  "no-access": "Your GitHub account can't add changes to this project. Ask its owner for access, then try again.",
  "sign-in": "GitHub didn't accept the sign-in on this computer. Connect GitHub, then try again.",
  behind:
    "Someone else changed this pull request since you last sent it, so nothing was sent over their work. Make a copy of this design and create a new pull request from it.",
  "own-checks": "This project checks changes before they are sent, and these didn't pass. Ask an engineer to look, then try again.",
  refused: "This project's rules on GitHub didn't let the changes in. Ask an engineer to look, then try again.",
  offline: "GitHub can't be reached. Check your internet connection, then try again.",
  "not-opened": "Your changes are there, and one step is left: open the pull request on its page.",
  failed: "GitHub didn't take the changes. Try again in a moment.",
};

type Progress = NonNullable<HandoffStatus["progress"]>;

export function createHandoffStatus(o: {
  root: string;
  session: () => core.Session | undefined;
  /** The branch the pull request goes into. */
  into: () => Promise<string>;
  prReader: core.PrReader | null;
  login?: LoginRunner;
}) {
  let last: { id: string; sha: string; progress: Progress; screenshotsRef?: string } | undefined;
  let connect: HandoffStatus["connect"] = null;
  let login: AbortController | undefined;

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
      ...(pr?.url ? { pr: { number: pr.number, url: pr.url, open: status !== "shipped" && status !== "closed", changed: !!changedSinceHandoff } } : {}),
      progress: live,
      connect,
    };
  }

  function startLogin(): void {
    if (login) return;
    connect = { state: "waiting" };
    const stop = (login = new AbortController());
    const timer = setTimeout(() => stop.abort(), LOGIN_TIMEOUT_MS);
    let said = "";
    void (o.login ?? spawnLogin)(
      LOGIN,
      (line) => {
        if (line.trim()) said = line.trim();
        const code = /\b[A-Z0-9]{4}-[A-Z0-9]{4}\b/.exec(line)?.[0];
        const url = /https:\/\/github\.com\/[^\s"'<>]+/.exec(line)?.[0];
        connect = { ...connect, state: "waiting", ...(code ? { code } : {}), ...(url ? { url } : {}) };
      },
      stop.signal,
    ).then(({ code }) => {
      clearTimeout(timer);
      login = undefined;
      connect = code === 0 ? { state: "connected" } : { state: "failed", message: said.slice(0, 300) || "The sign-in didn't finish." };
    });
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
      connect = null;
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
              ...(r.needsGithub ? { needsGithub: r.needsGithub } : {}),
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
        startLogin();
        sendJson(res, 200, { ok: true });
      } else if (path.startsWith(`${HANDOFF_PATH}/picture/`) && req.method === "GET") {
        const file = /^shot-\d+-(before|after)\.png$/.exec(path.slice(`${HANDOFF_PATH}/picture/`.length))?.[0];
        const png = file && last?.screenshotsRef ? await git(o.root, ["cat-file", "blob", `${last.screenshotsRef}:${file}`]) : null;
        if (!png) sendJson(res, 404, { error: "No such picture" });
        else res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" }).end(png);
      } else return false;
      return true;
    },
    close: () => login?.abort(),
  };
}
