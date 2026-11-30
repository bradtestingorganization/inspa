/**
 * The session's branch against main for the editor's session chip and menu (E07 SH-11):
 *
 *   GET  /api/session/branch   →  { branch, from, behind, conflict }   `behind`: commits on main this branch lacks
 *   POST /api/session/catch-up →  { ok: true, behind: 0 } | 409 { error }   merges main into the branch; a merge that
 *                                 conflicts is aborted, so the files stay as they were.
 *
 * Mounted through `startInspaServer`'s `api` option (index.ts). Read-only apart from the merge.
 */
import { execFile } from "node:child_process";
import type { IncomingMessage, ServerResponse } from "node:http";
import { sendJson } from "./http.js";

const git = (cwd: string, args: string[]) =>
  new Promise<{ ok: boolean; out: string }>((resolve) => {
    execFile("git", args, { cwd, timeout: 30_000 }, (err, stdout, stderr) => resolve({ ok: !err, out: (stdout || stderr || "").trim() }));
  });

async function mainRef(cwd: string): Promise<string | null> {
  for (const ref of ["origin/main", "main", "origin/master", "master"]) if ((await git(cwd, ["rev-parse", "--verify", "--quiet", ref])).ok) return ref;
  return null;
}

export async function branchFacts(cwd: string): Promise<{ branch: string | null; from: string | null; behind: number; conflict: boolean }> {
  const head = await git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const main = await mainRef(cwd);
  const branch = head.ok && head.out !== "HEAD" ? head.out : null;
  if (!main) return { branch, from: null, behind: 0, conflict: false };
  const behind = Number((await git(cwd, ["rev-list", "--count", `HEAD..${main}`])).out) || 0;
  // merge-tree exits 1 when a merge would conflict (git 2.38+); older gits fail differently and read as no conflict.
  const conflict = behind > 0 && (await git(cwd, ["merge-tree", "--write-tree", "HEAD", main])).out.includes("CONFLICT");
  return { branch, from: main.replace(/^origin\//, ""), behind, conflict };
}

export function createBranchApi(cwd: string) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (path === "/api/session/branch" && req.method === "GET") {
      sendJson(res, 200, await branchFacts(cwd));
      return true;
    }
    if (path !== "/api/session/catch-up") return false;
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "method not allowed" });
      return true;
    }
    const main = await mainRef(cwd);
    if (!main) {
      sendJson(res, 409, { error: "There is no main branch to catch up with." });
      return true;
    }
    const merged = await git(cwd, ["merge", "--no-edit", main]);
    if (!merged.ok) {
      await git(cwd, ["merge", "--abort"]);
      sendJson(res, 409, { error: "main changed the same lines as this session. Nothing was changed." });
      return true;
    }
    sendJson(res, 200, { ok: true, behind: 0 });
    return true;
  };
}
