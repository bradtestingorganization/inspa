/**
 * A dev server that holds the project's port but has not answered yet (#1617).
 *
 * `findRunningDevServer` gives each address 1.5 s to answer. A dev server that builds a page on its
 * first request takes longer than that the first time: `next dev` prints "Ready", and its first
 * `GET /` then compiles the page for two seconds or more (much more in a large app). To the search it
 * looks like nothing is there, and ./starting.ts only covers a process that began less than a minute
 * ago. `inspa` then started a second `next dev` of the same app on the next port; the two share one
 * `.next` folder and break each other's build.
 *
 * So before `inspa` starts its own, it holds one request open at each address of the framework's usual
 * ports where nothing answered (`holdRequests`). An address nobody listens on refuses at once, and an
 * HTTPS server breaks the connection at once: those cost nothing. An address that takes the request and
 * keeps it is a server that is busy; `inspa` waits for its first answer, then looks again, and the usual
 * rules of ./find.ts decide whether that server is this project's.
 *
 * Which ports are asked (`findSilentListeners`): every usual port where no address answered, except
 * one whose listening process is known to run outside the project (another app's server is not waited
 * for). Where the platform names a listener that runs in the project, the message names its process;
 * where it cannot tell who listens (Windows, another user's process, a tool that does not see the
 * socket), the port is still asked, because only a held request shows there is a server at all.
 *
 * Never throws; empty means "nothing to wait for".
 */
import http from "node:http";
import type { DetectedProject } from "../detect/index.js";
import { belongsTo, candidatePorts, type FindResult } from "./find.js";
import { platformOwnerLookup, type OwnerLookup } from "./owner.js";

/** A usual port of the project where no address answered, and that is not known to be another app's. */
export interface SilentListener {
  port: number;
  /** The process that listens there and runs in the project; null when the platform cannot tell who listens, or nobody does. */
  pid: number | null;
  /** The addresses that were tried there and did not answer, in the order they were tried. */
  urls: string[];
}

/**
 * The usual ports to wait on after the search `found` came from. Costs no process lookup when every
 * usual port answered or was not looked at.
 */
export async function findSilentListeners(
  project: DetectedProject,
  found: Pick<FindResult, "checked">,
  opts: { platform?: NodeJS.Platform; owners?: OwnerLookup | null } = {},
): Promise<SilentListener[]> {
  try {
    const quiet = candidatePorts(project).filter((port) => {
      const checks = found.checked.filter((c) => c.port === port);
      return checks.length > 0 && checks.every((c) => c.verdict === "no-answer");
    });
    if (!quiet.length) return [];
    const owners = opts.owners !== undefined ? opts.owners : platformOwnerLookup(opts.platform ?? process.platform);
    const pidsOn = new Map<number, number[]>(quiet.map((port) => [port, []]));
    if (owners) {
      try {
        const add = (port: number, pid: number) => {
          const pids = pidsOn.get(port);
          if (pids && pid !== process.pid && !pids.includes(pid)) pids.push(pid);
        };
        if (owners.allListeners) for (const l of await owners.allListeners()) add(l.port, l.pid);
        else for (const port of quiet) for (const l of await owners.listeners(port)) add(port, l.pid);
      } catch {
        for (const pids of pidsOn.values()) pids.length = 0;
      }
    }
    const out: SilentListener[] = [];
    for (const port of quiet) {
      const pids = pidsOn.get(port) ?? [];
      let ours: number | null = null;
      let outside = 0;
      for (const pid of pids) {
        const cwd = await owners!.cwdOf(pid).catch(() => null);
        if (!cwd) continue;
        if (belongsTo(cwd, project.dir)) {
          ours = pid;
          break;
        }
        outside++;
      }
      // Every listener there is known to run somewhere else: another app's server, not waited for.
      if (ours === null && pids.length > 0 && outside === pids.length) continue;
      out.push({ port, pid: ours, urls: found.checked.filter((c) => c.port === port).map((c) => c.url) });
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * How a wait for a first answer ended: a server sent a response (any status); every address refused
 * or broke the connection; or the time ran out with a request still held.
 */
export type AnswerOutcome = "answered" | "closed" | "timeout";

/** One GET that is held open: true when response headers arrive, false when the connection fails. Dropped on `signal`. */
export type HeldRequest = (url: string, signal: AbortSignal) => Promise<boolean>;

export const httpHeldRequest: HeldRequest = (url, signal) =>
  new Promise((resolve) => {
    let req: http.ClientRequest | null = null;
    let settled = false;
    const done = (answered: boolean) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      resolve(answered);
      req?.destroy();
    };
    const onAbort = () => done(false);
    try {
      req = http.get(url, { agent: false, headers: { accept: "text/html,*/*;q=0.8", "accept-encoding": "identity" } }, (res) => {
        res.resume();
        done(true);
      });
      req.on("error", () => done(false));
    } catch {
      done(false);
      return;
    }
    if (signal.aborted) done(false);
    else signal.addEventListener("abort", onAbort, { once: true });
  });

export interface HeldRequests {
  /** Settles once: the first answer, every request failed, or the time ran out. Every request still open is dropped then. */
  outcome: Promise<AnswerOutcome>;
  /** The addresses whose request is still held open right now. */
  pending(): string[];
}

/** Hold one request open at each of `urls` for up to `timeoutMs`. Never throws or rejects. */
export function holdRequests(urls: readonly string[], timeoutMs: number, request: HeldRequest = httpHeldRequest): HeldRequests {
  const open = new Set(urls);
  const stop = new AbortController();
  const outcome = new Promise<AnswerOutcome>((resolve) => {
    if (!open.size) return resolve("closed");
    const timer = setTimeout(() => resolve("timeout"), timeoutMs);
    const settle = (how: AnswerOutcome) => {
      clearTimeout(timer);
      resolve(how);
    };
    for (const url of open) {
      let held: Promise<boolean>;
      try {
        held = request(url, stop.signal);
      } catch {
        held = Promise.resolve(false);
      }
      held
        .catch(() => false)
        .then((answered) => {
          if (stop.signal.aborted) return;
          open.delete(url);
          if (answered) settle("answered");
          else if (!open.size) settle("closed");
        });
    }
  }).finally(() => stop.abort());
  return { outcome, pending: () => [...open] };
}
