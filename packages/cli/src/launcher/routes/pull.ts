/**
 * Open a pull request's branch (#1668); the work is ../pull-request.ts, the screen with the confirmation is
 * packages/ui/src/launcher/screens/open-pull/.
 *
 * - `POST /api/launcher/pull/describe {host, owner, repo, pr?, branch?, headRepo?, headSha?}` answers what the
 *   confirmation shows: the pull request as GitHub has it (title, author, fork, branch, newest commit, `moved`,
 *   `canPush`), the clone it would use (`local: {path, dirty} | null`, else `cloneTo`), the folder of its own it
 *   would get (`worktree`), `trusted`, and which `warning` to show (`short` only for a trusted repository whose
 *   pull request GitHub confirmed is not from a fork; `full` whenever GitHub could not be asked). It clones,
 *   fetches, installs and runs nothing.
 * - `POST /api/launcher/pull/prepare {...same, confirmedSha?, mode?: "worktree" | "checkout"}` does it, after the
 *   person confirmed: one JSON object per line, `{ phase, text, percent? }` ending with
 *   `{ phase: "done", path, sha, moved, notes? }` or `{ phase: "failed", message }`. `confirmedSha` is the commit
 *   the confirmation showed: when what was downloaded is another commit, `notes` says so, and the page shows the
 *   notes before it opens `path` with the usual steps (install, env, dev server, editor). It deletes no folder:
 *   something else at the pull request's folder is a `failed` step that names it. A download is stopped with the
 *   existing `DELETE /api/launcher/clone {fullName}`.
 * - `POST /api/launcher/pull/trust {owner, repo, trusted}`: "Trust this repository", per repository, only
 *   when the person chose it. Answers `{ trusted }`.
 *
 * Every refusal is `{ error: <plain words> }` with a status. The request is checked field by field
 * (`parsePullLink`): a request cannot name a folder, a command, a flag, an env value or a token.
 */
import type { ServerResponse } from "node:http";
import type { CloneRun } from "../clone.js";
import { projectsRoot } from "../clone.js";
import { githubEndpoints } from "../github-auth.js";
import { describePull, parsePullLink, preparePull, PullError, readPull, setTrusted, trustedPath, type PullStep } from "../pull-request.js";
import { recentsPath } from "../recents.js";
import type { LauncherContext, LauncherRoute } from "../server.js";
import { githubAuthOf } from "./github.js";
import { RECENTS_FILE_KEY } from "./recents.js";

/** Tests point the trust list somewhere else with `launcher.state.set("pull.trustFile", path)`. */
export const TRUST_FILE_KEY = "pull.trustFile";

const recentsFile = (launcher: LauncherContext) => (launcher.state.get(RECENTS_FILE_KEY) as string | undefined) ?? recentsPath();
const trustFile = (launcher: LauncherContext) => (launcher.state.get(TRUST_FILE_KEY) as string | undefined) ?? trustedPath();

function github(launcher: LauncherContext): { api: string | null; token: string | null } {
  let token: string | null;
  try {
    token = githubAuthOf(launcher).token();
  } catch {
    token = null;
  }
  return { api: githubEndpoints()?.api ?? null, token };
}

/** The clone runs routes/repos.ts keeps, so its Cancel (`DELETE /api/launcher/clone`) stops a download started here. */
function clonesOf(launcher: LauncherContext): Map<string, CloneRun> {
  let runs = launcher.state.get("clone") as Map<string, CloneRun> | undefined;
  if (!runs) {
    runs = new Map();
    launcher.state.set("clone", runs);
    const made = runs;
    launcher.onClose(async () => void (await Promise.all([...made.values()].map((run) => run.cancel()))));
  }
  return runs;
}

function write(res: ServerResponse, step: PullStep): void {
  if (!res.headersSent) res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" });
  res.write(`${JSON.stringify(step)}\n`);
}

export const routes: LauncherRoute[] = [
  {
    method: "POST",
    path: "/api/launcher/pull/describe",
    async handle({ json, launcher }) {
      const link = parsePullLink(await json());
      const body = await describePull(link, { ...github(launcher), recentsFile: recentsFile(launcher), root: projectsRoot(), trustFile: trustFile(launcher) });
      return { body };
    },
  },
  {
    method: "POST",
    path: "/api/launcher/pull/prepare",
    async handle({ json, res, launcher }) {
      const body = (await json()) as Record<string, unknown>;
      const link = parsePullLink(body);
      const mode = body.mode === undefined || body.mode === "worktree" ? "worktree" : body.mode === "checkout" ? "checkout" : null;
      if (!mode) throw new PullError(400, 'Send "mode" as "worktree" or "checkout".');
      const { api, token } = github(launcher);
      // GitHub is asked again here: what was confirmed is checked against GitHub, not taken from the page.
      const info = await readPull(link, { api, token });
      await preparePull({ link, info, mode, token, recentsFile: recentsFile(launcher), root: projectsRoot(), clones: clonesOf(launcher), onStep: (step) => write(res, step) });
      res.end();
    },
  },
  {
    method: "POST",
    path: "/api/launcher/pull/trust",
    async handle({ json, launcher }) {
      const body = (await json()) as Record<string, unknown>;
      if (typeof body.trusted !== "boolean") throw new PullError(400, 'Send "trusted" as true or false.');
      const link = parsePullLink({ ...body, pr: body.pr ?? 1 });
      setTrusted(trustFile(launcher), link, body.trusted);
      return { body: { trusted: body.trusted } };
    },
  },
];
