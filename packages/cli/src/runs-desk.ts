/**
 * The runs desk (#443, master doc › E11 Runs › RN-6, RN-7): what a run needs the designer for, while it runs.
 *
 * - RN-6 Question: the agent's `ask_designer` ({@link RunDesk.ask}) parks the run until `POST /api/runs/answer`.
 *   The question goes out as `run.question` on the event socket and as a `question` item on the run's NDJSON stream
 *   (what the editor host reads); `GET /api/runs/questions` lists the open ones for a tab that opened later.
 * - RN-7 Merge: a run holds the element it was asked about from its start (its lease). When it comes back from a
 *   question and the element is not as it was (another run landed on it meanwhile, or someone saved), it does not go on
 *   over it: `run.state conflict` with both versions (a `merge` item on the stream), and `POST /api/runs/resolve`
 *   `{ kind: "merge", runId, choice }`. every choice stops the run (the landing check
 *   would refuse to write over the clash); the editor starts it again for all but `keep-theirs`, from the element as it is now.
 *
 * - RN-10 Failure: a run whose step the edit runner held back (core `runEdit`'s `error.failure`) keeps its card here
 *   until the designer picks once (`POST /api/runs/resolve { kind: "failure", runId, choice }`). A card pushed out by
 *   newer ones, or left by an earlier daemon, can't be picked on: the edit API drops its held step (#443 cleanup).
 *   A `fix` pick is remembered ({@link RunDesk.takeFix}) until one `POST /api/edit { fromHeldStep: runId }` starts
 *   from the held step (core `RunEditOptions.fromHeldStep`); without the pick that edit is refused 409 `not-fixed`.
 *   If that edit stops with nothing held (refused because a file changed or the element moved, or cancelled), the card
 *   comes back ({@link RunDesk.keepFix}: `run.state failed` with its detail again), so undo-step or retry can still be
 *   picked; the fix pick stands too, until another pick on the card ends it.
 *
 * The edit runner lets go of the project while a run waits (core `RunEditOptions.ask`), so a second run on the same
 * element can start and land during the wait: that is what makes the clash.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type EditEvent, elementSnippet } from "@inspa/core";
import type { RunEvent, RunFailureChoiceSchema, RunMergeChoiceSchema } from "@inspa/protocol";
import type { EventBus } from "./event-bus.js";
import type { Thread } from "./thread.js";

type MergeChoice = (typeof RunMergeChoiceSchema)["options"][number];
type FailureChoice = (typeof RunFailureChoiceSchema)["options"][number];
/** The failure card's detail as the edit stream's `error` carries it (RN-10, `RunFailure` in `@inspa/protocol`). */
type RunFailure = NonNullable<Extract<EditEvent, { type: "error" }>["failure"]>;
/** One failure card: what it offers, what broke, and the whole detail (to show it again after a refused fix). */
interface FailureCard {
  choices: readonly FailureChoice[];
  error?: string;
  failure?: RunFailure;
}
export interface DeskQuestion {
  questionId: string;
  text: string;
  quickAnswers?: string[];
  target?: string;
}
export interface DeskMerge {
  element: string;
  ours: { who: string; runId?: string; source: string; location: string };
  theirs: { who: string; runId?: string; source: string; location: string };
}
/** What goes down a run's NDJSON stream besides the edit's own events. */
export type DeskItem = ({ type: "question"; runId: string } & DeskQuestion) | { type: "merge"; runId: string; merge: DeskMerge };

interface Held {
  src: string;
  /** The element's file as it was when the run started. */
  text: string | undefined;
  stop: (reason: string) => void;
  send: Set<(item: DeskItem) => void>;
  question?: DeskQuestion & { answer: (a: string) => void };
  merge?: { choose: (c: MergeChoice) => void; choices: MergeChoice[] };
}

export type DeskResult = "ok" | "not-found" | "not-asked";

/** The most failure cards kept for a pick; the oldest goes first. */
const MAX_FAILED = 50;

export class RunDesk {
  private readonly runs = new Map<string, Held>();
  /** RN-10: runs whose step was held back, what their failure card offers, and what broke. */
  private readonly failures = new Map<string, FailureCard>();
  /** RN-10 `fix`: runs the designer picked fix on, waiting for the edit that starts from their held step (and their card). */
  private readonly fixes = new Map<string, FailureCard>();
  /** RN-10 `fix`: the edit from the held step is going; its card comes back if that edit stops with nothing held. */
  private readonly fixing = new Map<string, FailureCard>();
  private n = 0;
  constructor(
    private readonly root: string,
    private readonly events?: EventBus,
    /** The chats: each question and its answer is kept with its message, and every event names its chat. */
    private readonly thread?: Thread,
  ) {}

  private read(src: string): string | undefined {
    try {
      return readFileSync(resolve(this.root, src.replace(/:\d+(:\d+)?$/, "")), "utf8");
    } catch {
      return undefined;
    }
  }

  private publish(e: RunEvent) {
    const chatId = this.thread?.chatOf(e.runId);
    try {
      this.events?.publish(chatId ? { ...e, chatId } : e);
    } catch (err) {
      console.error("inspa: a run event was not sent:", err instanceof Error ? err.message : err);
    }
  }

  /** A run starts: it holds its element until it ends. Returns the way to hear its items, and to end it.
   * One in its own copy of the app can't clash here: its change is held to the files when it lands. */
  begin(runId: string, src: string, stop: (reason: string) => void, inCopy = false) {
    this.runs.set(runId, { src, text: inCopy ? undefined : this.read(src), stop, send: new Set() });
    return {
      listen: (fn: (item: DeskItem) => void) => {
        this.runs.get(runId)?.send.add(fn);
        return () => this.runs.get(runId)?.send.delete(fn);
      },
      end: () => void this.runs.delete(runId),
    };
  }

  /** A run waiting on a question (or a merge) hears nothing else: it ends with the run. */
  private emit(runId: string, item: DeskItem) {
    for (const f of this.runs.get(runId)?.send ?? []) f(item);
  }

  /** `ask_designer`: resolves with the designer's answer; throws when the run was stopped for a clash. */
  async ask(runId: string, q: Omit<DeskQuestion, "questionId"> & { questionId?: string }): Promise<string> {
    const run = this.runs.get(runId);
    if (!run) throw new Error("This run is not going.");
    const at = new Date().toISOString();
    const question: DeskQuestion = {
      questionId: q.questionId ?? `q${++this.n}`,
      text: q.text,
      ...(q.quickAnswers?.length ? { quickAnswers: q.quickAnswers } : {}),
      ...(q.target ? { target: q.target } : {}),
    };
    const answer = await new Promise<string>((ok) => {
      run.question = { ...question, answer: ok };
      this.thread?.asked(runId, question);
      this.publish({ type: "run.question", runId, at, ...question });
      this.emit(runId, { type: "question", runId, ...question });
    });
    run.question = undefined;
    // RN-7: it is back; the element is as it was, or it is a clash.
    const now = this.read(run.src);
    if (run.text === undefined || now === undefined || now === run.text) return answer;
    const file = run.src.replace(/:\d+(:\d+)?$/, "");
    const ours = elementSnippet(file, run.text, run.src);
    const theirs = elementSnippet(file, now, run.src);
    const merge: DeskMerge = {
      element: theirs.element,
      ours: { who: "your run", runId, source: ours.source, location: ours.location },
      theirs: { who: "the change on the page", source: theirs.source, location: theirs.location },
    };
    this.publish({ type: "run.state", runId, at: new Date().toISOString(), state: "conflict", merge });
    this.emit(runId, { type: "merge", runId, merge });
    const choice = await new Promise<MergeChoice>((ok) => {
      run.merge = { choose: ok, choices: ["keep-ours", "keep-theirs", "combine", "send-back"] };
    });
    run.merge = undefined;
    // The edit runner's landing check refuses a run that wrote over an element changed under it, so a run never goes on
    // over a clash: it stops, and for every choice but keep-theirs the editor starts it again from the element as it is.
    run.stop(choice === "keep-theirs" ? "Kept the other change: nothing of this run landed." : "Stopped: this run starts again from the element as it is now.");
    throw new Error("The run was stopped at a clash.");
  }

  answer(runId: string, questionId: string, answer: string): DeskResult {
    const run = this.runs.get(runId);
    if (!run) return "not-found";
    if (run.question?.questionId !== questionId) return "not-asked";
    run.question.answer(answer);
    this.thread?.answered(runId, questionId, answer);
    this.publish({ type: "run.state", runId, at: new Date().toISOString(), state: "running" });
    return "ok";
  }

  resolve(runId: string, choice: MergeChoice): DeskResult {
    const run = this.runs.get(runId);
    if (!run) return "not-found";
    if (!run.merge) return "not-asked";
    run.merge.choose(choice);
    return "ok";
  }

  /**
   * A run ended failed with its step held back: its failure card offers `choices`. Returns the runs whose cards it
   * pushed out (more than {@link MAX_FAILED}): no one can pick on them now, so the caller drops their held steps.
   */
  failed(runId: string, choices: readonly FailureChoice[], error?: string, failure?: RunFailure): string[] {
    this.failures.delete(runId);
    this.failures.set(runId, { choices, ...(error ? { error } : {}), ...(failure ? { failure } : {}) });
    const gone: string[] = [];
    while (this.failures.size > MAX_FAILED) {
      const oldest = this.failures.keys().next().value!;
      this.failures.delete(oldest);
      gone.push(oldest);
    }
    // A fix pick waits on the same held step; it is bounded the same way.
    while (this.fixes.size > MAX_FAILED) {
      const oldest = this.fixes.keys().next().value!;
      this.fixes.delete(oldest);
      gone.push(oldest);
    }
    return gone;
  }

  /** The run has a failure card still waiting for a pick, or a fix pick waiting for its edit: its held step is in use. */
  hasFailure(runId: string): boolean {
    return this.failures.has(runId) || this.fixes.has(runId) || this.fixing.has(runId);
  }

  /**
   * One pick on a failure card; the card is answered once. `fix` is remembered until the edit that starts from the
   * held step (`/api/edit { fromHeldStep }`, {@link takeFix}) comes.
   */
  pickOnFailure(runId: string, choice: FailureChoice): "ok" | "not-failed" | "not-offered" {
    const card = this.failures.get(runId);
    if (!card) return "not-failed";
    if (!card.choices.includes(choice)) return "not-offered";
    this.failures.delete(runId);
    // A card shown again after a refused fix still has that fix pick waiting: any other pick ends it.
    if (choice === "fix") this.fixes.set(runId, card);
    else this.fixes.delete(runId);
    return "ok";
  }

  /**
   * The edit that starts from run `runId`'s held step: undefined unless fix was picked on its card. Taken once; the
   * card is kept until that edit ends ({@link fixDone} or {@link keepFix}).
   */
  takeFix(runId: string): { error?: string } | undefined {
    const fix = this.fixes.get(runId);
    if (!fix) return undefined;
    this.fixes.delete(runId);
    this.fixing.set(runId, fix);
    return fix.error ? { error: fix.error } : {};
  }

  /** That edit landed, or was held for approval or held back as its own step: it took the held step's place. */
  fixDone(runId: string): void {
    this.fixing.delete(runId);
  }

  /**
   * That edit stopped with nothing held (refused: a file changed or the element moved; or cancelled): the fix pick
   * stands for another try, and the failure card comes back (`run.state failed` with its detail again), so the
   * designer can still undo the step or retry from the last good one (RN-10).
   */
  keepFix(runId: string, error?: string): void {
    const card = this.fixing.get(runId) ?? {};
    const back: FailureCard = { choices: [], ...card };
    this.fixing.delete(runId);
    this.fixes.set(runId, back);
    if (!back.choices.length) return;
    this.failures.delete(runId);
    this.failures.set(runId, back);
    const message = error ?? back.error;
    this.publish({
      type: "run.state",
      runId,
      at: new Date().toISOString(),
      state: "failed",
      ...(message ? { message } : {}),
      ...(back.failure ? { failure: back.failure } : {}),
    });
  }

  /**
   * The edit from the held step is over, whatever happened to it. If nothing ended its fix ({@link fixDone} or
   * {@link keepFix}: its setup threw before the job's stream ran, or the stream stopped with no last event), that is
   * {@link keepFix} with what stopped it, so the card does not stay parked; otherwise nothing.
   */
  fixStopped(runId: string, error?: string): void {
    if (this.fixing.has(runId)) this.keepFix(runId, error);
  }

  /** The run that holds `src` (same file and line) and is going, not waiting on the designer: a second run on it would clash. */
  holder(src: string): string | undefined {
    const at = (s: string) => s.replace(/:\d+$/, "");
    return [...this.runs].find(([, r]) => !r.question && !r.merge && at(r.src) === at(src))?.[0];
  }

  /** The open questions, for a tab that opened after they were asked. */
  open(): Array<{ runId: string } & DeskQuestion> {
    return [...this.runs].flatMap(([runId, r]) =>
      r.question
        ? [
            {
              runId,
              questionId: r.question.questionId,
              text: r.question.text,
              ...(r.question.quickAnswers ? { quickAnswers: r.question.quickAnswers } : {}),
              ...(r.question.target ? { target: r.question.target } : {}),
            },
          ]
        : [],
    );
  }

  /** The run `ask_designer` speaks for when the agent doesn't say which: the one on `target`'s file, else the only one. */
  find(target?: string): string | undefined {
    const ids = [...this.runs].filter(([, r]) => !target || r.src.replace(/:\d+(:\d+)?$/, "") === target.replace(/:\d+(:\d+)?$/, "")).map(([id]) => id);
    return ids.length === 1 ? ids[0] : this.runs.size === 1 ? [...this.runs.keys()][0] : ids.at(-1);
  }
}
