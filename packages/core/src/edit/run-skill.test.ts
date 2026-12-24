// CM-3b: a skill picked in the composer reaches the agent as its instructions, whoever's folder it is in.
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { runEdit, type AgentAdapter, type EditTask } from "../index.js";

const FIXTURE = fileURLToPath(new URL("../../test/fixtures/basic", import.meta.url));
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "inspa-run-skill-"));
  await cp(FIXTURE, dir, { recursive: true });
  await mkdir(join(dir, "inspa/extensions/voice"), { recursive: true });
  await writeFile(join(dir, "inspa/extensions/voice/SKILL.md"), "---\nname: voice\ndescription: How we write\n---\nPlain words.\n");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
});
afterEach(() => rm(dir, { recursive: true, force: true }));

async function taskOf(prompt: string, extra: { sandbox?: "guest" } = {}): Promise<EditTask | undefined> {
  let got: EditTask | undefined;
  const agent: AgentAdapter = {
    name: "scripted",
    async run(task) {
      got = task;
      return { changedFiles: [], summary: "nothing to do" };
    },
  };
  for await (const _ of runEdit({ root: dir, selection: { src: "src/App.tsx:7:7", component: "App" }, prompt, agent, ...extra })) void _;
  return got;
}

it("a team skill's instructions are on the run's task; a request without one has none", async () => {
  expect((await taskOf('Use the "voice" skill: shorten this'))?.skill).toEqual({ name: "voice", dir: "inspa/extensions/voice", text: "Plain words." });
  const plain = await taskOf("shorten this");
  expect(plain?.prompt).toContain("shorten this");
  expect(plain?.skill).toBeUndefined();
});

it("a guest's run is not given one", async () => {
  const task = await taskOf('Use the "voice" skill: shorten this', { sandbox: "guest" });
  expect(task).toBeDefined();
  expect(task?.skill).toBeUndefined();
});
