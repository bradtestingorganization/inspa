/**
 * Credit on every step (#141): each step says who asked (the host's git `user.name`) and which agent made it.
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent } from "../agent/fake.js";
import { runEdit } from "../edit/run.js";
import { applyStep, checkpoint, createSession, creditStepsTo, dropStep, hostPerson, loadSession, revertSteps, stepAuthor } from "./session.js";

const FIXTURE = fileURLToPath(new URL("../../test/fixtures/basic", import.meta.url));

let root: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "inspa-credit-"));
  cpSync(FIXTURE, root, { recursive: true });
  writeFileSync(join(root, ".gitignore"), ".inspa/\n");
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Bea Host");
  git("config", "user.email", "bea@example.com");
  git("config", "commit.gpgsign", "false");
  git("add", ".");
  git("commit", "-q", "-m", "init");
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Run `fn` with git seeing no global or system config, so only the repo's own `user.name` counts. */
async function withoutGlobalGit<T>(fn: () => Promise<T>): Promise<T> {
  const saved = { global: process.env.GIT_CONFIG_GLOBAL, nosystem: process.env.GIT_CONFIG_NOSYSTEM };
  process.env.GIT_CONFIG_GLOBAL = join(root, "no-global-gitconfig");
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  try {
    return await fn();
  } finally {
    if (saved.global === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = saved.global;
    if (saved.nosystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
    else process.env.GIT_CONFIG_NOSYSTEM = saved.nosystem;
  }
}

describe("credit on every step (#141)", () => {
  it("a fake-agent edit records the agent, its model and the person", async () => {
    const s = await createSession(root, { name: "Credit" });
    const job = runEdit({ root, selection: { src: "src/App.tsx:7:7", component: "App" }, prompt: "make it pop", agent: new FakeAgent({ model: "haiku" }) });
    for await (const _ of job) void _;
    const done = await job.result;
    expect(done.type).toBe("done");
    if (done.type !== "done") return;
    expect(done.author?.agent).toBe("fake");

    const cp = await checkpoint(s, {
      kind: "prompt",
      prompt: "make it pop",
      model: "haiku",
      author: done.author!,
      ...(done.usage ? { usage: done.usage } : {}),
    });
    expect(cp.author?.agent).toBe("fake");
    expect(cp.author?.person).toBe("Bea Host");
    // The fake agent reports its own model, which wins over the one it was asked for.
    expect(cp.author?.model).toBe(done.usage?.model ?? "haiku");

    // Saved with the step: a reload reads it back.
    const again = await loadSession(root, s.id);
    expect(again.checkpoints[1]!.author).toEqual(cp.author);
  });

  it("a direct write records the person and no agent", async () => {
    const s = await createSession(root, { name: "Credit" });
    writeFileSync(join(root, "src/App.tsx"), readFileSync(join(root, "src/App.tsx"), "utf8") + "\n// padding 16px\n");
    const cp = await checkpoint(s, { kind: "inspector", prompt: "padding 16px", direct: true });
    expect(cp.author).toEqual({ person: "Bea Host" });
    expect(cp.author).not.toHaveProperty("agent");
    expect(stepAuthor(cp)).toEqual({ person: "Bea Host" });
  });

  it("#198: steps recorded inside creditStepsTo name the guest, never the host; the host's own hand edits keep the host", async () => {
    const s = await createSession(root, { name: "Credit" });
    const file = join(root, "src/App.tsx");
    const was = readFileSync(file, "utf8");
    const [manual, direct] = await creditStepsTo({ person: "Maya Guest" }, async () => {
      writeFileSync(file, was + "\n// the host's hand edit\n");
      const m = await checkpoint(s, { kind: "manual", summary: "Edits made outside Inspa" });
      writeFileSync(file, was + "\n// the host's hand edit\n// the guest's text edit\n");
      // Inside a further async hop, as an edit route records it.
      const d = await new Promise<Awaited<ReturnType<typeof checkpoint>>>((resolve, reject) => {
        setImmediate(() => checkpoint(s, { kind: "inspector", prompt: "text", direct: true }).then(resolve, reject));
      });
      return [m, d] as const;
    });
    expect(manual.author).toEqual({ person: "Bea Host" });
    expect(direct.author).toEqual({ person: "Maya Guest" });
    expect(JSON.stringify(direct)).not.toContain("Bea Host");
    // Outside the scope, the host again.
    writeFileSync(file, was);
    expect((await checkpoint(s, { kind: "inspector", prompt: "back", direct: true })).author).toEqual({ person: "Bea Host" });
  });

  it("keeps a person the caller named, and credits picked options and reverts too", async () => {
    const s = await createSession(root, { name: "Credit" });
    const file = join(root, "src/App.tsx");
    const was = readFileSync(file, "utf8");
    writeFileSync(file, was + "\n// a guest's change\n");
    const guest = await checkpoint(s, { kind: "prompt", prompt: "guest", author: { person: "Maya Guest", agent: "openai" } });
    expect(guest.author).toEqual({ person: "Maya Guest", agent: "openai" });

    // A picked option lands through applyStep, with the agent that made it.
    const patch = Buffer.from(
      [
        "diff --git a/src/index.css b/src/index.css",
        "new file mode 100644",
        "--- /dev/null",
        "+++ b/src/index.css",
        "@@ -0,0 +1 @@",
        "+.x { color: red; }",
        "",
      ].join("\n"),
    );
    const picked = await applyStep(s, patch, { kind: "variant", prompt: "option b", author: { agent: "fake" }, vote: { votes: 2, of: 3 } });
    expect(picked.author).toEqual({ agent: "fake", person: "Bea Host" });
    expect(picked.vote).toEqual({ votes: 2, of: 3 });

    // Dropping a step rebuilds the later ones with their credit kept.
    await dropStep(s, 1);
    expect(s.checkpoints[1]!.author).toEqual({ agent: "fake", person: "Bea Host" });
    expect(s.checkpoints[1]!.vote).toEqual({ votes: 2, of: 3 });

    const reverted = await revertSteps(s, [1], { kind: "revert", summary: "Undid option b" });
    expect(reverted.author).toEqual({ person: "Bea Host" });
  });

  it("an old step without author still reads, its model from the top-level field", async () => {
    const s = await createSession(root, { name: "Old" });
    writeFileSync(join(root, "src/App.tsx"), readFileSync(join(root, "src/App.tsx"), "utf8") + "\n// old\n");
    await checkpoint(s, { kind: "prompt", prompt: "old step", model: "sonnet" });
    // Rewrite the saved file as a session saved before #141: no `author` on any step.
    const file = join(root, ".inspa", "sessions", `${s.id}.json`);
    const saved = JSON.parse(readFileSync(file, "utf8")) as { checkpoints: Array<Record<string, unknown>> };
    for (const c of saved.checkpoints) delete c.author;
    writeFileSync(file, JSON.stringify(saved));

    const old = await loadSession(root, s.id);
    expect(old.checkpoints[1]!.author).toBeUndefined();
    expect(old.checkpoints[1]!.prompt).toBe("old step");
    expect(stepAuthor(old.checkpoints[1]!)).toEqual({ model: "sonnet" });
    expect(stepAuthor(old.checkpoints[0]!)).toBeUndefined();
  });

  it("names no person when git has no user.name", async () => {
    git("config", "--unset", "user.name");
    await withoutGlobalGit(async () => {
      expect(await hostPerson(root)).toBeUndefined();
      const s = await createSession(root, { name: "Anon" });
      writeFileSync(join(root, "src/App.tsx"), readFileSync(join(root, "src/App.tsx"), "utf8") + "\n// anon\n");
      const cp = await checkpoint(s, { kind: "inspector", prompt: "anon", direct: true });
      expect(cp.author).toBeUndefined();
      const agent = await checkpoint(s, { kind: "prompt", prompt: "anon agent", author: { agent: "claude" } });
      expect(agent.author).toEqual({ agent: "claude" });
    });
  });
});
