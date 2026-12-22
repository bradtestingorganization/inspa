/**
 * Attach (#1427, zero-config install): find this project's running dev server, or start one.
 *
 * ## Interface (#1428 wires it into `inspa start`; nothing calls it from the CLI yet)
 *
 *   const project = detectProject(dir, nodeDetectFs);          // ../detect
 *   const found = await findRunningDevServer(project);
 *   found.server    // AttachedDevServer | null: { url, host, port, pid, verifiedBy: "cwd" | "fingerprint", reason }
 *   found.reason    // why it was accepted, or why there is none (names each server that was turned down)
 *   found.checked   // every address tried: { url, verdict, reason, verifiedBy, pid, cwd }
 *
 *   const started = await startDevServer(project);             // throws DevServerStartError
 *   started.url; started.readyBy ("banner" or "port"); started.command; started.output()
 *
 *   const { server, found } = await findOrStartDevServer(project);   // the two above, in that order
 *   server.owned    // false: attached, `stop()` does nothing. true: started, `stop()` ends its process tree.
 *   await server.stop();   // always safe to call on exit
 *
 * ## Which server is this project's (`findRunningDevServer`)
 * - It tries `candidatePorts(project)`: the detected port and the next few (a dev server that finds its
 *   port busy moves up), then the same from the framework's default port; each on localhost, 127.0.0.1
 *   and ::1. Two servers can share a port number on different addresses, so each address is judged alone.
 * - A server must answer `GET /` (redirects on its own origin are followed) with an HTML page, at any status.
 * - macOS and Linux: the process listening on the address that answered must have its working directory
 *   in the project folder (or below it). Listeners come from `lsof` on macOS, `ss` then `lsof` on Linux;
 *   the directory from `lsof -d cwd` on macOS and `/proc/<pid>/cwd` on Linux. A process that runs
 *   somewhere else is another app: turned down, whatever it serves.
 * - Where that cannot be told (Windows; another user's process; no `lsof`/`ss`; a container's forwarded
 *   port), a fingerprint decides: the server must answer the way the detected framework's dev server
 *   does (`/@vite/client` for Vite, React Router, Remix and Astro; `/_next/` in the page for Next; the
 *   `bundle.js` page or `/webpack-dev-server` for CRA and webpack), and when the project has its own
 *   index.html, the page must load the module scripts that file names. This is weaker than the
 *   directory check: two apps of one framework without an index.html look the same. An unknown framework
 *   has no fingerprint and is never attached to this way.
 * - Inspa's own proxy (../proxy) is never accepted.
 * - It never throws. Nothing found, or nothing that passed: `server` is null and `reason` says why.
 *
 * ## Starting (`startDevServer`)
 * - Runs `<package manager> run <dev script>` in the project folder (`devCommand`: npm puts `--` before
 *   extra arguments, pnpm, yarn and bun do not), with `BROWSER=none` so no browser tab opens.
 * - Ready when the server prints a known banner (`parseReadyBanner`: Vite, Next, Astro, CRA,
 *   webpack-dev-server, React Router, Remix) or when one of the candidate ports starts to answer.
 *   Ports that answered before the start belong to other servers and are not watched.
 * - `stop()` signals the server's process group (SIGTERM, then SIGKILL after `killGraceMs`) and
 *   resolves when the whole group is gone; on Windows it runs `taskkill /T /F`. If the CLI exits without
 *   calling it, an "exit" hook still sends SIGTERM to the group (./cleanup.ts: also SIGINT, SIGTERM, SIGHUP).
 *   A death no hook sees (SIGKILL, a fatal error) is covered by the group lifeline (`watchGroup` in
 *   ../launcher/owned.ts, #1568): a watcher process stops the group once the CLI is gone.
 */
import type { DetectedProject } from "../detect/index.js";
import { findRunningDevServer, type AttachedDevServer, type FindOptions, type FindResult } from "./find.js";
import { startDevServer, type StartedDevServer, type StartOptions } from "./start.js";

export * from "./find.js";
export * from "./start.js";
export { parseNextHome, platformOwnerLookup, type Listener, type OwnerLookup } from "./owner.js";
export { httpProbe, LOCAL_HOSTS, type Probe, type ProbeResponse } from "./probe.js";

/** The project's dev server: one that was already running (`owned: false`) or one Inspa started. */
export type DevServerHandle = AttachedDevServer | StartedDevServer;

/**
 * Attach to the project's running dev server, or start it. `found` is the search result either way,
 * so the caller can say why a server on the expected port was not used. Throws `DevServerStartError`
 * when there is nothing to attach to and the start fails.
 */
export async function findOrStartDevServer(
  project: DetectedProject,
  opts: { find?: FindOptions; start?: StartOptions } = {},
): Promise<{ server: DevServerHandle; found: FindResult }> {
  const found = await findRunningDevServer(project, opts.find);
  if (found.server) return { server: found.server, found };
  return { server: await startDevServer(project, opts.start), found };
}
