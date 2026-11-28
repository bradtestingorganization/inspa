/**
 * The last timed edits of a project (#1372), read from its saved design sessions
 * (`.inspa/sessions/*.json`). `inspa doctor --timings` prints them as a table.
 */
import { parseEditTiming, type TimingRow } from "../edit/timing.js";
import { listSessions } from "./session.js";

/** How many edits `inspa doctor --timings` shows. */
export const RECENT_TIMINGS = 20;

/**
 * The newest `limit` timed edits across the project's sessions, newest first: the timed steps, and
 * the edits whose agent changed no file (#1701, marked `unchanged`). A step shared by a session and
 * its forks (#493) counts once. Empty when the project has no sessions yet.
 */
export async function recentEditTimings(root: string, limit = RECENT_TIMINGS): Promise<TimingRow[]> {
  const sessions = await listSessions(root).catch(() => []);
  const seen = new Set<string>();
  const rows: TimingRow[] = [];
  for (const s of sessions) {
    for (const [n, c] of s.checkpoints.entries()) {
      if (n === 0 || seen.has(c.sha)) continue;
      const timing = parseEditTiming(c.timing);
      if (!timing) continue;
      seen.add(c.sha);
      const title = c.prompt ?? c.summary;
      rows.push({ timing, ...(title ? { title } : {}) });
    }
    // #1701: edits whose agent ran and changed no file made no step; the session noted them.
    for (const u of Array.isArray(s.unchanged) ? s.unchanged : []) {
      const timing = parseEditTiming(u?.timing);
      if (!timing || seen.has(`unchanged ${timing.queuedAt}`)) continue;
      seen.add(`unchanged ${timing.queuedAt}`);
      const title = typeof u.prompt === "string" ? u.prompt : typeof u.summary === "string" ? u.summary : undefined;
      rows.push({ timing, unchanged: true, ...(title ? { title } : {}) });
    }
  }
  rows.sort((a, b) => b.timing.queuedAt.localeCompare(a.timing.queuedAt));
  return rows.slice(0, Math.max(0, limit));
}
