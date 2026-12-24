/** The design session a tool in its own process works in: the one `inspa` would resume. */
import { execFile } from "node:child_process";
import { listSessions, type Session } from "@inspa/core";

function head(root: string): Promise<string | undefined> {
  return new Promise((ok) => execFile("git", ["rev-parse", "--verify", "HEAD^{commit}"], { cwd: root }, (err, out) => ok(err ? undefined : out.trim())));
}

/** The newest session starting from HEAD, if there is one. */
export async function currentSession(root: string): Promise<Session | undefined> {
  const h = await head(root);
  const when = (x: Session) => (x.activeAt && x.activeAt > x.createdAt ? x.activeAt : x.createdAt);
  return (await listSessions(root).catch(() => [] as Session[]))
    .filter((x) => x.base === h)
    .sort((a, b) => when(a).localeCompare(when(b)))
    .pop();
}
