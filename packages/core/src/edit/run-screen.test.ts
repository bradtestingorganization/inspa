// Screen runs (#1138, SR-2): on the react-router fixture (SR-7), a prompt aimed at the Projects screen edits only its
// page. The run's first event (context) names the scoped files, and NEEDS_WIDER_SEARCH still escalates.
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { EditEventSchema } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent, runEdit, type EditEvent, type EditJob } from "../index.js";
import { FAKE_WIDER_HINT } from "../agent/fake.js";
import { screenScope } from "../screen-scope.js";

const FIXTURE = fileURLToPath(new URL("../../../../e2e/fixtures/react-router-app", import.meta.url));
let dir: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString();

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "inspa-run-screen-"));
  await cp(FIXTURE, dir, { recursive: true, filter: (src) => !src.includes("node_modules") });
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
const changed = () =>
  git("status", "--porcelain")
    .split("\n")
    .filter(Boolean)
    .map((l) => l.slice(3))
    .sort();

describe("runEdit, screen run", () => {
  it("edits only the screen's page, and its first event names the scoped files", async () => {
    const screen = screenScope(dir, { route: "/projects" })!;
    const selection = { src: `${screen.page.file}:${screen.page.line}` };
    const events = await collect(runEdit({ root: dir, selection, prompt: "Overdue rows louder", agent: new FakeAgent(), screen }));
    // After `started`, the run's first event names the scoped files (the contract with the editor, SR-3).
    expect(events.slice(0, 2).map((e) => e.type)).toEqual(["started", "context"]);
    const context = events.find((e) => e.type === "context");
    expect(context).toMatchObject({ scope: ["src/screens/ProjectsPage.tsx"] });
    expect(context && "summary" in context && context.summary).toContain("screen /projects: src/screens/ProjectsPage.tsx");
    expect(EditEventSchema.parse(context)).toMatchObject({ scope: ["src/screens/ProjectsPage.tsx"] });
    expect(events.at(-1)).toMatchObject({ type: "done", files: ["src/screens/ProjectsPage.tsx"], timing: { mode: "scoped" } });
    expect(changed()).toEqual(["src/screens/ProjectsPage.tsx"]);
  });

  it("still escalates on NEEDS_WIDER_SEARCH", async () => {
    const screen = screenScope(dir, { route: "/projects" })!;
    const selection = { src: `${screen.page.file}:${screen.page.line}` };
    const events = await collect(runEdit({ root: dir, selection, prompt: `louder ${FAKE_WIDER_HINT}`, agent: new FakeAgent(), screen }));
    const done = events.at(-1);
    expect(done, JSON.stringify(done)).toMatchObject({ type: "done", timing: { mode: "open" } });
    expect(done && "summary" in done && done.summary).toContain("Needed a wider search");
  });
});
