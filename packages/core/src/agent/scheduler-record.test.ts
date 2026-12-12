// The scheduler's run records are `@inspa/protocol`'s `RunRecordSchema` (#1287, master doc › AG-Runtime › "The run
// record"; ARCH-Today rule 3): the type is the schema's, and every record the scheduler makes parses with it, with no
// field the schema does not know. A field the scheduler adds without adding it to the schema fails here.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunState as AgentsRunState } from "@inspa/agents";
import { RunAuthorSchema, RunRecordSchema, RunStateSchema } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, expectTypeOf, it } from "vitest";
import type { z } from "zod";
import { checkpoint, createSession, type Session } from "../session/session.js";
import { RunScheduler, type RunAuthor, type RunRecord, type RunState, type RunWork } from "./scheduler.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const component = (name: string) => `export function ${name}() {\n  return (\n    <div className="${name.toLowerCase()}">${name}</div>\n  );\n}\n`;

/** The record as the protocol has it, and nothing more: an unknown key is drift. */
const Strict = RunRecordSchema.strict();

let top: string;
let root: string;
let session: Session;
const schedulers: RunScheduler[] = [];

beforeEach(async () => {
  top = mkdtempSync(join(tmpdir(), "inspa-run-record-"));
  root = join(top, "app");
  mkdirSync(join(root, "src"), { recursive: true });
  for (const n of ["A", "B"]) writeFileSync(join(root, "src", `${n}.tsx`), component(n));
  git(top, "init", "-q", "-b", "main");
  git(top, "add", "-A");
  git(top, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init");
  session = await createSession(root, { name: "Runs" });
});
afterEach(() => {
  for (const s of schedulers.splice(0)) s.close();
  rmSync(top, { recursive: true, force: true });
});

function scheduler(): RunScheduler {
  const s = new RunScheduler({ root, session: () => session });
  schedulers.push(s);
  return s;
}

function gate(): { promise: Promise<void>; open: () => void } {
  let open!: () => void;
  const promise = new Promise<void>((r) => (open = r));
  return { promise, open };
}

async function until(cond: () => boolean, what: string, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const ask = (name: string, work: RunWork) => ({
  author: { person: "Sam", agent: "fake", model: "fake-1" },
  prompt: `make ${name} pop`,
  targets: [`src/${name}.tsx:3`],
  marks: [{ n: 1, kind: "box" as const, src: `src/${name}.tsx:3:5` }],
  scope: { files: [`src/${name}.tsx`] },
  reads: [name === "A" ? "src/B.tsx" : "src/A.tsx"],
  budget: { tokens: 10_000, usd: 1 },
  work,
});

/** Writes `text` into the run's copy of `src/<name>.tsx` and records it as a step. */
const write =
  (name: string, text: string): RunWork =>
  async (ctx) => {
    writeFileSync(join(ctx.root, `src/${name}.tsx`), component(name).replace(`>${name}<`, `>${text}<`));
    await ctx.commit(text, { provider: "fake", inputTokens: 10, outputTokens: 2 });
    return { summary: text };
  };

describe("the run record is the protocol's (#1287)", () => {
  it("types the scheduler's record, author and state from the protocol's schemas", () => {
    expectTypeOf<RunRecord>().toEqualTypeOf<z.infer<typeof RunRecordSchema>>();
    expectTypeOf<RunAuthor>().toEqualTypeOf<z.infer<typeof RunAuthorSchema>>();
    expectTypeOf<RunState>().toEqualTypeOf<z.infer<typeof RunStateSchema>>();
    expectTypeOf<AgentsRunState>().toEqualTypeOf<z.infer<typeof RunStateSchema>>();
  });

  it("parses a queued run, waiting on the run that holds its file", async () => {
    const s = scheduler();
    const hold = gate();
    const first = s.submit({ ...ask("A", async (ctx) => (await hold.promise, write("A", "first")(ctx))), author: { person: "Maya", agent: "fake" } });
    await until(() => first.record().state === "running", "the first run to start");
    const second = s.submit(ask("A", write("A", "second")));
    const queued = second.record();
    expect(queued.state).toBe("queued");
    expect(queued.waitingOn).toEqual({ runId: first.id, holder: "Maya", scope: "A.tsx" });
    expect(Strict.parse(queued)).toEqual(queued);
    expect(RunRecordSchema.parse(first.record())).toEqual(first.record());
    hold.open();
    await Promise.all([first.done, second.done]);
  });

  it("parses a landed run: its landing, usage, budget, marks, reads and times", async () => {
    const r = await scheduler().submit(ask("A", write("A", "landed"))).done;
    expect(r.state).toBe("landed");
    expect(r.landed).toMatchObject({ how: "fast-forward" });
    expect(r.usage).toMatchObject({ provider: "fake" });
    expect(r.startedAt && r.endedAt).toBeTruthy();
    expect(Strict.parse(r)).toEqual(r);
  });

  it("parses a run in conflict, with its files and both versions on its merge card", async () => {
    const wrote = gate();
    const go = gate();
    const h = scheduler().submit(
      ask("A", async (ctx) => {
        await write("A", "by the run")(ctx);
        wrote.open();
        await go.promise;
        // The run writes its version again over the hand edit (it writes in place), so its last step clashes.
        writeFileSync(join(ctx.root, "src/A.tsx"), component("A").replace(">A<", ">by the run<"));
        return { summary: "run" };
      }),
    );
    await wrote.promise;
    writeFileSync(join(root, "src/A.tsx"), component("A").replace(">A<", ">by hand<"));
    await checkpoint(session, { kind: "manual", summary: "hand", author: { person: "Maya" } });
    go.open();
    const r = await h.done;
    expect(r.state).toBe("conflict");
    expect(r.conflict).toEqual({ files: ["src/A.tsx"] });
    expect(r.merge?.element).toBe("A");
    expect(Strict.parse(r)).toEqual(r);
  });

  it("parses a run waiting on its question, and the run once answered", async () => {
    const s = scheduler();
    const h = s.submit(
      ask("A", async (ctx) => {
        await ctx.ask({ questionId: "q1", text: "Every tab, or only All?", quickAnswers: ["Every tab", "Only All"], target: "src/A.tsx:3" });
        return write("A", "answered")(ctx);
      }),
    );
    await until(() => h.record().state === "waiting", "the run to ask");
    const waiting = h.record();
    expect(waiting.question).toMatchObject({ questionId: "q1", text: "Every tab, or only All?" });
    expect(Strict.parse(waiting)).toEqual(waiting);
    expect(s.answer(h.id, "q1", "Every tab")).toBe("ok");
    const r = await h.done;
    expect(r.state).toBe("landed");
    expect(Strict.parse(r)).toEqual(r);
  });

  it("parses a failed run, with the step it held back, and a stopped one", async () => {
    const s = scheduler();
    const failed = await s.submit(
      ask("A", async (ctx) => {
        writeFileSync(join(ctx.root, "src/A.tsx"), "broken(");
        throw new Error("The agent's step failed.");
      }),
    ).done;
    expect(failed.state).toBe("failed");
    expect(failed.failure).toMatchObject({ step: 1, triedFix: false });
    expect(failed.heldStep).toBeTruthy();
    expect(Strict.parse(failed)).toEqual(failed);

    const hold = gate();
    const h = s.submit(ask("B", async (ctx) => (await hold.promise, write("B", "late")(ctx))));
    await until(() => h.record().state === "running", "the run to start");
    h.stop("enough");
    hold.open();
    const stopped = await h.done;
    expect(stopped.state).toBe("stopped");
    expect(Strict.parse(stopped)).toEqual(stopped);
  });
});
