/**
 * An edit whose agent works in a copy of the app (core `openAgentCopy`), so others can change the design meanwhile. To
 * the caller it is one job, as `runEdit` gives: its `done` comes once the change is in the app's own files.
 *
 * When someone changed the same lines while the agent worked, the change is made once more on the files as they are
 * now; if that clashes too, the job fails and the app is left as it was.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type AgentCopy, type EditEvent, type EditJob, movedSelection, resolveSource, type Selection, SessionConflictError } from "@inspa/core";

type Last = Extract<EditEvent, { type: "done" | "error" }>;
type Done = Extract<EditEvent, { type: "done" }>;

export interface EditInCopyOptions {
  /** The copy to work in. Holds the newest one: who made it closes it. */
  own: { copy: AgentCopy };
  selection: Selection;
  start(root: string, selection: Selection, note?: string, id?: string): EditJob;
  /** A new copy of the files as they are now. */
  again(): Promise<AgentCopy>;
  /** Someone is changing the app's files, so the change can't go in yet. */
  waits(): boolean;
  /** Puts the change in the app's files as one step. Throws {@link SessionConflictError} when it doesn't fit. */
  land(last: Done, patch: Buffer, signal: AbortSignal): Promise<void>;
}

/** What the agent is shown of its first try. */
const MAX_NOTE = 20_000;

const again = (patch: string) =>
  "This was done once already, but someone changed the same lines before it could go in. Make the same change on the files as they are now, " +
  `and keep what they changed. What was done the first time:\n\n${patch.slice(0, MAX_NOTE)}`;

export function editInCopy(opts: EditInCopyOptions): EditJob {
  const { own } = opts;
  const started = Date.now();
  const controller = new AbortController();
  let job = opts.start(own.copy.root, opts.selection);
  const { id } = job;
  let settle!: (e: Last) => void;
  const result = new Promise<Last>((r) => (settle = r));
  const failed = (reason: "agent-failed" | "cancelled", message: string): Last => ({
    type: "error",
    jobId: id,
    reason,
    message,
    files: [],
    durationMs: Date.now() - started,
  });
  const status = (message: string): EditEvent => ({ type: "agent-output", jobId: id, event: { type: "status", message } });

  const file = resolveSource(own.copy.root, opts.selection.src);
  const read = () => {
    try {
      return readFileSync(resolve(own.copy.root, file.file), "utf8");
    } catch {
      return null;
    }
  };
  const before = read();

  async function* events(): AsyncGenerator<EditEvent, Last> {
    for (let retried = false; ; retried = true) {
      let last: Last | undefined;
      for await (const e of job) {
        if (e.type === "done" || e.type === "error") last = e;
        else if (!(retried && e.type === "started")) yield e;
      }
      if (!last) return failed("agent-failed", "The agent stopped unexpectedly.");
      if (last.type === "error" || last.needsApproval || !last.files.length) return last;
      const patch = await own.copy.patch(last.files);
      if (opts.waits()) yield status("Done. Waiting for the other change to finish before adding it");
      try {
        await opts.land(last, patch, controller.signal);
        return { ...last, durationMs: Date.now() - started };
      } catch (e) {
        if (!(e instanceof SessionConflictError)) throw e;
        if (retried)
          return failed(
            "agent-failed",
            `${e.files.join(", ")} kept changing while this was being made, so it wasn't added. Your design is as you left it. Try again.`,
          );
      }
      yield status("The same part of the design changed meanwhile. Making the change again on top of it");
      await own.copy.close();
      own.copy = await opts.again();
      controller.signal.throwIfAborted();
      const { selection } = movedSelection(file, opts.selection, before, read());
      job = opts.start(own.copy.root, selection, again(patch.toString("utf8")), id);
    }
  }

  async function* run(): AsyncGenerator<EditEvent> {
    let last: Last;
    try {
      last = yield* events();
    } catch (e) {
      last = controller.signal.aborted
        ? failed("cancelled", String(controller.signal.reason))
        : failed("agent-failed", e instanceof Error ? e.message : String(e));
    }
    yield last;
    settle(last);
  }

  return {
    id,
    root: job.root,
    result,
    cancel: (reason = "Cancelled") => {
      controller.abort(reason);
      job.cancel(reason);
    },
    [Symbol.asyncIterator]: run,
  };
}
