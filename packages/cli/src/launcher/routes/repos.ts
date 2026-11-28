/**
 * The designer's repositories and cloning one, for the desktop launcher (#1471); the work is ../clone.ts.
 *
 * - `GET /api/launcher/repos?q=&page=&perPage=` answers `{ repos, page, hasMore, root }`: the repositories
 *   the signed-in designer can read, most recently pushed first, `q` filtering by name. Each repo is
 *   `{ fullName, owner, name, private, description, pushedAt, defaultBranch, cloned, path }`; `root` is
 *   the projects folder (`INSPA_PROJECTS_DIR`, else `~/Inspa`).
 * - `POST /api/launcher/clone {fullName, dir?}` clones into `<root>/<owner>/<repo>` (or `dir`) and
 *   streams one JSON object per line (`application/x-ndjson`): `{ phase, text, percent? }` steps such as
 *   `Downloading 42%` and `Unpacking`, ending with `{ phase: "done", text: "Done", path, existing }` or
 *   `{ phase: "failed", text, error, message }`. A repository that is already in that folder is not
 *   touched: the stream is the one line `done` with `existing: true`. A second POST for a folder that is
 *   being cloned joins the same clone and gets its steps from the start.
 * - `DELETE /api/launcher/clone {fullName, dir?}` stops that clone and removes what it wrote:
 *   `{ cancelled }`. Closing the POST's connection does not stop it (a reloaded window joins it again);
 *   closing the launcher does.
 *
 * A refusal before the stream starts is `{ error: <code>, message: <plain words> }` with a status:
 * 401 `signed-out`, 400 `bad-name` / `bad-folder`, 409 `folder-taken`, 403 `no-access`, 502 `offline`.
 * No reply ever carries the token.
 *
 * The launcher server (#1464) finds this file by itself (it reads `routes/`). The types below are the
 * part of its `LauncherRoute` this file uses, declared here so this file does not depend on it.
 */
import type { ServerResponse } from "node:http";
import { cloneRepo, CloneError, findCloneUrl, listRepos, parseFullName, projectsRoot, resolveDestination, type CloneRun, type CloneStep } from "../clone.js";
import { githubEndpoints } from "../github-auth.js";
import { githubAuthOf } from "./github.js";

interface Launcher {
  state: Map<string, unknown>;
  onClose(fn: () => void | Promise<void>): void;
}
interface Call {
  res: ServerResponse;
  url: URL;
  json(): Promise<unknown>;
  launcher: Launcher;
}
interface Reply {
  status?: number;
  body: unknown;
}
interface Route {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  handle(call: Call): Promise<Reply | void> | Reply | void;
}

const STATE_KEY = "clone";

/** The clones running in this launcher, by destination folder. All are stopped when the launcher closes. */
function clonesOf(launcher: Launcher): Map<string, CloneRun> {
  let runs = launcher.state.get(STATE_KEY) as Map<string, CloneRun> | undefined;
  if (!runs) {
    runs = new Map();
    launcher.state.set(STATE_KEY, runs);
    const made = runs;
    launcher.onClose(async () => void (await Promise.all([...made.values()].map((run) => run.cancel()))));
  }
  return runs;
}

/** The token and the API it belongs to, or a `signed-out` refusal. */
function signedIn(launcher: Launcher): { token: string; api: string } {
  const token = githubAuthOf(launcher).token();
  const api = githubEndpoints()?.api;
  if (!token || !api) throw new CloneError("signed-out");
  return { token, api };
}

async function answer(work: () => Promise<Reply | void> | Reply | void): Promise<Reply | void> {
  try {
    return await work();
  } catch (e) {
    if (e instanceof CloneError) return { status: e.status, body: { error: e.code, message: e.message } };
    throw e;
  }
}

const number = (v: string | null) => (v && /^\d{1,6}$/.test(v) ? Number(v) : undefined);

function request(body: unknown): { fullName: string; dir: unknown } {
  const b = (body && typeof body === "object" ? body : {}) as { fullName?: unknown; dir?: unknown };
  return { fullName: parseFullName(b.fullName).fullName, dir: b.dir };
}

async function stream(res: ServerResponse, steps: AsyncIterable<CloneStep> | CloneStep[]): Promise<void> {
  res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" });
  for await (const step of steps) res.write(`${JSON.stringify(step)}\n`);
  res.end();
}

export const routes: Route[] = [
  {
    method: "GET",
    path: "/api/launcher/repos",
    handle: ({ url, launcher }) =>
      answer(async () => {
        const root = projectsRoot();
        const list = await listRepos({
          ...signedIn(launcher),
          root,
          q: url.searchParams.get("q") ?? "",
          page: number(url.searchParams.get("page")),
          perPage: number(url.searchParams.get("perPage")),
        });
        return { body: { ...list, root } };
      }),
  },
  {
    method: "POST",
    path: "/api/launcher/clone",
    handle: ({ res, json, launcher }) =>
      answer(async () => {
        const { fullName, dir } = request(await json());
        const { dest, state } = resolveDestination({ fullName, root: projectsRoot(), dir });
        if (state === "cloned") return stream(res, [{ phase: "done", text: "Already on this computer", path: dest, existing: true }]);
        const runs = clonesOf(launcher);
        let run = runs.get(dest);
        if (!run) {
          const auth = signedIn(launcher);
          const cloneUrl = await findCloneUrl({ ...auth, fullName });
          // Two requests can get here together: the first to arrive starts the clone, the other joins it.
          run = runs.get(dest);
          if (!run) {
            const started = cloneRepo({ fullName, url: cloneUrl, dest, token: auth.token });
            run = started;
            runs.set(dest, started);
            void started.result.then(() => runs.get(dest) === started && runs.delete(dest));
          }
        }
        return stream(res, run);
      }),
  },
  {
    method: "DELETE",
    path: "/api/launcher/clone",
    handle: ({ json, launcher }) =>
      answer(async () => {
        const { fullName, dir } = request(await json());
        const { dest } = resolveDestination({ fullName, root: projectsRoot(), dir });
        const run = clonesOf(launcher).get(dest);
        if (run) await run.cancel();
        return { body: { cancelled: !!run } };
      }),
  },
];
