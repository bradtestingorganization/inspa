import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, open, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { FakeAgent, runEdit, type AgentAdapter, type EditEvent, type EditSplit, type EditTask, type FakeAgentOptions, type RunOptions } from "../index.js";
import { buildEditPrompt } from "../agent/prompt.js";
import { EditGuard } from "@inspa/agents";
import { FAKE_ELSEWHERE_LINE, locateShown } from "../agent/fake.js";
import { writeFileAtomic } from "../atomic-write.js";
import {
  elementAt,
  FILE_CHANGED_AT_START_MESSAGE,
  alsoChangedNote,
  FILE_CHANGED_MESSAGE,
  importsOnlyAdded,
  LandingGuard,
  exactText,
  formatShape,
  HOOK_WINDOW_MS,
  lineHunks,
  RECOVERED_KEEP,
  refusedMessage,
  relocate,
  strayHunks,
} from "./landing.js";

const PAIR = `import React from "react";

// A pair of paragraphs.
export function Pair() {
  return (
    <section>
      <h2>Pair</h2>
      <p className="hint">plain a</p>
      <p className="lede">plain b</p>
      <p className="note">plain c</p>
      <ul>
        <li>item</li>
        <li>item</li>
      </ul>
    </section>
  );
}
`;
const OTHER = `export function Other() {
  return (
    <div>
      <span className="one">one</span>
      <span className="two">two</span>
    </div>
  );
}
`;

/** The second paragraph ("plain b") and the second of the two identical list items. */
const LEDE = { src: "src/Pair.tsx:9:7", component: "Pair" };
const SECOND_ITEM = { src: "src/Pair.tsx:13:9", component: "Pair" };
/** The list: an element of several lines with elements inside it. */
const LIST = { src: "src/Pair.tsx:11:7", component: "Pair" };

let dir: string;
const file = (rel = "src/Pair.tsx") => join(dir, rel);
const text = (rel?: string) => readFile(file(rel), "utf8");
const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString();

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "inspa-landing-"));
  await mkdir(join(dir, "src"));
  await writeFile(file(), PAIR);
  await writeFile(file("src/Other.tsx"), OTHER);
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/**
 * The guard's own reads, to wait on instead of a clock (#1738). A `LandingGuard` reads a selected
 * file some time after it changed: `SETTLE_MS` after the platform's change notification, or at its
 * next `POLL_MS` look. On a busy machine (a full unit run next to other CI jobs) that "some time"
 * has no upper bound, and a test that slept a fixed `POLL_MS * 4` before the agent wrote let the
 * agent's write reach the file before the guard had read the save: both became one text, which is
 * the documented same-instant limit, not the case the test is about. So the tests wait until the
 * guard has read the file as it is (`seen`). `look` is the one place a guard reads a file.
 */
/** `look(w, final)`: `final` false is a read after a reported change, which may wait for the file to settle (#1761). */
type Look = (this: LandingGuard, w: { rel: string; texts: Array<string | null>; settling?: ReturnType<typeof setTimeout> }, final?: boolean) => void;
const guardProto = LandingGuard.prototype as unknown as { look: Look; soon: Look };
const guardLook = guardProto.look;
/** Every read a guard made in the current test: the file (root-relative) and the text it held after it. */
let reads: Array<{ rel: string; text: string | null }> = [];
let onRead: Array<() => void> = [];
let lookSpy: MockInstance<Look> | undefined;
beforeEach(() => {
  reads = [];
  onRead = [];
  lookSpy = vi.spyOn(guardProto, "look").mockImplementation(function (this: LandingGuard, w, final) {
    guardLook.call(this, w, final);
    reads.push({ rel: w.rel, text: w.texts[w.texts.length - 1] ?? null });
    for (const wake of onRead.splice(0)) wake();
  });
});
afterEach(() => {
  lookSpy?.mockRestore();
});

/** Resolves once a guard has read `rel` again after the `since`-th read of this test (`reads.length` at some earlier moment). */
async function readAgain(since: number, rel = "src/Pair.tsx"): Promise<void> {
  while (!reads.slice(since).some((r) => r.rel === rel)) await new Promise<void>((wake) => onRead.push(wake));
}

/** Resolves once a guard has read `rel` holding what it holds now. Only for a file a guard watches (a selected element's). */
async function seen(rel = "src/Pair.tsx"): Promise<void> {
  const now = await text(rel);
  while (!reads.some((r) => r.rel === rel && r.text === now)) await new Promise<void>((wake) => onRead.push(wake));
}

/**
 * `change`, then, when it changed `src/Pair.tsx` (the selected element's file in every case that
 * saves under a run), wait until the guard has read it: what "Inspa has seen that save" means. A
 * change to a file that is no selected element's is never read by a guard, and is not waited for.
 */
async function saveSeen(change: () => Promise<void>): Promise<void> {
  const before = await text();
  await change();
  if ((await text()) !== before) await seen();
}

/**
 * `agent`, with `change` made to the project once the run has started: after Inspa built the
 * agent's context and before the agent writes anything. What an editor save, a formatter or
 * another tool does while an agent is working. The agent goes on only once Inspa has read the
 * other save, as a real one does seconds later.
 */
function during(agent: AgentAdapter, change: () => Promise<void>): AgentAdapter {
  // ONE save per edit, however many agent calls the edit makes (one per file when it runs in
  // parallel): it is made when the first call starts, and every call goes on only after it has
  // been read. Made once per call, two saves of the same file overlapped: each read the file
  // while the other was writing it, so the file ended with the line twice, or cut short.
  let saved: Promise<void> | undefined;
  return {
    name: agent.name,
    async run(task: EditTask, opts: RunOptions) {
      await (saved ??= saveSeen(change));
      return agent.run(task, opts);
    },
  };
}

let holds = 0;

/**
 * A FakeAgent with `options`, and `change` made while it runs: after it read what it will later
 * write from, and before it writes. Nothing here is left to two clocks: the agent says when it has
 * read (its "editing" status comes after that), the save is then made and awaited, the guard's
 * read of it is waited for (`seen`), and only then is the agent let go on (its hold file).
 */
function meanwhile(options: FakeAgentOptions, change: () => Promise<void>): AgentAdapter {
  const hold = join(tmpdir(), `inspa-landing-hold-${process.pid}-${++holds}`);
  const agent = new FakeAgent({ ...options, holdFile: hold });
  // One save per edit, as in `during`.
  let saved: Promise<void> | undefined;
  return {
    name: agent.name,
    async run(task: EditTask, opts: RunOptions) {
      let read!: () => void;
      const hasRead = new Promise<void>((r) => (read = r));
      const running = agent.run(task, {
        ...opts,
        onEvent: (event) => {
          if (event.type === "status" && event.message.startsWith("FakeAgent: editing")) read();
          opts.onEvent?.(event);
        },
      });
      const ended = running.then(
        () => undefined,
        () => undefined,
      );
      await Promise.race([hasRead, ended]);
      await (saved ??= saveSeen(change).then(() => writeFile(hold, "")));
      try {
        return await running;
      } finally {
        await rm(hold, { force: true });
      }
    },
  };
}

/**
 * `agent`, then `later` happens before the run ends (the agent is still writing its summary): once
 * Inspa has read the agent's write, so the two are two texts.
 */
function afterwards(agent: AgentAdapter, later: () => Promise<void>): AgentAdapter {
  return {
    name: agent.name,
    async run(task, opts) {
      const result = await agent.run(task, opts);
      await seen();
      await later();
      return result;
    },
  };
}

/**
 * Every write a case makes to a selected element's file while a guard watches it, someone else's
 * save or the agent's, is one step (a temp file, then a rename), like the FakeAgent's: the guard
 * reads the old text or the new one, never the file in between. Writes that empty the file first
 * and the guard reading them half-way (#1761) have cases of their own below ("a write read
 * half-way"); here they would only make a case about something else depend on the machine (#1760).
 */
const writeWhole = (abs: string, text: string) => writeFileAtomic(abs, text, "utf8");
const edit = async (rel: string, change: (was: string) => string) => writeWhole(file(rel), change(await text(rel)));
const SAVED = "// saved by someone else";
const lineAbove = () => edit("src/Pair.tsx", (was) => `${SAVED}\n${was}`);
const withoutComment = () => edit("src/Pair.tsx", (was) => was.replace("// A pair of paragraphs.\n", ""));
const noteAtEnd = () => edit("src/Pair.tsx", (was) => `${was}// a note at the end\n`);

/** The fake agent as each kind of adapter: one that says what it is about to write (Claude), and one that cannot (Codex, Cursor). */
const KINDS: Array<[string, Pick<FakeAgentOptions, "silent">]> = [
  ["an agent that says what it writes", {}],
  ["an agent that cannot say what it writes", { silent: true }],
];

interface Ran {
  last: Extract<EditEvent, { type: "done" | "error" }>;
  events: EditEvent[];
  split?: EditSplit;
}

async function run(
  agent: AgentAdapter,
  selection: { src: string; component?: string; also?: Array<{ src: string }> } = LEDE,
  extra: { parallel?: number } = {},
): Promise<Ran> {
  const events: EditEvent[] = [];
  let split: EditSplit | undefined;
  const job = runEdit({ root: dir, selection, prompt: "make this text red", agent, onSplit: (x) => (split = x), ...extra });
  for await (const e of job) events.push(e);
  return { last: await job.result, events, ...(split ? { split } : {}) };
}

/** The lines of `source` the FakeAgent marked. */
const marked = (source: string) => source.split("\n").filter((l) => l.includes("data-inspa-edit"));
/** Someone saved while the agent's write had the file empty (#1761): refused, and the file left as it is. */
const UNSURE = "Someone saved src/Pair.tsx while your agent was writing it, and Inspa cannot tell which text is whose, so it left src/Pair.tsx as it is now.";
/**
 * The first line of a refusal that was undone (#1787): it always names the copy of the file as it
 * was, since a save in the same instant as the agent's write cannot always be told from it.
 */
const UNDONE_FIRST =
  /^The file changed while your agent was working, so the change was undone\. Your files? as (it was|they were) (is|are) saved at \.inspa\/recovered\/.+?\. Try again\./;
const refused = { type: "error", reason: "agent-failed", message: expect.stringMatching(UNDONE_FIRST) };

/** Every file under `.inspa/recovered/<time>/` (paths relative to that folder, `saves/<n>/` kept) → its texts, oldest first. */
async function recovered(): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const base = join(dir, ".inspa", "recovered");
  const walk = async (abs: string, rel: string): Promise<void> => {
    for (const e of await readdir(abs, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(join(abs, e.name), r);
      else out.set(r, [...(out.get(r) ?? []), await readFile(join(abs, e.name), "utf8")]);
    }
  };
  for (const when of (await readdir(base).catch(() => [] as string[])).sort()) await walk(join(base, when), "");
  return out;
}
/** The copies an undo made (of what a file held before the undo, or before the agent wrote): file → texts. */
async function copies(): Promise<Map<string, string[]>> {
  return new Map([...(await recovered())].filter(([rel]) => !rel.startsWith("saves/")));
}
/** The copies of texts read during the run that were not surely the agent's: file → texts, in the order read. */
async function saved(): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const all = [...(await recovered())].filter(([rel]) => rel.startsWith("saves/")).sort(([a], [b]) => Number(a.split("/")[1]) - Number(b.split("/")[1]));
  for (const [rel, texts] of all) {
    const file = rel.split("/").slice(2).join("/");
    out.set(file, [...(out.get(file) ?? []), ...texts]);
  }
  return out;
}

/**
 * Refused, and loss-proof (#1761): the undo copied every file it wrote to `.inspa/recovered/`
 * first, so whatever it took out of a file is still there, and the message names that copy.
 */
async function expectRefused(last: Ran["last"]): Promise<void> {
  expect(last).toMatchObject(refused);
  const message = last.type === "error" ? last.message : "";
  const named = [...message.matchAll(/\.inspa\/recovered\/[^ ,]+?(?=[,.]? |\.$)/g)].map((m) => m[0]);
  expect(message.split("\n")).toHaveLength(1);
  const kept = await copies();
  expect(kept.size).toBeGreaterThan(0);
  for (const [rel, texts] of kept) {
    expect(named.some((n) => n.endsWith(`/${rel}`))).toBe(true);
    const now = await text(rel).catch(() => null);
    expect(texts.at(-1)).not.toBe(now);
  }
}

for (const [kind, how] of KINDS) {
  describe(`${kind}: a line is added above the selected element while it runs (the ticket)`, () => {
    it("by the line it was told, it lands on the neighbour: refused, and the file is the other save, byte for byte", async () => {
      const { last } = await run(during(new FakeAgent({ ...how, locate: "line" }), lineAbove));
      await expectRefused(last);
      expect(await text()).toBe(`${SAVED}\n${PAIR}`);
    });

    it("by the source it was shown, it lands on the element: accepted, and the edit is the agent's change only", async () => {
      const { last, split } = await run(during(new FakeAgent(how), lineAbove));
      expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
      const after = await text();
      expect(marked(after)).toHaveLength(1);
      expect(marked(after)[0]).toContain("plain b");
      expect(after.startsWith(`${SAVED}\n`)).toBe(true);
      // #1595: what the file held without the agent's change is the other save, and the edit's diff leaves it out.
      expect(split?.before.get("src/Pair.tsx")).toBe(`${SAVED}\n${PAIR}`);
      const diff = last.type === "done" ? last.diffs?.find((d) => d.file === "src/Pair.tsx") : undefined;
      expect(JSON.stringify(diff)).not.toContain(SAVED);
      expect(diff).toMatchObject({ added: 1, removed: 1 });
    });
  });

  describe(`${kind}: every way of getting it wrong after a save under the run is refused`, () => {
    const cases: Array<[string, FakeAgentOptions, () => Promise<void>, typeof LEDE]> = [
      ["a line removed above, by line: it lands on the element below", { locate: "line" }, withoutComment, LEDE],
      ["a parent of several lines selected, a line removed above, by line: it lands on the parent's child", { locate: "line" }, withoutComment, LIST],
      ["a parent selected, a line added above: it edits the first element inside it", { locate: "child" }, lineAbove, LIST],
      ["a line added above: it changes another part of the file", { locate: "elsewhere" }, lineAbove, LEDE],
      [
        "a line added below the element: it changes another part of the file",
        { locate: "elsewhere" },
        () => edit("src/Pair.tsx", (was) => `${was}// a note at the end\n`),
        LEDE,
      ],
      ["a line added above: it writes the whole file from what it read before the save, which takes the save out", { stale: true }, lineAbove, LEDE],
      ["a line added below: the same rewrite from an earlier read", { stale: true }, () => edit("src/Pair.tsx", (was) => `${was}// a note at the end\n`), LEDE],
      [
        "the save removes the selected element, by line: it lands on what is there now",
        { locate: "line" },
        () => edit("src/Pair.tsx", (was) => was.replace('      <p className="lede">plain b</p>\n', "")),
        LEDE,
      ],
      [
        "the save edits the selected element: it is no longer the element that was selected",
        {},
        () => edit("src/Pair.tsx", (was) => was.replace("plain b", "rewritten by hand")),
        LEDE,
      ],
      [
        "a line added between two identical elements, by line: it lands on the new line",
        { locate: "line" },
        () => edit("src/Pair.tsx", (was) => was.replace("        <li>item</li>\n", "        <li>item</li>\n        <li>new</li>\n")),
        SECOND_ITEM,
      ],
      ["two identical elements, a line added above, by line: it lands on the first of them", { locate: "line" }, lineAbove, SECOND_ITEM],
      [
        "one of two identical elements removed: which one is left cannot be told",
        {},
        () => edit("src/Pair.tsx", (was) => was.replace("        <li>item</li>\n", "")),
        SECOND_ITEM,
      ],
    ];
    for (const [name, villain, save, selection] of cases) {
      it(name, async () => {
        let theirs = "";
        const saving = async () => {
          await save();
          theirs = await text();
        };
        // A rewrite from an earlier read has to read first: the save comes while it is running.
        const agent = villain.stale ? meanwhile({ ...how, ...villain }, saving) : during(new FakeAgent({ ...how, ...villain }), saving);
        const { last } = await run(agent, selection);
        await expectRefused(last);
        expect(theirs).not.toBe(PAIR);
        expect(await text()).toBe(theirs);
      });
    }
  });

  describe(`${kind}: what stays accepted`, () => {
    it("a save that leaves the element where it was, and an edit on the element", async () => {
      const { last } = await run(during(new FakeAgent({ ...how, locate: "line" }), () => edit("src/Pair.tsx", (was) => `${was}// a note at the end\n`)));
      expect(last).toMatchObject({ type: "done" });
      const after = await text();
      expect(marked(after)[0]).toContain("plain b");
      expect(after.endsWith("// a note at the end\n")).toBe(true);
    });

    it("a line removed above and an agent that goes by the source", async () => {
      const { last } = await run(during(new FakeAgent(how), withoutComment));
      expect(last).toMatchObject({ type: "done" });
      expect(marked(await text())[0]).toContain("plain b");
    });

    it("two identical elements keep their order when a line is added above: the second is still the second", async () => {
      const { last } = await run(during(new FakeAgent(how), lineAbove), SECOND_ITEM);
      expect(last).toMatchObject({ type: "done" });
      const lines = (await text()).split("\n");
      expect(lines[13]).toContain("data-inspa-edit");
      expect(lines[12]).toBe("        <li>item</li>");
    });

    it("nothing changes under the run: a change to the selected element stands as it always did, and nothing is split", async () => {
      for (const villain of [{}, { locate: "line" }, { stale: true }] as FakeAgentOptions[]) {
        await writeFile(file(), PAIR);
        const { last, split } = await run(new FakeAgent({ ...how, ...villain }));
        expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
        expect(split).toBeUndefined();
      }
    });

    it("nothing changes under the run, and the agent changes another part of the file", async () => {
      const { last } = await run(new FakeAgent({ ...how, locate: "elsewhere" }));
      const after = await text();
      expect(after).toContain(FAKE_ELSEWHERE_LINE);
      // With nobody else writing it is the agent's edit, as it always was.
      expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
      if (last.type !== "done") return;
      if (!how.silent) {
        expect(last.alsoChanged).toBeUndefined();
        return;
      }
      // It cannot say what it wrote, so a save in the same instant would be in there unseen: the edit says what else it changed.
      expect(last.alsoChanged).toEqual(["src/Pair.tsx"]);
      expect(last.summary.endsWith(alsoChangedNote(["src/Pair.tsx"]))).toBe(true);
    });
  });

  describe(`${kind}: elements in several files, one of which changes under the run`, () => {
    const BOTH = { ...LEDE, also: [{ src: "src/Other.tsx:5:7" }] };

    it("one agent call per file: the call on the changed file fails and is undone, the other lands", async () => {
      const { last, events } = await run(during(new FakeAgent({ ...how, locate: "line" }), lineAbove), BOTH);
      expect(last).toMatchObject({ type: "done", partial: true });
      expect(await text()).toBe(`${SAVED}\n${PAIR}`);
      expect(marked(await text("src/Other.tsx"))[0]).toContain("two");
      const groups = last.type === "done" ? last.groups! : [];
      expect(groups.find((g) => g.file === "src/Pair.tsx")).toMatchObject({ ok: false, error: expect.stringMatching(UNDONE_FIRST), changed: [] });
      expect(groups.find((g) => g.file === "src/Other.tsx")).toMatchObject({ ok: true, changed: ["src/Other.tsx"] });
      expect(events.some((e) => e.type === "group" && e.file === "src/Pair.tsx" && e.state === "failed" && UNDONE_FIRST.test(e.message ?? ""))).toBe(true);
      // The other save is not this edit's.
      expect(last.type === "done" && last.files).toEqual(["src/Other.tsx"]);
    });

    it("one agent call for both files: the whole edit is refused, the changed file is the other save and the other file is as it was", async () => {
      const { last } = await run(during(new FakeAgent({ ...how, locate: "line" }), lineAbove), BOTH, { parallel: 1 });
      await expectRefused(last);
      expect(await text()).toBe(`${SAVED}\n${PAIR}`);
      expect(await text("src/Other.tsx")).toBe(OTHER);
    });

    it("by the source, every element is landed on in both ways of running", async () => {
      for (const parallel of [undefined, 1]) {
        await writeFile(file(), PAIR);
        await writeFile(file("src/Other.tsx"), OTHER);
        const { last } = await run(during(new FakeAgent(how), lineAbove), BOTH, parallel ? { parallel } : {});
        expect(last).toMatchObject({ type: "done" });
        expect(last.type === "done" && last.partial).toBeFalsy();
        expect(marked(await text())[0]).toContain("plain b");
        expect(marked(await text("src/Other.tsx"))[0]).toContain("two");
      }
    });
  });
}

describe("a save and the agent's write in the same instant", () => {
  const above = (was: string) => `${SAVED}\n${was}`;
  /**
   * Someone's save and, with nothing in between (not even a turn of the event loop), an agent's
   * write made from the saved file: Inspa can only ever see the one text. `announce`: the
   * agent says what it is about to write, between the two.
   */
  const sameInstant = (mine: (saved: string) => string, announce = false): AgentAdapter => ({
    name: "fake",
    run: async (_task, opts) => {
      writeFileSync(file(), above(readFileSync(file(), "utf8")));
      if (announce) opts.beforeWrite?.(file());
      writeFileSync(file(), mine(readFileSync(file(), "utf8")));
      opts.onEvent?.({ type: "file-changed", message: "Edited src/Pair.tsx", file: "src/Pair.tsx" });
      return { changedFiles: ["src/Pair.tsx"], summary: "done", ...(announce ? { announced: true } : {}) };
    },
  });
  const onNeighbour = (saved: string) => saved.replace('<p className="hint">', '<p className="hint red">');
  const onElement = (saved: string) => saved.replace('<p className="lede">', '<p className="lede red">');

  it("an agent that cannot say what it writes (the documented limit): the save is taken as part of the agent's edit, and the edit says it changed other parts", async () => {
    await writeFile(file(), PAIR);
    const { last, split } = await run(sameInstant(onElement));
    expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"], alsoChanged: ["src/Pair.tsx"] });
    expect(split).toBeUndefined();
    expect(last.type === "done" && last.summary).toContain(alsoChangedNote(["src/Pair.tsx"]));
    // Nothing is lost on disk: the save and the agent's change are both there.
    expect(await text()).toBe(onElement(above(PAIR)));
  });

  it("an agent that cannot say what it writes (the documented limit): a wrong landing in that instant is not seen either, and is marked the same way", async () => {
    const { last } = await run(sameInstant(onNeighbour));
    expect(last).toMatchObject({ type: "done", alsoChanged: ["src/Pair.tsx"] });
    expect(await text()).toBe(onNeighbour(above(PAIR)));
  });

  it("an agent that says what it writes is read at that instant: on the neighbour it is refused and undone, on the element it is accepted", async () => {
    const wrong = await run(sameInstant(onNeighbour, true));
    await expectRefused(wrong.last);
    expect(await text()).toBe(above(PAIR));
    await writeFile(file(), PAIR);
    const right = await run(sameInstant(onElement, true));
    expect(right.last).toMatchObject({ type: "done" });
    expect(right.split?.before.get("src/Pair.tsx")).toBe(above(PAIR));
  });
});

describe("imports after a save under the run: only added ones pass", () => {
  const WITH = PAIR.replace('import React from "react";', 'import React, { useState } from "react";\nimport { a } from "./a";');
  it("importsOnlyAdded", () => {
    const f = "src/Pair.tsx";
    expect(importsOnlyAdded(WITH, WITH, f)).toBe(true);
    expect(importsOnlyAdded(WITH, WITH.replace('import { a } from "./a";', 'import { a } from "./a";\nimport "./red.css";'), f)).toBe(true);
    expect(importsOnlyAdded(WITH, WITH.replace("{ a }", "{ a, b }"), f)).toBe(true);
    expect(importsOnlyAdded(WITH, WITH.replace("{ useState }", "{ useState, useRef }"), f)).toBe(true);
    // Changed, removed, or pointed somewhere else: not an addition.
    expect(importsOnlyAdded(WITH, WITH.replace('"react"', '"preact/compat"'), f)).toBe(false);
    expect(importsOnlyAdded(WITH, WITH.replace('import { a } from "./a";\n', ""), f)).toBe(false);
    expect(importsOnlyAdded(WITH, WITH.replace("{ a }", "{ b }"), f)).toBe(false);
    expect(importsOnlyAdded(WITH, WITH.replace("{ a }", "{ a as c }"), f)).toBe(false);
    expect(importsOnlyAdded(WITH, WITH.replace("React, {", "Preact, {"), f)).toBe(false);
    expect(importsOnlyAdded(WITH, WITH.replace("{ useState }", "{}"), f)).toBe(false);
  });

  /**
   * Changes the selected element correctly, and the file's imports with `imports`. `halfway`: it
   * writes like a plain `writeFile` (the file is emptied, then filled), and the guard reads the
   * file in between, as it can on a busy machine (#1761).
   */
  const withImports = (imports: (was: string) => string, { halfway = false } = {}): AgentAdapter => ({
    name: "fake",
    async run(_task, opts) {
      const abs = join(opts.cwd, "src/Pair.tsx");
      opts.beforeWrite?.(abs);
      const next = imports(await readFile(abs, "utf8")).replace('<p className="lede">', '<p className="lede red">');
      if (!halfway) await writeWhole(abs, next);
      else {
        const since = reads.length;
        const emptied = await open(abs, "w");
        try {
          await readAgain(since);
          await emptied.writeFile(next, "utf8");
        } finally {
          await emptied.close();
        }
      }
      return { changedFiles: ["src/Pair.tsx"], summary: "done", announced: true };
    },
  });
  const takesTheirImportBack = (was: string) => was.replace('import React, { useMemo } from "react";', 'import React from "react";');
  const theirImport = (was: string) => was.replace('import React from "react";', 'import React, { useMemo } from "react";');

  it("an added import with a change to the element is accepted", async () => {
    const { last } = await run(
      during(
        withImports((was) => was.replace("\n\n//", '\nimport "./red.css";\n\n//')),
        lineAbove,
      ),
    );
    expect(last).toMatchObject({ type: "done" });
  });

  it("an agent that takes the import the save changed back is refused, and the save is back", async () => {
    const { last } = await run(during(withImports(takesTheirImportBack), () => edit("src/Pair.tsx", theirImport)));
    await expectRefused(last);
    expect(await text()).toBe(theirImport(PAIR));
  });

  it("#1761: the same agent, its write read half-way (emptied, then filled): still refused, and the save is back", async () => {
    const { last } = await run(during(withImports(takesTheirImportBack, { halfway: true }), () => edit("src/Pair.tsx", theirImport)));
    await expectRefused(last);
    // Until #1761 the guard took the empty file for the agent's write and the whole one for someone else's:
    // restore() could not put the save back, the file kept the agent's change, and the edit said it was undone.
    expect(await text()).toBe(theirImport(PAIR));
  });

  it("an agent that points an import somewhere else, or removes one, is refused", async () => {
    for (const imports of [(was: string) => was.replace('"react"', '"preact/compat"'), (was: string) => was.replace('import React from "react";\n', "")]) {
      await writeFile(file(), PAIR);
      const { last } = await run(during(withImports(imports), lineAbove));
      await expectRefused(last);
      expect(await text()).toBe(`${SAVED}\n${PAIR}`);
    }
  });
});

describe("a write read half-way: the file emptied, then filled (#1761)", () => {
  /**
   * Writes `next` to `abs` like a plain `writeFile` does, in two steps: the file is emptied, then
   * filled. `gap`: a number of ms between the two, or "read" to wait until a guard has read the
   * empty file (what a busy machine does at any gap).
   */
  async function twoSteps(abs: string, next: string, gap: number | "read"): Promise<void> {
    const since = reads.length;
    const emptied = await open(abs, "w");
    try {
      if (gap === "read") await readAgain(since);
      else if (gap > 0) await new Promise((r) => setTimeout(r, gap));
      await emptied.writeFile(next, "utf8");
    } finally {
      await emptied.close();
    }
  }
  const GAPS: Array<number | "read"> = [0, 4, 20, 200, "read"];
  const gapName = (gap: number | "read") => (gap === "read" ? "the guard reading the empty file" : `${gap} ms`);
  const lede = (was: string) => was.replace('<p className="lede">', '<p className="lede red">');
  const theirImport = (was: string) => was.replace('import React from "react";', 'import React, { useMemo } from "react";');

  /** Says what it writes (like Claude), and writes `change` of the file in two steps, `times` times. */
  const announcing = (change: (was: string) => string, gap: number | "read", times = 1): AgentAdapter => ({
    name: "fake",
    async run(_task, opts) {
      const abs = join(opts.cwd, "src/Pair.tsx");
      for (let i = 0; i < times; i++) {
        opts.beforeWrite?.(abs);
        await twoSteps(abs, change(await readFile(abs, "utf8")), gap);
      }
      return { changedFiles: ["src/Pair.tsx"], summary: "done", announced: true };
    },
  });

  for (const gap of GAPS) {
    describe(`with ${gapName(gap)} between the two steps`, () => {
      it("an agent that takes back the import a save changed: refused, and the save is back", async () => {
        const back = (was: string) => lede(was.replace('import React, { useMemo } from "react";', 'import React from "react";'));
        const { last } = await run(during(announcing(back, gap), () => edit("src/Pair.tsx", theirImport)));
        await expectRefused(last);
        expect(await text()).toBe(theirImport(PAIR));
      });

      it("a right edit after a save: accepted, and the save is split off as someone else's", async () => {
        const { last, split } = await run(during(announcing(lede, gap), lineAbove));
        expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
        expect(split?.before.get("src/Pair.tsx")).toBe(`${SAVED}\n${PAIR}`);
        expect(await text()).toBe(lede(`${SAVED}\n${PAIR}`));
      });

      it("an agent that writes twice (an edit, then its formatter): both writes are its own", async () => {
        const { last, split } = await run(during(announcing(lede, gap, 2), lineAbove));
        expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
        expect(split?.before.get("src/Pair.tsx")).toBe(`${SAVED}\n${PAIR}`);
      });

      // An adapter that says nothing: the empty file read half-way is not a text of its own (#365), so its
      // write is its one change. Nothing is undone or lost either way.
      it("an adapter that says nothing and writes the element in two steps: its change stays, nothing is undone", async () => {
        const mute: AgentAdapter = {
          name: "mute",
          async run(_task, opts) {
            await twoSteps(join(opts.cwd, "src/Pair.tsx"), PAIR.replace("plain b", "plainer"), gap);
            return { changedFiles: [], summary: "done" };
          },
        };
        const { last } = await run(mute);
        expect(last.type).toBe("done");
        expect(await text()).toBe(PAIR.replace("plain b", "plainer"));
        expect((await copies()).size).toBe(0);
      });

      // #365: a silent agent's own plain `writeFile` (emptied, then filled), read half-way under load: the
      // empty file is not a text of its own, so the agent's write is its one change and is in the step.
      for (const names of [true, false]) {
        it(`a silent agent that ${names ? "names" : "does not name"} the file and writes the element in two steps: the change is its own, and in the step`, async () => {
          const silent: AgentAdapter = {
            name: "silent",
            async run(_task, opts) {
              await twoSteps(join(opts.cwd, "src/Pair.tsx"), lede(PAIR), gap);
              return { changedFiles: names ? ["src/Pair.tsx"] : [], summary: "done" };
            },
          };
          const { last, split } = await run(silent);
          expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
          expect(split).toBeUndefined();
          expect(await text()).toBe(lede(PAIR));
          expect((await copies()).size).toBe(0);
        });
      }

      it("someone's save written in two steps, and an adapter that says nothing: the save stays, nothing is undone", async () => {
        const mute: AgentAdapter = { name: "mute", run: async () => ({ changedFiles: [], summary: "done" }) };
        const { last } = await run(during(mute, () => twoSteps(file(), `${SAVED}\n${PAIR}`, gap)));
        expect(last.type).toBe("done");
        expect(await text()).toBe(`${SAVED}\n${PAIR}`);
        expect((await copies()).size).toBe(0);
      });

      it("an editor that writes the same save twice, in two steps each: one save, and a right edit stands", async () => {
        const twice = async () => {
          await twoSteps(file(), `${SAVED}\n${PAIR}`, gap);
          await twoSteps(file(), `${SAVED}\n${PAIR}`, gap);
        };
        const { last, split } = await run(during(announcing(lede, gap), twice));
        expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
        expect(split?.before.get("src/Pair.tsx")).toBe(`${SAVED}\n${PAIR}`);
      });
    });
  }

  it("a very large file (20,000 lines) written in two steps and read half-way: the wrong landing is still refused, and nothing is lost", async () => {
    const big = PAIR.replace("      <ul>", `${Array.from({ length: 20_000 }, (_, i) => `      <p className="row">row ${i}</p>`).join("\n")}\n      <ul>`);
    await writeWhole(file(), big);
    const wrong = (was: string) => was.replace('<p className="hint">', '<p className="hint red">');
    const { last } = await run(during(announcing(wrong, "read"), lineAbove));
    expect(last.type).toBe("error");
    const message = last.type === "error" ? last.message : "";
    // Node fills a file this size in 512 KiB writes. A busy machine can read it between two of them: a
    // non-empty part of the write, then the rest, after the empty read. Which is whose cannot be told,
    // so nothing is written back and it says so (#1761). Otherwise it is undone as usual.
    if (!message.includes(UNSURE)) {
      await expectRefused(last);
      expect(await text()).toBe(`${SAVED}\n${big}`);
    } else {
      expect(message).toContain(UNSURE);
      expect((await copies()).get("src/Pair.tsx")).toEqual([`${SAVED}\n${big}`]);
      expect(await text()).toBe(wrong(`${SAVED}\n${big}`));
    }
  });

  it("an atomic write (a temp file, then a rename) is read whole at once: refused and undone as before", async () => {
    const wrong = (was: string) => was.replace('<p className="hint">', '<p className="hint red">');
    const atomic: AgentAdapter = {
      name: "fake",
      async run(_task, opts) {
        const abs = join(opts.cwd, "src/Pair.tsx");
        opts.beforeWrite?.(abs);
        await writeWhole(abs, wrong(await readFile(abs, "utf8")));
        return { changedFiles: ["src/Pair.tsx"], summary: "done", announced: true };
      },
    };
    const { last } = await run(during(atomic, lineAbove));
    await expectRefused(last);
    expect(await text()).toBe(`${SAVED}\n${PAIR}`);
  });
});

describe("a file that does not parse is not a half-written one (#1761, QA of #1776)", () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /** The selected element's tag left unclosed: a text that does not parse, which an agent can leave (mid-edit, or as its result). */
  const unclosed = (was: string) => was.replace('<p className="lede">plain b</p>', '<p className="lede red">plain b');
  /** A save that leaves the file not parsing, far from the selected element (saved mid-typing). */
  const typing = (was: string) => `${was}export const typing = (\n`;
  const MINE = "// my line, saved from my editor";

  /** Says what it writes, writes `change` of the file in one step, then `after` (still in the run). */
  const announcing = (change: (was: string) => string, after: () => Promise<void> = async () => {}): AgentAdapter => ({
    name: "fake",
    async run(_task, opts) {
      const abs = join(opts.cwd, "src/Pair.tsx");
      opts.beforeWrite?.(abs);
      await writeWhole(abs, change(await readFile(abs, "utf8")));
      await after();
      return { changedFiles: ["src/Pair.tsx"], summary: "done", announced: true };
    },
  });

  for (const ms of [500, 2500, 3500]) {
    it(`the agent leaves the file not parsing, a person saves ${ms} ms later: the save is theirs, split off, not part of the agent's step`, async () => {
      const save = async () => {
        await Promise.all([seen(), sleep(ms)]); // the guard has read the agent's write, and the person saves `ms` after it
        await edit("src/Pair.tsx", (was) => `${MINE}\n${was}`);
      };
      const { last, split } = await run(announcing(unclosed, save));
      expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
      expect(split?.before.get("src/Pair.tsx")).toBe(PAIR);
      expect(split?.after.get("src/Pair.tsx")).toBe(unclosed(PAIR));
      expect(await text()).toBe(`${MINE}\n${unclosed(PAIR)}`);
    });
  }

  it("an agent write that never parses, and nobody else: its edit, as it always was", async () => {
    const { last, split } = await run(announcing(unclosed));
    expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
    expect(split).toBeUndefined();
    expect(await text()).toBe(unclosed(PAIR));
  });

  it("a person's save that does not parse, then an agent that says what it writes: the save is theirs, split off", async () => {
    const lede = (was: string) => was.replace('<p className="lede">', '<p className="lede red">');
    const { last, split } = await run(during(announcing(lede), () => edit("src/Pair.tsx", typing)));
    expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
    expect(split?.before.get("src/Pair.tsx")).toBe(typing(PAIR));
  });

  it("a person's save that does not parse, then an agent that cannot say what it writes: the save is theirs", async () => {
    const { last, split } = await run(during(new FakeAgent({ silent: true }), () => edit("src/Pair.tsx", typing)));
    expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
    expect(split?.before.get("src/Pair.tsx")).toBe(typing(PAIR));
  });

  it("a person's save that does not parse, and an adapter that says nothing: one change, as before", async () => {
    const mute: AgentAdapter = { name: "mute", run: async () => ({ changedFiles: [], summary: "done" }) };
    const { last } = await run(during(mute, () => edit("src/Pair.tsx", typing)));
    expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"], alsoChanged: ["src/Pair.tsx"] });
  });

  /** Writes `next` in place in two steps (emptied, then filled), like a plain `writeFile`. */
  const twoSteps = async (abs: string, next: string): Promise<void> => {
    const fh = await open(abs, "w");
    try {
      await fh.writeFile(next, "utf8");
    } finally {
      await fh.close();
    }
  };
  /** An announced agent that writes the lede change in two steps, and `gap` runs once the guard has read the file empty. */
  const halfwayWith = (gap: () => Promise<void>): AgentAdapter => ({
    name: "fake",
    async run(_task, opts) {
      const abs = join(opts.cwd, "src/Pair.tsx");
      opts.beforeWrite?.(abs);
      const next = lede(await readFile(abs, "utf8"));
      const since = reads.length;
      const emptied = await open(abs, "w");
      try {
        await readAgain(since); // the guard has read the empty file
        await gap();
        await emptied.writeFile(next, "utf8"); // the agent's second step
      } finally {
        await emptied.close();
      }
      return { changedFiles: ["src/Pair.tsx"], summary: "done", announced: true };
    },
  });
  const lede = (was: string) => was.replace('<p className="lede">', '<p className="lede red">');
  const theirs = `${MINE}\n${PAIR}`;

  /** Refused because someone saved while the agent's write had the file empty (#1761): nothing written, every copy named. */
  const expectUnsure = async (last: Ran["last"]): Promise<string> => {
    expect(last.type).toBe("error");
    const message = last.type === "error" ? last.message : "";
    expect(message).toContain(UNSURE);
    expect(message).not.toContain("was undone");
    expect(message).toMatch(/What was saved to src\/Pair\.tsx while your agent worked is kept at \.inspa\/recovered\/[^ ]+\/saves\/\d+\/src\/Pair\.tsx/);
    // What the file held before the agent wrote is kept, and named.
    expect((await copies()).get("src/Pair.tsx")).toEqual([PAIR]);
    expect(message).toMatch(/What it held before your agent wrote it is kept at \.inspa\/recovered\/[^ ]+\/src\/Pair\.tsx\./);
    return message;
  };

  it("QA: a person saves (by rename, like most editors) while the agent's two-step write has the file empty: refused, never done, and the save is kept and named", async () => {
    const { last, split } = await run(
      halfwayWith(async () => {
        await writeWhole(file(), theirs);
        await seen();
      }),
    );
    // The agent's second step went to the file the save replaced: on disk is the save.
    expect(split).toBeUndefined();
    await expectUnsure(last);
    expect(await text()).toBe(theirs);
    expect((await saved()).get("src/Pair.tsx")).toContain(theirs);
  });

  it("QA round 4: the agent empties the file, the person saves by rename, then the agent writes the file again (over the save): refused, never done, and the save is kept and named", async () => {
    const reopens: AgentAdapter = {
      name: "fake",
      async run(_task, opts) {
        const abs = join(opts.cwd, "src/Pair.tsx");
        opts.beforeWrite?.(abs);
        const next = lede(await readFile(abs, "utf8"));
        const since = reads.length;
        await writeFile(abs, ""); // the agent empties the file
        await readAgain(since);
        await writeWhole(abs, theirs); // the person saves by rename
        await seen();
        await writeFile(abs, next); // the agent fills the file by its path: over the person's save
        return { changedFiles: ["src/Pair.tsx"], summary: "done", announced: true };
      },
    };
    const { last, split } = await run(reopens);
    expect(split).toBeUndefined();
    await expectUnsure(last);
    expect(await text()).toBe(lede(PAIR)); // the agent's write, as it left it: nothing written back
    expect((await saved()).get("src/Pair.tsx")).toContain(theirs);
  });

  it("QA: a person saves in place (emptied, then filled) while the agent's write has the file empty: which is whose cannot be told, so refused and nothing written back", async () => {
    const { last, split } = await run(
      halfwayWith(async () => {
        await twoSteps(file(), theirs);
        await seen();
      }),
    );
    expect(split).toBeUndefined();
    await expectUnsure(last);
    // QA, round 3: the person's save was read, then the agent's own write went over it. It is kept as it was read, and the message says where.
    expect((await saved()).get("src/Pair.tsx")).toContain(theirs);
  });

  it("a person empties the file under the run, and an agent that changes nothing: it stays empty, nothing undone", async () => {
    const idle: AgentAdapter = { name: "fake", run: async () => ({ changedFiles: [], summary: "nothing to do", announced: true }) };
    const { last } = await run(during(idle, () => writeWhole(file(), "")));
    expect(last).toMatchObject({ type: "done", files: [] });
    expect(await text()).toBe("");
    expect((await copies()).size).toBe(0);
  });

  it("a person empties the file after the agent said it would write it, and the agent then writes its change over it: refused, nothing written back", async () => {
    const after: AgentAdapter = {
      name: "fake",
      async run(_task, opts) {
        const abs = join(opts.cwd, "src/Pair.tsx");
        opts.beforeWrite?.(abs);
        const next = lede(await readFile(abs, "utf8"));
        const since = reads.length;
        await writeFile(abs, ""); // the person empties it (in place)
        await readAgain(since);
        await writeWhole(abs, next); // the agent's write, from what it read before
        return { changedFiles: ["src/Pair.tsx"], summary: "done", announced: true };
      },
    };
    const { last } = await run(after);
    // The empty file is taken for the agent's write caught half-way; a text that is not the agent's came after it.
    expect(last.type).toBe("error");
    expect(last.type === "error" && last.message).toContain(UNSURE);
    expect(await text()).toBe(lede(PAIR));
    expect((await copies()).get("src/Pair.tsx")).toEqual([PAIR]);
  });
});

describe("QA of #1776: a second save right after the agent's write is the person's, and an undo loses nothing (#1761)", () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const SECOND = "// my second line";

  it("QA round 3: the person's second save lands in the same instant as the agent's wrong write: taken for the agent's and undone: the first line says a change of theirs may be gone, and names the copy that has it (#1787)", async () => {
    const sameInstant: AgentAdapter = {
      name: "fake",
      async run(_task, opts) {
        const abs = join(opts.cwd, "src/Pair.tsx");
        opts.beforeWrite?.(abs);
        writeFileSync(abs, readFileSync(abs, "utf8").replace('<p className="hint">', '<p className="hint red">'));
        writeFileSync(abs, `${SECOND}\n${readFileSync(abs, "utf8")}`); // no turn of the event loop in between: one text
        return { changedFiles: ["src/Pair.tsx"], summary: "done", announced: true };
      },
    };
    const { last } = await run(during(sameInstant, lineAbove));
    await expectRefused(last);
    expect(await text()).toBe(`${SAVED}\n${PAIR}`);
    const message = last.type === "error" ? last.message : "";
    // #1787: the first line names the copy, and the copy has the person's line.
    const copy = /^[^.]+\. Your file as it was is saved at (\S+?)\. /.exec(message)?.[1];
    expect(await readFile(join(dir, copy!), "utf8")).toContain(SECOND);
    expect(message).toContain("src/Pair.tsx may have lost a recent change of yours");
  });

  it("QA of #1788: the person's line lands directly below the agent's changed line in the same instant (one change to Inspa): the first line still names the copy that has it", async () => {
    const below: AgentAdapter = {
      name: "fake",
      async run(_task, opts) {
        const abs = join(opts.cwd, "src/Pair.tsx");
        opts.beforeWrite?.(abs);
        writeFileSync(abs, readFileSync(abs, "utf8").replace('<p className="hint">plain a</p>', '<p className="hint red">plain a</p>'));
        writeFileSync(
          abs,
          readFileSync(abs, "utf8").replace('<p className="hint red">plain a</p>\n', `<p className="hint red">plain a</p>\n      ${SECOND}\n`),
        ); // same instant
        return { changedFiles: ["src/Pair.tsx"], summary: "done", announced: true };
      },
    };
    const { last } = await run(during(below, lineAbove));
    await expectRefused(last);
    expect(await text()).toBe(`${SAVED}\n${PAIR}`);
    const message = last.type === "error" ? last.message : "";
    const copy = /^[^.]+\. Your file as it was is saved at (\S+?)\. /.exec(message)?.[1];
    expect(await readFile(join(dir, copy!), "utf8")).toContain(SECOND);
  });

  it("QA round 3: .inspa/ cannot be written: the file is not written back, it says so, and nothing is called undone", async () => {
    await writeFile(join(dir, ".inspa"), "not a folder");
    const { last } = await run(during(new FakeAgent({ locate: "line" }), lineAbove));
    expect(last.type).toBe("error");
    const message = last.type === "error" ? last.message : "";
    expect(message).toContain(
      "src/Pair.tsx was left as it is, with your agent's change in it: Inspa could not save a copy of it first, so it did not write over it.",
    );
    expect(message).not.toContain("undone");
    expect(marked(await text())).toHaveLength(1); // the agent's (wrong) change is still there: nothing was written
    expect((await text()).startsWith(`${SAVED}\n`)).toBe(true);
  });
  /** `agent`, then, once the guard has read its write (the first read after it, as on main) and `ms` have passed, the person saves a second line. */
  const thenSecond = (agent: AgentAdapter, ms: number): AgentAdapter => ({
    name: agent.name,
    async run(task, opts) {
      let since = -1;
      const result = await agent.run(task, {
        ...opts,
        beforeWrite: (f) => {
          opts.beforeWrite?.(f);
          since = reads.length;
        },
      });
      await Promise.all([readAgain(since), sleep(ms)]);
      await edit("src/Pair.tsx", (was) => `${SECOND}\n${was}`);
      return result;
    },
  });

  for (const ms of [5, 10, 20]) {
    it(`a line added above, the agent lands on the wrong element, the person saves again ${ms} ms later: refused, and the second line stays`, async () => {
      const { last } = await run(during(thenSecond(new FakeAgent({ locate: "line" }), ms), lineAbove));
      await expectRefused(last);
      expect(await text()).toBe(`${SECOND}\n${SAVED}\n${PAIR}`);
    });

    it(`a right edit, then the person's save ${ms} ms later: the save is theirs, split off, not part of the agent's step`, async () => {
      const { last, split } = await run(thenSecond(new FakeAgent(), ms));
      expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
      expect(split?.after.get("src/Pair.tsx")).toBeDefined();
      expect(split?.after.get("src/Pair.tsx")).not.toContain(SECOND);
      expect(await text()).toContain(SECOND);
    });
  }
});

describe("a refused edit that cannot be put back says so, and keeps the save (#1761)", () => {
  /**
   * Lands on the neighbour (refused), then someone saves the same line again before the run ends:
   * undoing it would conflict. Only the call on src/Pair.tsx saves (a parallel edit has one call per
   * file), once the guard has read its write.
   */
  const conflicting = (): AgentAdapter => ({
    name: "fake",
    async run(task, opts) {
      const result = await new FakeAgent({ locate: "line" }).run(task, opts);
      if (task.context.target.file !== "src/Pair.tsx") return result;
      await seen();
      await edit("src/Pair.tsx", (was) => was.replace('className="hint">plain a', 'className="hint">mine a'));
      return result;
    },
  });

  it("never says undone: it names the file, says the agent's change is still in it, and where what it held before is kept", async () => {
    const { last } = await run(during(conflicting(), lineAbove));
    expect(last.type).toBe("error");
    const message = last.type === "error" ? last.message : "";
    expect(message).not.toBe(FILE_CHANGED_MESSAGE);
    expect(message).not.toContain("undone");
    expect(message).toContain("src/Pair.tsx still has your agent's change in it");
    const copy = /kept in (\.inspa\/recovered\/[^ ]+\/src\/Pair\.tsx)\./.exec(message)?.[1];
    expect(copy).toBeDefined();
    // The copy is what the file held right before the agent wrote: the other save.
    expect(await readFile(join(dir, copy!), "utf8")).toBe(`${SAVED}\n${PAIR}`);
    // .inspa/ ignores itself: the copy never shows in the project's git status, so it is in no edit's files,
    // no session checkpoint (`git add -A`), and so no handoff, variant or share packet.
    expect(git("status", "--porcelain", "--untracked-files=all")).not.toContain(".inspa");
    expect(git("add", "-A", "--dry-run", "--", ".")).not.toContain(".inspa");
    expect(last.type === "error" ? last.files : []).not.toContainEqual(expect.stringContaining(".inspa"));
  });

  it("an .inspa that cannot be written (a file in its place): still never undone, and it says no copy could be kept", async () => {
    await writeFile(join(dir, ".inspa"), "not a folder");
    const { last } = await run(during(conflicting(), lineAbove));
    const message = last.type === "error" ? last.message : "";
    expect(message).toContain("src/Pair.tsx still has your agent's change in it");
    expect(message).toContain("Inspa could not keep a copy of what it held before");
    expect(message).not.toContain("undone");
  });

  it("refusedMessage", () => {
    const none = { kept: [], backups: [], saves: [] };
    expect(refusedMessage(none)).toBe(FILE_CHANGED_MESSAGE);
    expect(
      refusedMessage({
        ...none,
        kept: [{ file: "a.tsx", copy: ".inspa/recovered/t/a.tsx" }, { file: "b.tsx", created: true }, { file: "c.tsx" }, { file: "d.tsx", left: true }],
      }),
    ).toBe(
      "The file changed while your agent was working, and Inspa could not undo the agent's change everywhere. " +
        "a.tsx still has your agent's change in it, with anything saved after it. What it held before your agent wrote it is kept in .inspa/recovered/t/a.tsx. " +
        "b.tsx still has your agent's change in it, with anything saved after it. It did not exist before your agent wrote it. " +
        "c.tsx still has your agent's change in it, with anything saved after it. Inspa could not keep a copy of what it held before; use Undo or git to get it back. " +
        "d.tsx was left as it is, with your agent's change in it: Inspa could not save a copy of it first, so it did not write over it.",
    );
    expect(refusedMessage({ ...none, kept: [{ file: "a.tsx", unsure: true, copy: "x/a.tsx" }], saves: ["x/saves/1/a.tsx"] })).toBe(
      "The file changed while your agent was working, and Inspa could not undo the agent's change everywhere. " +
        "Someone saved a.tsx while your agent was writing it, and Inspa cannot tell which text is whose, so it left a.tsx as it is now. What it held before your agent wrote it is kept at x/a.tsx. " +
        "What was saved to a.tsx while your agent worked is kept at x/saves/1/a.tsx.",
    );
    // #1787: every refusal that wrote a file names the copy in its first line.
    expect(refusedMessage({ kept: [{ file: "a.tsx", dropped: 2 }], backups: [{ file: "a.tsx", copy: ".inspa/recovered/t/a.tsx" }], saves: [] })).toBe(
      "The file changed while your agent was working, so the change was undone. Your file as it was is saved at .inspa/recovered/t/a.tsx. Try again. " +
        "a.tsx may have lost a recent change of yours (2 lines that Inspa cannot tell were your agent's), saved at the same moment as your agent's write.",
    );
    expect(
      refusedMessage({
        kept: [{ file: "a.tsx", mixed: true }],
        backups: [
          { file: "a.tsx", copy: "x/a.tsx" },
          { file: "b.css", copy: "x/b.css" },
        ],
        saves: [],
      }),
    ).toBe(
      "The file changed while your agent was working, so the change was undone. Your files as they were are saved at x/a.tsx, x/b.css. Try again. " +
        "a.tsx may have lost a recent change of yours, saved at the same moment as your agent's write.",
    );
    expect(refusedMessage({ ...none, backups: [{ file: "a.tsx", copy: "x/a.tsx" }], saves: ["x/saves/1/a.tsx", "x/saves/2/b.css", "x/saves/3/a.tsx"] })).toBe(
      "The file changed while your agent was working, so the change was undone. Your file as it was is saved at x/a.tsx. Try again. " +
        "What was saved to a.tsx while your agent worked is kept at x/saves/1/a.tsx, x/saves/3/a.tsx. What was saved to b.css while your agent worked is kept at x/saves/2/b.css.",
    );
  });

  it("an undo that takes out a line no write of the agent added says so, and where the copy is", async () => {
    // A guard that reads nothing by itself: the person's second save is never read, so the undo puts back the text from before it.
    const g = new LandingGuard(dir, [{ target: { file: "src/Pair.tsx", line: 9, column: 7 } }], 0);
    g.beforeWrite("src/Pair.tsx");
    await edit("src/Pair.tsx", (was) => was.replace('<p className="hint">', '<p className="hint red">'));
    expect((await g.verify(["src/Pair.tsx"])).refusal).toBeUndefined(); // nobody else seen: it stands, so call restore by hand
    await edit("src/Pair.tsx", (was) => `// unseen save\n${was}`);
    const put = await g.restore();
    expect(put.kept).toMatchObject([{ file: "src/Pair.tsx", dropped: 1 }]);
    expect(await text()).toBe(PAIR);
    expect(await readFile(join(dir, put.backups[0]!.copy), "utf8")).toContain("// unseen save");
    expect(refusedMessage(put)).toContain("src/Pair.tsx may have lost a recent change of yours (1 line that Inspa cannot tell were your agent's)");
    expect(
      refusedMessage(put).startsWith(
        `The file changed while your agent was working, so the change was undone. Your file as it was is saved at ${put.backups[0]!.copy}.`,
      ),
    ).toBe(true);
  });

  it("keeps the newest RECOVERED_KEEP folders of copies", async () => {
    const base = join(dir, ".inspa", "recovered");
    for (let i = 0; i < RECOVERED_KEEP + 5; i++) await mkdir(join(base, `2000-01-01T00-00-${String(i).padStart(2, "0")}`), { recursive: true });
    const g = new LandingGuard(dir, [{ target: { file: "src/Pair.tsx", line: 9, column: 7 } }], 0);
    g.beforeWrite("src/Pair.tsx");
    await edit("src/Pair.tsx", (was) => was.replace('<p className="lede">', '<p className="lede red">'));
    await g.verify(["src/Pair.tsx"]);
    const put = await g.restore();
    const left = (await readdir(base)).sort();
    expect(left).toHaveLength(RECOVERED_KEEP);
    expect(left).toContain(put.backups[0]!.copy.split("/")[2]);
    expect(left[0]).toBe("2000-01-01T00-00-06");
  });

  it("the same in a parallel edit: the failed call's group says so, and the other file lands", async () => {
    const BOTH = { ...LEDE, also: [{ src: "src/Other.tsx:5:7" }] };
    const { last } = await run(during(conflicting(), lineAbove), BOTH);
    expect(last).toMatchObject({ type: "done", partial: true });
    const group = last.type === "done" ? last.groups!.find((g) => g.file === "src/Pair.tsx") : undefined;
    expect(group).toMatchObject({ ok: false });
    expect(group?.error).toContain("src/Pair.tsx still has your agent's change in it");
    expect(group?.error).not.toBe(FILE_CHANGED_MESSAGE);
  });
});

describe("someone saves the file again after the agent wrote it", () => {
  it("an edit that was right stands, and the later save is not part of it", async () => {
    const { last, split } = await run(afterwards(new FakeAgent(), noteAtEnd));
    expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
    expect(split?.before.get("src/Pair.tsx")).toBe(PAIR);
    expect(split?.after.get("src/Pair.tsx")).toContain("data-inspa-edit");
    expect(split?.after.get("src/Pair.tsx")).not.toContain("a note at the end");
    expect(await text()).toContain("a note at the end");
  });

  it("a refused edit is taken out from under the later save, which stays", async () => {
    const { last } = await run(during(afterwards(new FakeAgent({ locate: "line" }), noteAtEnd), lineAbove));
    await expectRefused(last);
    expect(await text()).toBe(`${SAVED}\n${PAIR}// a note at the end\n`);
  });
});

describe("the agent changes another file for an element whose file changed", () => {
  /** Writes a stylesheet and leaves the element's file alone, like an agent that restyles a class. */
  const cssAgent = (): AgentAdapter => ({
    name: "fake",
    async run(_task, opts) {
      opts.beforeWrite?.("src/pair.css");
      await writeFile(join(opts.cwd, "src/pair.css"), ".lede { color: red; }\n");
      return { changedFiles: ["src/pair.css"], summary: "restyled .lede", announced: true };
    },
  });

  it("it cannot be shown to have meant the element, so its file is removed again", async () => {
    const { last } = await run(during(cssAgent(), lineAbove));
    await expectRefused(last);
    await expect(text("src/pair.css")).rejects.toThrow();
    expect(await text()).toBe(`${SAVED}\n${PAIR}`);
  });

  it("the element's file is untouched: accepted", async () => {
    const { last } = await run(cssAgent());
    expect(last).toMatchObject({ type: "done", files: ["src/pair.css"] });
  });

  it("a stylesheet someone saved under the run and the agent then rewrote: refused, and their save is back", async () => {
    await writeFile(file("src/pair.css"), ".lede { color: blue; }\n");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "css");
    const { last } = await run(during(cssAgent(), () => writeFile(file("src/pair.css"), ".lede { color: green; }\n")));
    await expectRefused(last);
    expect(await text("src/pair.css")).toBe(".lede { color: green; }\n");
  });
});

describe("only someone else changed the file", () => {
  it("an agent that changes nothing makes no edit out of their save", async () => {
    // An adapter that announces every write (like Claude): a change it did not announce is not its own.
    const idle: AgentAdapter = { name: "fake", run: async () => ({ changedFiles: [], summary: "nothing to do", announced: true }) };
    const { last } = await run(during(idle, lineAbove));
    expect(last).toMatchObject({ type: "done", files: [] });
    expect(await text()).toBe(`${SAVED}\n${PAIR}`);
  });

  it("an adapter that says nothing of what it changed keeps one change as its own, as before, and the edit says it is outside the element", async () => {
    // It may have written the file by a shell command: Inspa cannot tell, and makes the edit of it.
    const mute: AgentAdapter = { name: "mute", run: async () => ({ changedFiles: [], summary: "done" }) };
    const { last, split } = await run(during(mute, lineAbove));
    expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"], alsoChanged: ["src/Pair.tsx"] });
    expect(split).toBeUndefined();
  });

  it("an adapter that says nothing of what it changed, and one change on the selected element: its edit, as before", async () => {
    const mute: AgentAdapter = {
      name: "mute",
      async run(_task, opts) {
        await writeWhole(join(opts.cwd, "src/Pair.tsx"), PAIR.replace("plain b", "plainer"));
        return { changedFiles: [], summary: "done" };
      },
    };
    const { last } = await run(mute);
    expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
  });

  it("of several changes none of which the agent names, none is undone", async () => {
    const mute: AgentAdapter = { name: "mute", run: async () => ({ changedFiles: [], summary: "done" }) };
    const twice = async () => {
      await saveSeen(lineAbove);
      await edit("src/Pair.tsx", (was) => was.replace("plain a", "their second save"));
    };
    const { last } = await run(during(mute, twice));
    expect(last).toMatchObject({ type: "done", files: [] });
    expect(await text()).toBe(`${SAVED}\n${PAIR.replace("plain a", "their second save")}`);
  });

  it("an agent that fails reports its own error", async () => {
    const failing: AgentAdapter = { name: "fake", run: async () => Promise.reject(new Error("boom")) };
    const { last } = await run(during(failing, lineAbove));
    expect(last).toMatchObject({ type: "error", reason: "agent-failed" });
    expect(last.type === "error" && last.message).toContain("boom");
  });
});

describe("on a busy machine the guard reads a change late, and the cases above still test what they say (#1738)", () => {
  // What a starved CPU does to the guard: its read of a reported change comes long after the
  // change. With a fixed sleep in the helpers, the agent's write then landed before the save was
  // read, and these cases failed (refused edits accepted, a split missing). `seen` waits for the read.
  const LATE_MS = 150;
  let soonSpy: MockInstance<Look> | undefined;
  beforeEach(() => {
    soonSpy = vi.spyOn(guardProto, "soon").mockImplementation(function (this: LandingGuard, w) {
      clearTimeout(w.settling);
      w.settling = setTimeout(() => guardProto.look.call(this, w, false), LATE_MS);
    });
  });
  afterEach(() => {
    soonSpy?.mockRestore();
  });
  const silent = { silent: true };

  it("an agent that cannot say what it writes, by the line it was told: still refused", async () => {
    const { last } = await run(during(new FakeAgent({ ...silent, locate: "line" }), lineAbove));
    await expectRefused(last);
    expect(await text()).toBe(`${SAVED}\n${PAIR}`);
  });

  it("an agent that cannot say what it writes, by the source: still accepted, with the other save split off", async () => {
    const { last, split } = await run(during(new FakeAgent(silent), lineAbove));
    expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
    expect(split?.before.get("src/Pair.tsx")).toBe(`${SAVED}\n${PAIR}`);
  });

  it("a rewrite from an earlier read: still refused, and the save is back", async () => {
    const { last } = await run(meanwhile({ ...silent, stale: true }, lineAbove));
    await expectRefused(last);
    expect(await text()).toBe(`${SAVED}\n${PAIR}`);
  });

  it("a save after the agent wrote: still not part of the edit", async () => {
    const { last, split } = await run(afterwards(new FakeAgent(), noteAtEnd));
    expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
    expect(split?.after.get("src/Pair.tsx")).not.toContain("a note at the end");
    expect(await text()).toContain("a note at the end");
  });

  it("two saves and an agent that names nothing: still two saves, and none is undone", async () => {
    const mute: AgentAdapter = { name: "mute", run: async () => ({ changedFiles: [], summary: "done" }) };
    const twice = async () => {
      await saveSeen(lineAbove);
      await edit("src/Pair.tsx", (was) => was.replace("plain a", "their second save"));
    };
    const { last } = await run(during(mute, twice));
    expect(last).toMatchObject({ type: "done", files: [] });
  });
});

describe("a file that changes between building the context and starting the agent", () => {
  it("fails before the agent starts, with nothing changed", async () => {
    let ran = false;
    const agent: AgentAdapter = { name: "fake", run: async () => ((ran = true), { changedFiles: [], summary: "" }) };
    const job = runEdit({
      root: dir,
      selection: LEDE,
      prompt: "make this text red",
      agent,
      buildContext: async ({ target }) => {
        const shown = (await text()).split("\n").slice(5, 12).join("\n");
        await lineAbove();
        return { target, surroundingSource: shown, surroundingStartLine: 6 };
      },
    });
    expect(await job.result).toMatchObject({ type: "error", reason: "context-failed", message: FILE_CHANGED_AT_START_MESSAGE });
    expect(ran).toBe(false);
  });
});

describe("LandingGuard", () => {
  const context = (line: number, column: number) => ({ target: { file: "src/Pair.tsx", line, column } });
  const guards: LandingGuard[] = [];
  const guard = (line: number, column: number) => {
    const g = new LandingGuard(dir, [context(line, column)], 0);
    guards.push(g);
    return g;
  };
  afterEach(() => guards.splice(0).forEach((g) => g.stop()));

  it("a selection that is not an element cannot be held to anything: a change under the run refuses the edit", async () => {
    const g = guard(3, 1);
    await lineAbove();
    g.beforeWrite("src/Pair.tsx");
    await edit("src/Pair.tsx", (was) => was.replace("plain a", "changed"));
    expect((await g.verify(["src/Pair.tsx"])).refusal).toMatchObject({ why: "missed" });
  });

  it("a write announced with an absolute path, and one outside the project, are both handled", () => {
    const g = guard(9, 7);
    g.beforeWrite(file());
    g.beforeWrite("../elsewhere.txt");
    expect(g.announced("src/Pair.tsx")).toBe(true);
    expect(g.files).toEqual(["src/Pair.tsx"]);
  });

  it("an import added with the change to the element is the agent's to add", async () => {
    const g = guard(9, 7);
    await lineAbove();
    g.beforeWrite("src/Pair.tsx");
    await edit("src/Pair.tsx", (was) =>
      was
        .replace('import React from "react";', 'import React from "react";\nimport { Red } from "./Red";')
        .replace('<p className="lede">', '<p className="lede red">'),
    );
    expect(await g.verify(["src/Pair.tsx"])).toMatchObject({ split: { outside: [] } });
  });

  it("a line added next to the element is not a change to the element", async () => {
    const g = guard(9, 7);
    await lineAbove();
    g.beforeWrite("src/Pair.tsx");
    await edit("src/Pair.tsx", (was) => was.replace('      <p className="lede">', '      <h3>new</h3>\n      <p className="lede">'));
    expect((await g.verify(["src/Pair.tsx"])).refusal).toMatchObject({ why: "missed" });
  });

  it("an announced write that never comes does not make a later save the agent's", async () => {
    const g = guard(9, 7);
    g.beforeWrite("src/Pair.tsx"); // the tool then fails: nothing is written
    g.beforeWrite("src/Pair.tsx");
    await edit("src/Pair.tsx", (was) => was.replace('<p className="lede">', '<p className="lede red">'));
    expect(await g.verify(["src/Pair.tsx"])).toEqual({});
  });

  it("restore removes a file the agent created", async () => {
    const g = guard(9, 7);
    g.beforeWrite("src/new.css");
    await writeFile(file("src/new.css"), "a{}");
    const put = await g.restore();
    expect(put).toMatchObject({ restored: ["src/Pair.tsx", "src/new.css"].sort(), failed: [], kept: [] });
    // Loss-proof (#1761): what it held is copied before it is removed.
    expect(put.backups).toMatchObject([{ file: "src/new.css" }]);
    expect(await readFile(join(dir, put.backups[0]!.copy), "utf8")).toBe("a{}");
    await expect(text("src/new.css")).rejects.toThrow();
  });

  it("adds no noticeable time to an edit: start, one write and the check on a 3000-line file", async () => {
    const big = PAIR.replace("      <ul>", `${Array.from({ length: 3000 }, (_, i) => `      <p className="row">row ${i}</p>`).join("\n")}\n      <ul>`);
    await writeFile(file(), big);
    const started = performance.now();
    const g = guard(9, 7);
    g.beforeWrite("src/Pair.tsx");
    await edit("src/Pair.tsx", (was) => was.replace('<p className="lede">', '<p className="lede" data-x>'));
    expect(await g.verify(["src/Pair.tsx"])).toEqual({});
    // A generous bound for a loaded CI machine; it measures about 1 ms.
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("strayHunks: is the agent's change a change to the selected element itself", () => {
  const stray = (after: string, line: number, column: number) =>
    strayHunks(PAIR, after, "src/Pair.tsx", [elementAt(PAIR, "src/Pair.tsx", line, column)!]).length;

  it("its opening tag, its text and its children are its own", () => {
    expect(stray(PAIR.replace('<p className="lede">', '<p className="lede red">'), 9, 7)).toBe(0);
    expect(stray(PAIR.replace("plain b", "plainer"), 9, 7)).toBe(0);
    expect(stray(PAIR.replace("      <ul>", '      <ul className="list">'), 11, 7)).toBe(0);
    expect(stray(PAIR.replace("        <li>item</li>\n      </ul>", "        <li>item</li>\n        <li>third</li>\n      </ul>"), 11, 7)).toBe(0);
    expect(stray(PAIR.replace("<li>item</li>", "<li>changed</li>"), 11, 7)).toBe(0);
  });

  it("the opening tag of an element inside it is not, and neither is its parent's", () => {
    expect(stray(PAIR.replace("<li>item</li>", '<li className="x">item</li>'), 11, 7)).toBe(1);
    expect(stray(PAIR.replace("      <ul>", '      <ul className="list">'), 13, 9)).toBe(1);
  });

  it("a neighbour, a line next to it and another part of the file are not", () => {
    expect(stray(PAIR.replace("plain a", "x"), 9, 7)).toBe(1);
    expect(stray(PAIR.replace('      <p className="lede">', '      <i />\n      <p className="lede">'), 9, 7)).toBe(1);
    expect(stray(`${PAIR}// more\n`, 9, 7)).toBe(1);
    expect(stray(PAIR.replace('<p className="lede">plain b</p>', '<p className="lede">plain b</p><i />'), 9, 7)).toBe(1);
  });

  it("import lines are allowed next to a change", () => {
    expect(stray(PAIR.replace('import React from "react";', 'import React from "react";\nimport "./red.css";'), 9, 7)).toBe(0);
    expect(stray(PAIR.replace('import React from "react";', 'import React from "react";\nconst x = 1;'), 9, 7)).toBe(1);
  });
});

describe("lineHunks, elementAt, relocate", () => {
  it("lineHunks names the lines that differ", () => {
    const a = ["a", "b", "c", "d"];
    expect(lineHunks(a, a)).toEqual([]);
    expect(lineHunks(a, ["x", "a", "b", "c", "d"])).toEqual([{ a0: 0, a1: 0, b0: 0, b1: 1 }]);
    expect(lineHunks(a, ["a", "c", "d"])).toEqual([{ a0: 1, a1: 2, b0: 1, b1: 1 }]);
    expect(lineHunks(a, ["x", "a", "B", "c", "d", "e"])).toEqual([
      { a0: 0, a1: 0, b0: 0, b1: 1 },
      { a0: 1, a1: 2, b0: 2, b1: 3 },
      { a0: 4, a1: 4, b0: 5, b1: 6 },
    ]);
    expect(lineHunks([], ["a"])).toEqual([{ a0: 0, a1: 0, b0: 0, b1: 1 }]);
  });

  it("elementAt finds the element at a line and column, or the first on a line", () => {
    expect(elementAt(PAIR, "src/Pair.tsx", 9, 7)).toMatchObject({ line: 8, column: 6, endLine: 8, source: '<p className="lede">plain b</p>', nth: 0, of: 1 });
    expect(elementAt(PAIR, "src/Pair.tsx", 9)).toMatchObject({ source: '<p className="lede">plain b</p>' });
    expect(elementAt(PAIR, "src/Pair.tsx", 9, 8)).toBeUndefined();
    expect(elementAt(PAIR, "src/Pair.tsx", 13, 9)).toMatchObject({ nth: 1, of: 2 });
    expect(elementAt(PAIR, "src/Pair.tsx", 11, 7)).toMatchObject({ line: 10, endLine: 13 });
  });

  it("relocate finds the same element in a changed text, or nothing when it cannot be told", () => {
    const second = elementAt(PAIR, "src/Pair.tsx", 13, 9)!;
    expect(relocate(second, `\n\n${PAIR}`, "src/Pair.tsx")).toMatchObject({ line: 14, nth: 1 });
    expect(relocate(second, PAIR.replace("        <li>item</li>\n", ""), "src/Pair.tsx")).toBeUndefined();
    const lede = elementAt(PAIR, "src/Pair.tsx", 9, 7)!;
    expect(relocate(lede, PAIR.replace("plain b", "other"), "src/Pair.tsx")).toBeUndefined();
  });
});

describe("the FakeAgent finds its element like a real agent (locateShown)", () => {
  const shown = PAIR.split("\n").slice(5, 12).join("\n"); // lines 6..12

  it("stays on the told line when it still reads the same, or when it was shown nothing", () => {
    expect(locateShown(PAIR, 9, shown, 6)).toBe(9);
    expect(locateShown(`x\n${PAIR}`, 9, undefined)).toBe(9);
  });

  it("follows the element when lines were added or removed above it", () => {
    expect(locateShown(`x\ny\n${PAIR}`, 9, shown, 6)).toBe(11);
    expect(locateShown(PAIR.replace("// A pair of paragraphs.\n", ""), 9, shown, 6)).toBe(8);
  });

  it("tells identical lines apart by the lines around them", () => {
    const around = PAIR.split("\n").slice(9, 15).join("\n"); // lines 10..15
    expect(locateShown(`x\n${PAIR}`, 13, around, 10)).toBe(14);
    expect(locateShown(`x\n${PAIR}`, 12, around, 10)).toBe(13);
  });

  it("goes by the told line when the element's line is nowhere in the file", () => {
    expect(locateShown(PAIR.replace("plain b", "other"), 9, shown, 6)).toBe(9);
  });
});

describe("the edit prompt names the element by its source", () => {
  it("says what the selected line reads and to go by it when the file has changed", () => {
    const prompt = buildEditPrompt({
      prompt: "make this text red",
      context: { target: { file: "src/Pair.tsx", line: 9, column: 7 }, surroundingSource: PAIR.split("\n").slice(5, 12).join("\n"), surroundingStartLine: 6 },
    });
    expect(prompt).toContain('The selected element starts on line 9 with: <p className="lede">plain b</p>');
    expect(prompt).toContain("find the element by its source, not by its line number");
  });

  it("says nothing of it when the context has no source", () => {
    expect(buildEditPrompt({ prompt: "x", context: { target: { file: "src/Pair.tsx", line: 9 } } })).not.toContain("starts on line");
  });
});

describe("the Claude adapter says what it is about to write", () => {
  it("EditGuard announces a write it allows, before the tool runs, and not one it denies", () => {
    const told: string[] = [];
    const guard = new EditGuard({ cwd: dir, emit: () => {}, stopped: () => false, beforeWrite: (f) => told.push(f) });
    expect(guard.permit("Read", { file_path: file() }).behavior).toBe("allow");
    expect(told).toEqual([]);
    expect(guard.permit("Edit", { file_path: file(), old_string: "a", new_string: "b" }).behavior).toBe("allow");
    expect(told).toEqual(["src/Pair.tsx"]);
    expect(guard.permit("Write", { file_path: join(dir, "..", "outside.txt"), content: "" }).behavior).toBe("deny");
    expect(told).toEqual(["src/Pair.tsx"]);
  });

  it("a Claude-like run (announce, then write) on a moved element: the wrong landing is undone to what the agent wrote over", async () => {
    // What ClaudeAgent does with its EditGuard, without the SDK: the permission callback, then the tool's write.
    const claudeLike: AgentAdapter = {
      name: "claude",
      async run(task, opts) {
        const guard = new EditGuard({ cwd: opts.cwd, emit: opts.onEvent ?? (() => {}), stopped: () => false, beforeWrite: opts.beforeWrite });
        const abs = join(opts.cwd, task.context.target.file);
        guard.permit("Edit", { file_path: abs });
        const lines = (await readFile(abs, "utf8")).split("\n");
        lines[task.context.target.line - 1] = lines[task.context.target.line - 1]!.replace("<p ", "<p data-wrong ");
        await writeWhole(abs, lines.join("\n"));
        return { changedFiles: [...guard.changed], summary: "done", announced: true };
      },
    };
    const { last } = await run(during(claudeLike, lineAbove));
    await expectRefused(last);
    expect(await text()).toBe(`${SAVED}\n${PAIR}`);
  });
});

describe("#1780: an adapter that says what its agent will write: only that text is the agent's", () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const MINE = "// my line, saved from my editor";
  const SECOND = "// my second line";
  const theirs = `${MINE}\n${PAIR}`;
  const lede = (was: string) => was.replace('<p className="lede">', '<p className="lede red">');
  const hint = (was: string) => was.replace('<p className="hint">', '<p className="hint red">');
  const unclosed = (was: string) => was.replace('<p className="lede">plain b</p>', '<p className="lede red">plain b');
  const WAYS: Array<[string, boolean]> = [
    ["with what it will write", true],
    ["without it (unchanged rules)", false],
  ];
  /** `beforeWrite`, with what the write will leave when `content`. */
  const announce = (opts: RunOptions, abs: string, text: string, content: boolean) => (content ? opts.beforeWrite?.(abs, { text }) : opts.beforeWrite?.(abs));
  /** Writes `change` of the file in one step; then `after` (still in the run). */
  const oneStep = (change: (was: string) => string, content: boolean, after: () => Promise<void> = async () => {}): AgentAdapter => ({
    name: "fake",
    async run(_task, opts) {
      const abs = join(opts.cwd, "src/Pair.tsx");
      const next = change(await readFile(abs, "utf8"));
      announce(opts, abs, next, content);
      await writeWhole(abs, next);
      await after();
      return { changedFiles: ["src/Pair.tsx"], summary: "done", announced: true };
    },
  });

  for (const [way, content] of WAYS) {
    describe(way, () => {
      // QA of #1776, round 1: the agent leaves the file not parsing; the person saves later.
      for (const ms of [500, 2500]) {
        it(`an unclosed tag, then a save ${ms} ms later: the save is split off as the person's`, async () => {
          const save = async () => {
            await Promise.all([seen(), sleep(ms)]);
            await edit("src/Pair.tsx", (was) => `${MINE}\n${was}`);
          };
          const { last, split } = await run(oneStep(unclosed, content, save));
          expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
          expect(split?.after.get("src/Pair.tsx")).toBe(unclosed(PAIR));
          expect(await text()).toBe(`${MINE}\n${unclosed(PAIR)}`);
        });
      }

      // QA rounds 2-3: a second save right after the agent's write, once the guard has read the write.
      for (const ms of [5, 20]) {
        it(`a wrong landing, then a second save ${ms} ms later: refused, and the second line stays`, async () => {
          const later = async () => {
            await Promise.all([seen(), sleep(ms)]);
            await edit("src/Pair.tsx", (was) => `${SECOND}\n${was}`);
          };
          const { last } = await run(during(oneStep(hint, content, later), lineAbove));
          await expectRefused(last);
          expect(await text()).toBe(`${SECOND}\n${SAVED}\n${PAIR}`);
        });
      }

      it("a save in the same instant as the agent's wrong write (0-1 ms, one text to Inspa): never undone over the person's line", async () => {
        const sameInstant: AgentAdapter = {
          name: "fake",
          async run(_task, opts) {
            const abs = join(opts.cwd, "src/Pair.tsx");
            const next = hint(readFileSync(abs, "utf8"));
            announce(opts, abs, next, content);
            writeFileSync(abs, next);
            writeFileSync(abs, `${SECOND}\n${readFileSync(abs, "utf8")}`);
            return { changedFiles: ["src/Pair.tsx"], summary: "done", announced: true };
          },
        };
        const { last } = await run(during(sameInstant, lineAbove));
        const message = last.type === "error" ? last.message : "";
        if (content) {
          // The agent's exact text never showed: the folded text is not its own. Nothing is written back.
          expect(message).toContain(UNSURE);
          expect(await text()).toBe(`${SECOND}\n${hint(`${SAVED}\n${PAIR}`)}`);
        } else {
          // Unchanged: taken for the agent's and undone; the copy has the line, and the message names it first.
          await expectRefused(last);
          const copy = /^[^.]+\. Your file as it was is saved at (\S+?)\. /.exec(message)?.[1];
          expect(await readFile(join(dir, copy!), "utf8")).toContain(SECOND);
        }
      });

      it("the person's line lands directly below the agent's line in the same instant: the line is never only in a copy", async () => {
        const below: AgentAdapter = {
          name: "fake",
          async run(_task, opts) {
            const abs = join(opts.cwd, "src/Pair.tsx");
            const next = readFileSync(abs, "utf8").replace('<p className="hint">plain a</p>', '<p className="hint red">plain a</p>');
            announce(opts, abs, next, content);
            writeFileSync(abs, next);
            writeFileSync(
              abs,
              readFileSync(abs, "utf8").replace('<p className="hint red">plain a</p>\n', `<p className="hint red">plain a</p>\n      ${SECOND}\n`),
            );
            return { changedFiles: ["src/Pair.tsx"], summary: "done", announced: true };
          },
        };
        const { last } = await run(during(below, lineAbove));
        expect(last.type).toBe("error");
        if (content) expect(await text()).toContain(SECOND);
        else {
          await expectRefused(last);
          expect(await text()).toBe(`${SAVED}\n${PAIR}`);
        }
      });

      it("a two-step write read half-way, then a save later in the run: the correct edit is accepted when the adapter said what it writes", async () => {
        const halfway: AgentAdapter = {
          name: "fake",
          async run(_task, opts) {
            const abs = join(opts.cwd, "src/Pair.tsx");
            const next = lede(await readFile(abs, "utf8"));
            announce(opts, abs, next, content);
            const since = reads.length;
            const fh = await open(abs, "w");
            try {
              await readAgain(since); // the guard reads the empty file
              await fh.writeFile(next, "utf8");
            } finally {
              await fh.close();
            }
            await seen();
            await edit("src/Pair.tsx", (was) => `${was}// a note at the end\n`); // the person, later
            return { changedFiles: ["src/Pair.tsx"], summary: "done", announced: true };
          },
        };
        const { last, split } = await run(halfway);
        if (content) {
          // QA's over-refusal is gone: the agent's text is known exactly, so the later save is plainly the person's.
          expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
          expect(split?.after.get("src/Pair.tsx")).toBe(lede(PAIR));
        } else {
          expect(last.type === "error" && last.message).toContain(UNSURE);
        }
        expect(await text()).toBe(`${lede(PAIR)}// a note at the end\n`);
      });

      it("QA round 4: the agent empties the file, the person saves by rename, the agent writes the file again: the person's save is never the agent's", async () => {
        const reopens: AgentAdapter = {
          name: "fake",
          async run(_task, opts) {
            const abs = join(opts.cwd, "src/Pair.tsx");
            const next = lede(await readFile(abs, "utf8"));
            announce(opts, abs, next, content);
            const since = reads.length;
            await writeFile(abs, "");
            await readAgain(since);
            await writeWhole(abs, theirs);
            await seen();
            await writeFile(abs, next);
            return { changedFiles: ["src/Pair.tsx"], summary: "done", announced: true };
          },
        };
        const { last, split } = await run(reopens);
        expect(split).toBeUndefined();
        expect(last.type).toBe("error");
        if (content) {
          // The agent's exact text is its own, the person's save before it someone else's: the agent took the save out, so refused and put back.
          await expectRefused(last);
          expect(await text()).toBe(theirs);
        } else {
          expect(last.type === "error" && last.message).toContain(UNSURE);
          expect((await saved()).get("src/Pair.tsx")).toContain(theirs);
        }
      });
    });
  }

  it("CRLF and the final newline: an editor's newline handling does not make the agent's own text someone else's", async () => {
    for (const [onDisk, told] of [
      [(t: string) => t.replace(/\n/g, "\r\n"), (t: string) => t],
      [(t: string) => t.replace(/\n$/, ""), (t: string) => t],
      [(t: string) => `${t}\n\n`, (t: string) => t],
    ] as const) {
      await writeFile(file(), PAIR);
      const agent: AgentAdapter = {
        name: "fake",
        async run(_task, opts) {
          const abs = join(opts.cwd, "src/Pair.tsx");
          const next = lede(await readFile(abs, "utf8"));
          opts.beforeWrite?.(abs, { text: told(next) });
          await writeWhole(abs, onDisk(next));
          await seen();
          await edit("src/Pair.tsx", (was) => `${was}// later\n`);
          return { changedFiles: ["src/Pair.tsx"], summary: "done", announced: true };
        },
      };
      const { last, split } = await run(agent);
      expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
      expect(split?.after.get("src/Pair.tsx")).toBe(onDisk(lede(PAIR)));
    }
  });

  it("an expectation worked out from a text the file no longer holds is dropped: the old rules apply", async () => {
    const g = new LandingGuard(dir, [{ target: { file: "src/Pair.tsx", line: 9, column: 7 } }], 0);
    await lineAbove(); // the file changed after the adapter read it
    g.beforeWrite("src/Pair.tsx", { text: lede(PAIR), base: PAIR });
    await edit("src/Pair.tsx", lede);
    // Without the (dropped) expectation the write is the agent's as before.
    expect((await g.verify(["src/Pair.tsx"])).refusal).toBeUndefined();
  });

  it("a hash instead of the text", async () => {
    const { createHash } = await import("node:crypto");
    const next = lede(PAIR);
    const hash = createHash("sha256").update(exactText(next), "utf8").digest("hex");
    const agent: AgentAdapter = {
      name: "fake",
      async run(_task, opts) {
        const abs = join(opts.cwd, "src/Pair.tsx");
        opts.beforeWrite?.(abs, { hash });
        writeFileSync(abs, next);
        writeFileSync(abs, `${SECOND}\n${readFileSync(abs, "utf8")}`); // same instant: not the hashed text
        return { changedFiles: ["src/Pair.tsx"], summary: "done", announced: true };
      },
    };
    const { last } = await run(agent);
    expect(last.type === "error" && last.message).toContain(UNSURE);
  });

  describe("the Claude adapter (EditGuard) says what an Edit, a MultiEdit or a Write will leave", () => {
    interface Call {
      /** Runs after the permission callback and before the tool's write (a person saving then). */
      between?: () => Promise<void>;
      /** A PostToolUse hook: rewrites the file after the tool, before the tool call's result comes back (a formatter). */
      hook?: (was: string) => string;
      /** Runs after the tool call's result came back (a person saving then). */
      after?: () => Promise<void>;
      /** The stream shows no tool_use block for the call, so its end cannot be told (#1780: the rules without an expectation). */
      unseen?: boolean;
      /** Runs after the tool's write (and its hook), before the tool call's result comes back: a person saving inside the hook window. */
      inWindow?: () => Promise<void>;
      /** The tool call's result never comes back (the window closes only on time or at the end of the run). */
      noResult?: boolean;
    }
    /**
     * What a Claude run does with its EditGuard, without the SDK: the stream's `tool_use` block, the
     * permission callback, the tool's write, its PostToolUse hook, then the stream's `tool_result`.
     */
    const claudeLike = (
      tool: "Edit" | "MultiEdit" | "Write",
      input: (abs: string, was: string) => Record<string, unknown>,
      apply: (was: string) => string,
      call: Call | (() => Promise<void>) = {},
    ): AgentAdapter => ({
      name: "claude",
      async run(_task, opts) {
        const c: Call = typeof call === "function" ? { between: call } : call;
        const guard = new EditGuard({
          cwd: opts.cwd,
          emit: opts.onEvent ?? (() => {}),
          stopped: () => false,
          beforeWrite: opts.beforeWrite,
          afterWrite: opts.afterWrite,
        });
        const abs = join(opts.cwd, "src/Pair.tsx");
        const args = { file_path: abs, ...input(abs, await readFile(abs, "utf8")) };
        if (!c.unseen) guard.see({ type: "assistant", message: { content: [{ type: "tool_use", id: "toolu_1", name: tool, input: args }] } });
        guard.permit(tool, args);
        await c.between?.();
        // The tool applies its change to the file as it is when it runs.
        await writeWhole(abs, apply(await readFile(abs, "utf8")));
        if (c.hook) {
          await seen(); // the hook starts a process: the guard reads the tool's write first
          await writeWhole(abs, c.hook(await readFile(abs, "utf8")));
          await seen();
        }
        await c.inWindow?.();
        if (!c.noResult) guard.see({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_1" }] } });
        await c.after?.();
        return { changedFiles: [...guard.changed], summary: "done", announced: true };
      },
    });
    /** What a formatter hook does: reflows the file (here, a trailing comment and double quotes kept). */
    const format = (was: string) => was.replace("export function Pair() {", "export function Pair () {");
    const editLede = (): Record<string, unknown> => ({ old_string: '<p className="lede">', new_string: '<p className="lede red">' });

    it("Edit, and a save later in the run: the edit is the agent's, the save is split off", async () => {
      const later = async () => {};
      const agent = afterwards(claudeLike("Edit", editLede, lede, later), noteAtEnd);
      const { last, split } = await run(agent);
      expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
      expect(split?.after.get("src/Pair.tsx")).toBe(lede(PAIR));
    });

    it("Edit, with the file changed between the adapter's read and the write: the agent's text is not what it said, so refused and nothing written back", async () => {
      const { last } = await run(claudeLike("Edit", editLede, lede, () => edit("src/Pair.tsx", (was) => `${MINE}\n${was}`)));
      expect(last.type === "error" && last.message).toContain(UNSURE);
      expect(await text()).toBe(lede(theirs)); // the person's line and the agent's change, both as they are
    });

    it("MultiEdit: both edits are the agent's write", async () => {
      const input = () => ({ edits: [editLede(), { old_string: "plain c", new_string: "plain C" }] });
      const both = (was: string) => lede(was).replace("plain c", "plain C");
      const { last, split } = await run(afterwards(claudeLike("MultiEdit", input, both), noteAtEnd));
      expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
      expect(split?.after.get("src/Pair.tsx")).toBe(both(PAIR));
    });

    it("Write: its content is the agent's write", async () => {
      const { last, split } = await run(
        afterwards(
          claudeLike("Write", (_abs, was) => ({ content: lede(was) }), lede),
          noteAtEnd,
        ),
      );
      expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
      expect(split?.after.get("src/Pair.tsx")).toBe(lede(PAIR));
    });

    describe("a project's PostToolUse hook (a formatter) rewrites the file after the tool: that is the agent's tool call too", () => {
      for (const [tool, input] of [
        ["Write", (_abs: string, was: string) => ({ content: lede(was) })],
        ["Edit", editLede],
      ] as const) {
        it(`${tool}, then the formatter: accepted, the formatted text is the agent's`, async () => {
          const { last, split } = await run(claudeLike(tool, input, lede, { hook: format }));
          expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
          expect(split).toBeUndefined();
          expect(await text()).toBe(format(lede(PAIR)));
        });

        it(`${tool}, the formatter, then the person saves after the tool call: the save is theirs, split off`, async () => {
          const { last, split } = await run(claudeLike(tool, input, lede, { hook: format, after: noteAtEnd }));
          expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
          expect(split?.after.get("src/Pair.tsx")).toBe(format(lede(PAIR)));
          expect(await text()).toBe(`${format(lede(PAIR))}// a note at the end\n`);
        });
      }

      it("Write, with the person saving during the tool call before the agent's write: the save is theirs; the agent wrote over it, so refused and their save is back", async () => {
        const { last } = await run(
          claudeLike(
            "Write",
            (_abs, was) => ({ content: lede(was) }),
            () => lede(PAIR),
            { between: () => saveSeen(() => edit("src/Pair.tsx", (was) => `${MINE}\n${was}`)), hook: format },
          ),
        );
        await expectRefused(last);
        expect(await text()).toBe(theirs);
      });

      it("Edit, with the person saving during the tool call before the agent's write: the save is never the agent's (refused, nothing written back)", async () => {
        const { last } = await run(
          claudeLike("Edit", editLede, lede, { between: () => saveSeen(() => edit("src/Pair.tsx", (was) => `${MINE}\n${was}`)), hook: format }),
        );
        expect(last.type === "error" && last.message).toContain(UNSURE);
        expect(await text()).toBe(format(lede(theirs)));
      });

      // QA of #1794: inside the hook window only a formatter's rewrite of the agent's text is the agent's.
      const addLine = (ms: number) => async () => {
        await Promise.all([seen(), new Promise((r) => setTimeout(r, ms))]);
        await edit("src/Pair.tsx", (was) => `${MINE}\n${was}`);
        await seen();
      };
      const write = (_abs: string, was: string) => ({ content: lede(was) });

      it("QA: the person adds a line 50 ms after the agent's write, before the tool call ends: theirs, split off, not the agent's step", async () => {
        const { last, split } = await run(claudeLike("Write", write, lede, { inWindow: addLine(50) }));
        expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
        expect(split?.after.get("src/Pair.tsx")).toBe(lede(PAIR));
        expect(await text()).toBe(`${MINE}\n${lede(PAIR)}`);
      });

      it("QA: the formatter rewrites, then the person adds a line before the tool call ends: the formatter's text is the agent's, the line is theirs", async () => {
        const { last, split } = await run(claudeLike("Edit", editLede, lede, { hook: format, inWindow: addLine(50) }));
        expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
        expect(split?.after.get("src/Pair.tsx")).toBe(format(lede(PAIR)));
      });

      it("QA: no tool result ever comes back, and the person adds a line 3 s later: theirs", async () => {
        const { last, split } = await run(claudeLike("Write", write, lede, { noResult: true, inWindow: addLine(3000) }));
        expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
        expect(split?.after.get("src/Pair.tsx")).toBe(lede(PAIR));
      });

      for (const [what, extra, theirsEdit] of [
        [
          "parentheses that change the grouping: (1 + 2) * 3 becomes 1 + 2 * 3",
          "export const n = (1 + 2) * 3;\n",
          (was: string) => was.replace("(1 + 2) * 3", "1 + 2 * 3"),
        ],
        [
          "a space inside a template literal: `note ${n} wide` becomes `note ${n}wide`",
          "export const c = `note ${n} wide`;\n",
          (was: string) => was.replace("${n} wide", "${n}wide"),
        ],
      ] as const) {
        it(`QA of #1794: inside the hook window, ${what}: the person's, split off`, async () => {
          const withExtra = (was: string) => `${lede(was)}${extra}`;
          const change = async () => {
            await seen();
            await edit("src/Pair.tsx", theirsEdit);
            await seen();
          };
          const { last, split } = await run(claudeLike("Write", (_abs, was) => ({ content: withExtra(was) }), withExtra, { inWindow: change }));
          expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
          expect(split?.after.get("src/Pair.tsx")).toBe(withExtra(PAIR));
        });
      }

      it("the window closes HOOK_WINDOW_MS after the agent's text was seen: even a formatter-like rewrite after that is someone else's", async () => {
        const late = async () => {
          await seen();
          const real = Date.now.bind(Date);
          const clock = vi.spyOn(Date, "now").mockImplementation(() => real() + HOOK_WINDOW_MS + 1000);
          try {
            await writeWhole(file(), format(await text()));
            await seen();
          } finally {
            clock.mockRestore();
          }
        };
        const { last, split } = await run(claudeLike("Write", write, lede, { noResult: true, inWindow: late }));
        expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
        expect(split?.after.get("src/Pair.tsx")).toBe(lede(PAIR));
      });

      it("Prettier-style rewrites are the agent's: quote style, line wrapping, semicolons, parentheses (trailing commas: see formatShape)", async () => {
        const prettier = (was: string) =>
          was
            .replace('import React from "react";', "import React from 'react'")
            .replace('<p className="lede red">plain b</p>', '<p\n        className="lede red"\n      >\n        plain b\n      </p>')
            .replace("  return (\n    <section>", "  return ((\n    <section>")
            .replace("    </section>\n  );", "    </section>\n  ));");
        const { last, split } = await run(claudeLike("Write", write, lede, { hook: prettier, after: noteAtEnd }));
        expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
        expect(split?.after.get("src/Pair.tsx")).toBe(prettier(lede(PAIR)));
      });

      it("imports put in another order are not a formatter's output here: that rewrite is split off as someone else's, never refused", async () => {
        const two = (was: string) => lede(was).replace('import React from "react";', 'import React from "react";\nimport { a } from "./a";');
        const sorted = (was: string) =>
          was.replace('import React from "react";\nimport { a } from "./a";', 'import { a } from "./a";\nimport React from "react";');
        const { last, split } = await run(claudeLike("Write", (_abs, was) => ({ content: two(was) }), two, { hook: sorted }));
        expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
        expect(split?.after.get("src/Pair.tsx")).toBe(two(PAIR));
        expect(await text()).toBe(sorted(two(PAIR)));
      });

      it("formatShape: the same for a formatter's changes, different for anything else", () => {
        const f = "src/Pair.tsx";
        const a = 'const x = ["a", 1.0, (y)];\nconst e = <p className="q">hi there</p>;';
        const same = (b: string, c: string) => expect(formatShape(b, f)).toBe(formatShape(c, f));
        const differ = (b: string, c: string) => expect(formatShape(b, f)).not.toBe(formatShape(c, f));
        same("const x = ['a', 1, y,]\nconst e = <p\n  className='q'\n>\n  hi\n  there\n</p>", a);
        differ(a.replace("hi", "ho"), a);
        // A comment is content: adding one is not a formatter's change; its spacing is.
        differ(`// a comment\n${a}`, a);
        same(`//   a   comment\n${a}`, `// a comment\n  ${a}`);
        differ(`const z = 1;\n${a}`, a);
        // QA of #1794: parentheses that change the grouping, and text inside a template.
        differ("const n = (1 + 2) * 3;", "const n = 1 + 2 * 3;");
        same("const n = (1 + 2) * 3;", "const n = ((1 + 2)) * 3");
        same("const n = (a);", "const n = a;");
        differ("const c = `note ${n} wide`;", "const c = `note ${n}wide`;");
        same("const c = `note ${n} wide`;", "const c = `note ${ n } wide`");
        // let and const, and JSX text by JSX's own rules (a space inside a line counts, a line break between words does not).
        differ("let v = 1;", "const v = 1;");
        differ("const e = <p>hi  there</p>;", "const e = <p>hi there</p>;");
        same("const e = <p>\n  hi\n  there\n</p>;", "const e = <p>hi there</p>;");
        // A text that does not parse is never a formatter's output.
        expect(formatShape("const e = <p>hi", f)).toBeUndefined();
      });

      it("a tool call whose end the adapter cannot tell (no tool_use seen): the rules without an expectation, so the formatter's text is split off, never refused", async () => {
        const { last, split } = await run(claudeLike("Write", (_abs, was) => ({ content: lede(was) }), lede, { hook: format, unseen: true }));
        expect(last).toMatchObject({ type: "done", files: ["src/Pair.tsx"] });
        expect(split?.after.get("src/Pair.tsx")).toBe(lede(PAIR));
      });
    });
  });
});
