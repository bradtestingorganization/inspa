/**
 * One Undo for everything: the last thing you did, whether it is a step in the code (a hand edit, a chat's change) or a
 * change of the canvas (a page moved, a drawing). Each canvas change is added here with how to take it back; the steps are
 * read from the session as they land, and the daemon takes those back. The order is the order things were done in.
 */
import { stepsTaken } from "@inspa/protocol";
import type { SessionReader, Step } from "../session.js";

export interface Undoable {
  undo: () => unknown;
  /** Without it, Redo does not bring this one back. */
  redo?: () => unknown;
  /** Whether it can still be taken back (its page is still there). */
  can?: () => boolean;
}

/** The daemon's Undo and Redo of the session's steps. A promise settles once the session store says what came of it. */
export interface StepUndo {
  undo?: (() => unknown) | undefined;
  redo?: (() => unknown) | undefined;
}

export interface UndoRouter {
  /** A change of the canvas was made. Returns its own Undo, for a toast. */
  add: (change: Undoable) => () => void;
  /** Everything `change` adds is one change. Returns its Undo. */
  asOne: (change: () => void) => () => void;
  /** Calls `then` when the change whose Undo this is was taken back. False when `undo` is none of this router's. */
  whenUndone: (undo: () => void, then: () => void) => boolean;
  /** A hand edit that is on its way to the code: it was done now, not when it lands. */
  saving: (edit: Promise<unknown>) => void;
  undo: () => void;
  redo: () => void;
  /** Step `n`'s own Undo, for a toast: plain Undo while it is the newest one in the files, else `or`. */
  ofStep: (n: number, or: () => void) => () => void;
  /** Reads the steps of `session`; returns the release, which forgets everything. */
  attach: (session: SessionReader, steps: () => StepUndo) => () => void;
}

/** Older changes than these are forgotten. */
export const MAX_CHANGES = 50;
/** How long a saved hand edit waits for its step. Some make none (the code said so already). */
const LANDS_WITHIN_MS = 3000;

interface StepEntry {
  kind: "step";
  seq: number;
  step: number;
  /** Undo or Redo was asked for and the daemon has not answered yet. */
  moving?: boolean;
}
type Entry =
  | { kind: "canvas"; seq: number; change: Undoable; undone?: () => void }
  | StepEntry
  /** `taken`: Undo was pressed before its step was there; `step`: what it became since. */
  | { kind: "saving"; seq: number; taken?: boolean; step?: StepEntry };
/** A step keeps its time wherever it goes; its number is only for a store that has no times. */
const idOf = (s: Step): number => s.at ?? -s.n;
/** What changed outside Inspa, and what Inspa keeps for itself: not something you did here. */
const isOutside = (s: Step) => s.kind === "manual" && (s.summary === "Edits made outside Inspa" || s.summary === "Kept the prototype's picture");
const byAgent = (s: Step) => !s.direct && ["prompt", "variant", "follow-up", "fix"].includes(s.kind ?? "");

export function createUndoRouter(now: () => number = () => Date.now()): UndoRouter {
  let seq = 0;
  /** Oldest first. */
  let done: Entry[] = [];
  let undone: Entry[] = [];
  let saving: Array<Extract<Entry, { kind: "saving" }>> = [];
  let group: Undoable[] | null = null;
  /** An undo or redo is running: what it changes is not a new change. */
  let running = false;
  let session: SessionReader | null = null;
  let steps: () => StepUndo = () => ({});
  let since = 0;
  const known = new Set<number>();
  const undos = new WeakMap<() => void, Entry>();

  const inFiles = (): Step[] => {
    if (!session) return [];
    const { steps: all, cur } = session.getState();
    const live = new Set(stepsTaken(all, cur));
    return all.filter((s) => live.has(s.n));
  };
  const isIn = (e: StepEntry) => inFiles().some((s) => idOf(s) === e.step);
  const push = (e: Entry) => {
    done = [...done, e].sort((a, b) => a.seq - b.seq).slice(-MAX_CHANGES);
  };
  const run = (fn: () => unknown) => {
    running = true;
    try {
      fn();
    } finally {
      running = false;
    }
  };

  function read(): void {
    const live = inFiles();
    // Brought back some other way (a toast's Redo, History): it is something done again.
    for (const e of undone.filter((x): x is StepEntry => x.kind === "step" && !x.moving && live.some((s) => idOf(s) === x.step))) {
      undone = undone.filter((x) => x !== e);
      push({ ...e, seq: ++seq });
    }
    for (const s of live) {
      const id = idOf(s);
      if (known.has(id)) continue;
      known.add(id);
      if (isOutside(s) || (s.at !== undefined && s.at < since)) continue;
      const edit = byAgent(s) ? undefined : saving.shift();
      if (edit) done = done.filter((e) => e !== edit);
      const entry: StepEntry = { kind: "step", step: id, seq: edit?.seq ?? ++seq };
      if (edit?.taken) {
        edit.step = { ...entry, moving: true };
        undone.push(edit.step);
      } else {
        push(entry);
        undone = [];
      }
    }
  }

  /** Asks the daemon to move `e`, then puts it back where it was if it did not. */
  function move(of: Exclude<Entry, { kind: "canvas" }> | null, ask: (() => unknown) | undefined, want: boolean): void {
    if (of?.kind === "step") of.moving = true;
    const settled = () => {
      if (of?.kind === "saving") of.taken = false;
      const e = of?.kind === "saving" ? of.step : of;
      if (!e) return;
      delete e.moving;
      if (isIn(e) === want) return;
      done = done.filter((x) => x !== e);
      undone = undone.filter((x) => x !== e);
      if (want) undone.push(e);
      else push(e);
    };
    Promise.resolve(ask?.()).then(settled, settled);
  }

  function takeBack(e: Entry): void {
    done = done.filter((x) => x !== e);
    if (e.kind === "canvas") {
      run(e.change.undo);
      if (e.change.redo) undone.push(e);
      e.undone?.();
    } else if (e.kind === "step") {
      undone.push(e);
      move(e, steps().undo, false);
    } else {
      e.taken = true;
      move(e, steps().undo, false);
    }
  }

  const add = (change: Undoable): (() => void) => {
    if (running) return () => void change.undo();
    if (group) {
      group.push(change);
      return () => void change.undo();
    }
    const e: Entry = { kind: "canvas", seq: ++seq, change };
    push(e);
    undone = [];
    return undoOf(e);
  };
  const undoOf = (e: Entry) => {
    const undo = () => {
      if (done.includes(e)) takeBack(e);
    };
    undos.set(undo, e);
    return undo;
  };

  return {
    add,
    asOne(change) {
      const parts: Undoable[] = [];
      group = parts;
      try {
        change();
      } finally {
        group = null;
      }
      if (!parts.length) return () => undefined;
      return add({
        undo: () => [...parts].reverse().forEach((p) => p.undo()),
        ...(parts.every((p) => p.redo) ? { redo: () => parts.forEach((p) => p.redo!()) } : {}),
      });
    },
    whenUndone(undo, then) {
      const e = undos.get(undo);
      if (e?.kind === "canvas") e.undone = then;
      return !!e;
    },
    saving(edit) {
      const e: Entry = { kind: "saving", seq: ++seq };
      push(e);
      saving.push(e);
      const over = () => {
        saving = saving.filter((x) => x !== e);
        done = done.filter((x) => x !== e);
      };
      edit.then(() => setTimeout(over, LANDS_WITHIN_MS), over);
    },
    undo() {
      for (const e of [...done].reverse()) {
        // A step of another design, or one taken back in History.
        if (e.kind === "step" && !isIn(e)) continue;
        if (e.kind === "canvas" && e.change.can && !e.change.can()) {
          done = done.filter((x) => x !== e);
          continue;
        }
        return takeBack(e);
      }
      // Nothing done since the page was opened: the steps from before.
      move(null, steps().undo, false);
    },
    redo() {
      for (let e = undone.pop(); e; e = undone.pop()) {
        if (e.kind === "canvas") {
          run(e.change.redo!);
          push({ ...e, seq: ++seq });
          return;
        }
        if (e.kind !== "step" || isIn(e)) continue;
        e.seq = ++seq;
        push(e);
        return move(e, steps().redo, true);
      }
      move(null, steps().redo, true);
    },
    ofStep: (n, or) => () => {
      const live = inFiles();
      const newest = live.at(-1);
      // Already undone. One this page has not read yet is there all the same.
      const gone = !live.some((s) => s.n === n) && session?.getState().steps.some((s) => s.n === n);
      if (gone) return;
      if (newest?.n !== n) return or();
      const e = done.find((x) => x.kind === "step" && x.step === idOf(newest));
      if (e) takeBack(e);
      else move(null, steps().undo, false);
    },
    attach(reader, stepUndo) {
      session = reader;
      steps = stepUndo;
      since = now();
      read();
      const off = reader.subscribe(read);
      return () => {
        off();
        if (session !== reader) return;
        session = null;
        steps = () => ({});
        done = [];
        undone = [];
        saving = [];
        known.clear();
      };
    },
  };
}

/** The window's one Undo. */
export const undoRouter = createUndoRouter();
