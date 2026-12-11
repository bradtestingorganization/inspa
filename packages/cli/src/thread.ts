/**
 * The prompt thread (#256): every prompt edit of this server run, with its streamed
 * progress and its result, so the UI's Prompt tab can show it as a conversation and
 * pick it up again after a reload.
 *
 *   GET /api/session/thread → { session: id | null, entries: ThreadEntry[] }
 *
 * Only the current design session's entries are listed (a new session starts an empty
 * thread). Each entry's `step` is resolved live against the session: steps are matched
 * by their checkpoint time, which survives drops (later steps are renumbered), so the
 * link to a step's diff keeps pointing at the right step. An entry whose step was
 * dropped has no `step`; one whose step is undone has `undone: true`.
 *
 * Kept in memory for the server run (the session's steps themselves are on disk).
 *
 * Reference images (#269): an entry's attached images are kept here too, in memory only
 * (never on disk, never in the project), so the thread can show them and Retry / Edit and
 * rerun can send them again by reference (`{ ref: "t3/0" }`). They go when the server
 * stops; past `MAX_IMAGE_STORE` bytes the oldest entries' images are dropped first.
 *
 *   GET /api/session/thread/image?entry=t3&i=0 → the image bytes
 */
import type { EditImage, Finding, Selection, Session } from "@inspa/core";

export type ThreadStatus = "running" | "done" | "error" | "stopped";

export interface ThreadEntry {
  id: string;
  /** Session the entry belongs to, if one was running. */
  session?: string;
  prompt: string;
  /** The selection the edit ran on, as the edit API received it (so Retry reruns it exactly). */
  selection: Selection;
  status: ThreadStatus;
  /** Progress lines, oldest first (capped). */
  progress: string[];
  summary?: string;
  /** One plain-language line (#334), shown before the summary. */
  headline?: string;
  error?: string;
  reason?: string;
  files: string[];
  findings?: Finding[];
  durationMs?: number;
  /** Checkpoint time of the step this edit made, used to find it again after drops. */
  stepAt?: string;
  /** The entry this one reran ("Edit and rerun"); that one is then `replacedBy` this. */
  replaces?: string;
  replacedBy?: string;
  startedAt: string;
  /** Reference images (#269): what was attached, without the bytes (see `Thread.image`). */
  images?: ThreadImageInfo[];
}

export interface ThreadImageInfo {
  mediaType: EditImage["mediaType"];
  name?: string;
  /** `entry/index`, to send the image again (`{ ref }`) or fetch it. */
  ref: string;
  /** Where the UI loads the thumbnail from; absent once the bytes were dropped. */
  url?: string;
}

export interface PublicThreadEntry extends Omit<ThreadEntry, "stepAt"> {
  /** The session step this edit made, if it still exists. */
  step?: number;
  /** True when that step is undone (after the current step). */
  undone?: boolean;
}

/** Max progress lines kept per entry, and entries kept per server run. */
export const MAX_PROGRESS = 50;
export const MAX_ENTRIES = 200;
/** Max bytes of reference images (base64) kept in memory per server run (#269). */
export const MAX_IMAGE_STORE = 64 * 1024 * 1024;

export function imageUrl(ref: string): string {
  const [entry, i] = ref.split("/");
  return `/api/session/thread/image?entry=${encodeURIComponent(entry ?? "")}&i=${encodeURIComponent(i ?? "")}`;
}

/**
 * One progress line for a core `EditEvent`, mirroring the UI's `describeEvent`. A parallel
 * multi-select (#1367) runs one agent call per file: each line then starts with its file's name.
 */
export function progressLine(e: {
  type: string;
  summary?: string;
  files?: string[];
  event?: { message?: string };
  group?: { file?: string };
  file?: string;
  state?: string;
  message?: string;
  items?: Array<{ file: string; screen?: string }>;
}): string | null {
  const name = (file: string | undefined) => (file ? file.split("/").pop()! : "");
  switch (e.type) {
    case "started":
      return "Starting your agent…";
    case "plan":
      // An open run's plan (#1133): one line, each file with its screen.
      return e.items?.length
        ? `Plan: ${e.items.map((i) => `${name(i.file)}${i.screen ? ` (${i.screen === "*" ? "every screen" : i.screen})` : ""}`).join(", ")}`
        : null;
    case "context":
      return e.summary ? `Context: ${e.summary}` : "Built the context";
    case "agent-output":
      return e.event?.message ? (e.group?.file ? `${name(e.group.file)}: ${e.event.message}` : e.event.message) : null;
    case "group":
      if (e.state === "running") return `${name(e.file)}: started`;
      if (e.state === "failed") return `${name(e.file)}: failed. ${e.message ?? ""}`.trim();
      return e.state === "done" ? `${name(e.file)}: done` : null;
    case "files-changed":
      return e.files?.length ? `Changed ${e.files.join(", ")}` : null;
    default:
      return null;
  }
}

export class Thread {
  private entries: ThreadEntry[] = [];
  private next = 1;
  /** Reference image bytes by entry id, oldest first (Map keeps insertion order). */
  private images = new Map<string, EditImage[]>();

  constructor(private readonly maxImageBytes = MAX_IMAGE_STORE) {}

  start(input: { prompt: string; selection: Selection; session?: string; replaces?: string; images?: EditImage[] }): ThreadEntry {
    const entry: ThreadEntry = {
      id: `t${this.next++}`,
      prompt: input.prompt,
      selection: input.selection,
      status: "running",
      progress: [],
      files: [],
      startedAt: new Date().toISOString(),
      ...(input.session ? { session: input.session } : {}),
    };
    if (input.images?.length) {
      entry.images = input.images.map((img, i) => ({
        mediaType: img.mediaType,
        ...(img.name ? { name: img.name } : {}),
        ref: `${entry.id}/${i}`,
      }));
      this.images.set(entry.id, input.images);
      this.trimImages();
    }
    const old = input.replaces ? this.get(input.replaces) : undefined;
    if (old) {
      entry.replaces = old.id;
      old.replacedBy = entry.id;
    }
    this.entries.push(entry);
    if (this.entries.length > MAX_ENTRIES) {
      for (const gone of this.entries.splice(0, this.entries.length - MAX_ENTRIES)) this.images.delete(gone.id);
    }
    return entry;
  }

  /** Drop the oldest entries' image bytes until the store fits (the newest entry's are always kept). */
  private trimImages(): void {
    const size = () => [...this.images.values()].flat().reduce((n, img) => n + img.data.length, 0);
    while (this.images.size > 1 && size() > this.maxImageBytes) {
      const oldest = this.images.keys().next().value as string;
      this.images.delete(oldest);
    }
  }

  /** A reference image by its `ref` (`entry/index`), while its bytes are kept. */
  image(ref: string): EditImage | undefined {
    const m = /^(t\d+)\/(\d+)$/.exec(ref);
    if (!m) return undefined;
    return this.images.get(m[1]!)?.[Number(m[2])];
  }

  get(id: string): ThreadEntry | undefined {
    return this.entries.find((e) => e.id === id);
  }

  progress(id: string, line: string): void {
    const e = this.get(id);
    if (!e) return;
    e.progress.push(line);
    if (e.progress.length > MAX_PROGRESS) e.progress.splice(0, e.progress.length - MAX_PROGRESS);
  }

  /** The edit finished: `done` / `error` with core's event fields. */
  finish(
    id: string,
    end:
      | { type: "done"; summary?: string; headline?: string; files: string[]; findings?: Finding[]; durationMs?: number }
      | { type: "error"; message: string; reason: string; files?: string[] },
  ): void {
    const e = this.get(id);
    if (!e) return;
    if (end.type === "done") {
      e.status = "done";
      if (end.summary) e.summary = end.summary;
      if (end.headline) e.headline = end.headline;
      e.files = end.files;
      if (end.findings) e.findings = end.findings;
      if (end.durationMs !== undefined) e.durationMs = end.durationMs;
    } else {
      e.status = end.reason === "cancelled" ? "stopped" : "error";
      e.error = end.message;
      e.reason = end.reason;
      e.files = end.files ?? [];
    }
  }

  setStep(id: string, at: string): void {
    const e = this.get(id);
    if (e) e.stepAt = at;
  }

  /** The current session's entries, with steps resolved against it. */
  list(s: Session | undefined): PublicThreadEntry[] {
    const sid = s?.id;
    return this.entries
      .filter((e) => e.session === sid)
      .map(({ stepAt, ...rest }) => {
        const out: PublicThreadEntry = { ...rest, progress: [...rest.progress], files: [...rest.files] };
        if (rest.images) {
          out.images = rest.images.map((img) => ({ ...img, ...(this.image(img.ref) ? { url: imageUrl(img.ref) } : {}) }));
        }
        if (stepAt && s) {
          const n = s.checkpoints.findIndex((c, i) => i > 0 && c.at === stepAt);
          if (n > 0) {
            out.step = n;
            if (n > s.cur) out.undone = true;
          }
        }
        return out;
      });
  }
}
