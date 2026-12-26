// Open runs (#1133): a prompt with nothing selected. runEdit streams the agent's plan before it edits, and the edit
// writes only the plan's files.
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DRAWN_HEAD, EditEventSchema } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent, runEdit, type AgentAdapter, type EditEvent, type EditJob } from "../index.js";
import { FAKE_OPEN_LINE } from "@inspa/agents";

const FIXTURE = fileURLToPath(new URL("../../test/fixtures/basic", import.meta.url));
let dir: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString();
/** The run's anchor: an open run has no selection, so the caller anchors it on the app's entry. */
const anchor = { src: "src/App.tsx:1" };
const openRun = {
  screens: [
    { route: "/", file: "src/App.tsx", name: "Home" },
    { route: "/buttons", file: "src/Button.tsx", name: "Buttons" },
  ],
  visible: ["/", "/buttons"],
  focus: "/",
  shell: ["src/App.tsx"],
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "inspa-run-open-"));
  await cp(FIXTURE, dir, { recursive: true });
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function collect(job: EditJob): Promise<EditEvent[]> {
  const events: EditEvent[] = [];
  for await (const e of job) events.push(e);
  return events;
}

describe("runEdit, open run", () => {
  it("a request about the drawing in it gives a new drawing and changes no file", async () => {
    const prompt = `Change this drawing\n\n${DRAWN_HEAD}\n- Sign in (frame, 300 × 400 at 0, 0) [l1]`;
    const events = await collect(runEdit({ root: dir, selection: anchor, prompt, agent: new FakeAgent(), openRun }));
    const drawn = events.find((e) => e.type === "drawing");
    expect(EditEventSchema.parse(drawn)).toMatchObject({ drawing: { change: [{ id: "l1" }], add: [{ in: "l1" }] } });
    expect(events.some((e) => e.type === "plan")).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: "done", files: [], summary: "Made a new drawing next to yours: New words." });
    expect(git("status", "--porcelain")).toBe("");
  });

  it("streams the plan before the agent edits, then changes only the planned file", async () => {
    const events = await collect(runEdit({ root: dir, selection: anchor, prompt: "make the buttons rounder", agent: new FakeAgent(), openRun }));
    const types = events.map((e) => e.type);
    const plan = events.find((e) => e.type === "plan");
    expect(plan).toEqual({
      type: "plan",
      jobId: expect.any(String),
      screens: ["/buttons"],
      items: [{ file: "src/Button.tsx", screen: "/buttons", why: "the Buttons screen" }],
    });
    expect(EditEventSchema.safeParse(plan).success).toBe(true);
    const firstWrite = events.findIndex((e) => e.type === "agent-output" && e.event.type === "file-changed");
    expect(types.indexOf("plan")).toBeGreaterThan(-1);
    expect(types.indexOf("plan")).toBeLessThan(firstWrite);
    const done = events.at(-1);
    expect(done?.type, JSON.stringify(done)).toBe("done");
    if (done?.type !== "done") return;
    expect(done.files).toEqual(["src/Button.tsx"]);
    expect(await readFile(join(dir, "src/Button.tsx"), "utf8")).toContain(`${FAKE_OPEN_LINE}make the buttons rounder`);
    expect(await readFile(join(dir, "src/App.tsx"), "utf8")).not.toContain(FAKE_OPEN_LINE);
  });

  it("#1582: awaits onOpenPlan with the plan before the agent writes, and goes on when the hook throws", async () => {
    const seen: Array<{ items: unknown; untouched: boolean }> = [];
    let released = false;
    const events = await collect(
      runEdit({
        root: dir,
        selection: anchor,
        prompt: "make the buttons rounder",
        agent: new FakeAgent(),
        openRun,
        onOpenPlan: async (plan) => {
          seen.push({ items: plan.items, untouched: !(await readFile(join(dir, "src/Button.tsx"), "utf8")).includes(FAKE_OPEN_LINE) });
          await new Promise((r) => setTimeout(r, 50));
          released = true;
        },
      }),
    );
    expect(seen).toEqual([{ items: [{ file: "src/Button.tsx", screen: "/buttons", why: "the Buttons screen" }], untouched: true }]);
    expect(released).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: "done", files: ["src/Button.tsx"] });

    const failing = await collect(
      runEdit({
        root: dir,
        selection: anchor,
        prompt: "make the buttons bigger",
        agent: new FakeAgent(),
        openRun,
        onOpenPlan: () => {
          throw new Error("no shot");
        },
      }),
    );
    expect(failing.at(-1)).toMatchObject({ type: "done", files: ["src/Button.tsx"] });
  });

  it("plans the shared shell for a change to every screen", async () => {
    const events = await collect(runEdit({ root: dir, selection: anchor, prompt: "add a footer to every screen", agent: new FakeAgent(), openRun }));
    expect(events.find((e) => e.type === "plan")).toMatchObject({ screens: ["*"], items: [{ file: "src/App.tsx", screen: "*" }] });
    const done = events.at(-1);
    expect(done?.type === "done" && done.files).toEqual(["src/App.tsx"]);
  });

  it("fails with nothing changed for an agent that cannot plan an open run", async () => {
    const agent: AgentAdapter = { name: "plain", run: async () => ({ changedFiles: [], summary: "" }) };
    const events = await collect(runEdit({ root: dir, selection: anchor, prompt: "x", agent, openRun }));
    const last = events.at(-1);
    expect(last).toMatchObject({ type: "error", reason: "invalid-request", files: [] });
  });
});
