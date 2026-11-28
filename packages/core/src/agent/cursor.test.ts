import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { cp, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CursorAgent,
  CURSOR_BINS,
  CURSOR_INSTALL_HINT,
  buildClaudePrompt,
  buildPlanPrompt,
  cursorArgs,
  cursorModelId,
  getAgent,
  parsePlan,
  scopedFiles,
  type AgentEvent,
  type CursorChild,
  type CursorSpawner,
  type EditTask,
} from "../index.js";

const FIXTURE = fileURLToPath(new URL("../../test/fixtures/basic", import.meta.url));

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "inspa-cursor-"));
  await cp(FIXTURE, dir, { recursive: true });
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const task = (line = 6): EditTask => ({ prompt: "make it pop", context: { target: { file: "src/App.tsx", line, component: "App" } } });

interface Script {
  /** stream-json events (objects) or raw lines (strings). */
  lines?: Array<object | string>;
  stderr?: string;
  code?: number;
  /** Keep running until killed (for timeout / abort / maxTurns). */
  hang?: boolean;
  /** Runs before the child "exits", e.g. to edit files like the real CLI would. */
  before?: () => Promise<void>;
  /** Spawn error code, e.g. ENOENT for a missing binary. */
  error?: string;
}

interface Call {
  cmd: string;
  args: string[];
  cwd: string;
  killed: string[];
}

/** A fake `spawn`: one script per call, in order (the last one repeats). */
function stubSpawn(...scripts: Script[]): { spawn: CursorSpawner; calls: Call[] } {
  const calls: Call[] = [];
  const spawn: CursorSpawner = (cmd, args, opts) => {
    const script = scripts[Math.min(calls.length, scripts.length - 1)]!;
    const call: Call = { cmd, args, cwd: opts.cwd, killed: [] };
    calls.push(call);
    const ee = new EventEmitter();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let closed = false;
    const close = (code: number | null, signal: NodeJS.Signals | null) => {
      if (closed) return;
      closed = true;
      stdout.end();
      stderr.end();
      setTimeout(() => ee.emit("close", code, signal), 5);
    };
    const child: CursorChild = {
      stdout,
      stderr,
      kill(signal = "SIGTERM") {
        call.killed.push(signal);
        close(null, signal);
        return true;
      },
      on: ee.on.bind(ee) as CursorChild["on"],
    };
    setImmediate(async () => {
      if (script.error) {
        ee.emit("error", Object.assign(new Error(`spawn ${cmd} ${script.error}`), { code: script.error }));
        return;
      }
      for (const l of script.lines ?? []) stdout.write(`${typeof l === "string" ? l : JSON.stringify(l)}\n`);
      if (script.stderr) stderr.write(script.stderr);
      if (script.hang) return;
      await script.before?.();
      close(script.code ?? 0, null);
    });
    return child;
  };
  return { spawn, calls };
}

const init = { type: "system", subtype: "init", apiKeySource: "login", cwd: "/x", session_id: "s", model: "Auto", permissionMode: "default" };
const say = (text: string) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] }, session_id: "s" });
const result = (text: string) => ({ type: "result", subtype: "success", duration_ms: 10, is_error: false, result: text, session_id: "s" });
const read = (id: string, path: string, sub: "started" | "completed" = "started") => ({
  type: "tool_call",
  subtype: sub,
  call_id: id,
  tool_call: { readToolCall: { args: { path }, ...(sub === "completed" ? { result: { success: { content: "x" } } } : {}) } },
});
const write = (id: string, path: string, sub: "started" | "completed") => ({
  type: "tool_call",
  subtype: sub,
  call_id: id,
  tool_call: {
    writeToolCall: { args: { path, fileText: "x" }, ...(sub === "completed" ? { result: { success: { path, linesCreated: 1, fileSize: 1 } } } : {}) },
  },
});

describe("CursorAgent (no real CLI: a stubbed spawner, #597)", () => {
  it("is picked by getAgent('cursor') with the model; unknown names still throw", () => {
    expect(getAgent("cursor")).toBeInstanceOf(CursorAgent);
    expect(getAgent(" Cursor ").name).toBe("cursor");
    expect((getAgent("cursor", { model: "sonnet-4.5" }) as CursorAgent).model).toBe("sonnet-4.5");
    expect((getAgent("cursor", { model: "default" }) as CursorAgent).model).toBeUndefined();
    expect(() => getAgent("cursorr")).toThrow(/Unknown INSPA_AGENT.*cursor/);
  });

  it("maps the result line's usage when the CLI reports it, and leaves it undefined when not (#995)", async () => {
    const withUsage = stubSpawn({
      lines: [{ ...result("Done."), usage: { inputTokens: 1200, outputTokens: 80, cacheReadTokens: 300 } }],
    });
    const out = await new CursorAgent({ spawn: withUsage.spawn, model: "sonnet-4.5", env: {} }).run(task(), { cwd: dir });
    expect(out.usage).toEqual({ provider: "cursor", model: "sonnet-4.5", inputTokens: 1500, outputTokens: 80 });
    expect(out.usage).not.toHaveProperty("costUsd");
    const without = stubSpawn({ lines: [result("Done.")] });
    const plain = await new CursorAgent({ spawn: without.spawn, env: {} }).run(task(), { cwd: dir });
    expect(plain.usage).toBeUndefined();
    expect(plain).not.toHaveProperty("usage");
  });

  it("builds headless CLI args: writes for edits, ask mode for plans, model only when chosen", () => {
    expect(cursorArgs("/p", "edit", "hi", "gpt-5")).toEqual([
      "-p", "--output-format", "stream-json", "--force", "--trust", "--sandbox", "enabled", "--workspace", "/p", "--model", "gpt-5", "hi",
    ]);
    const plan = cursorArgs("/p", "plan", "hi");
    expect(plan).toContain("ask");
    expect(plan).not.toContain("--force");
    expect(plan).not.toContain("--model");
    expect(cursorModelId(" default ")).toBeUndefined();
  });

  it("turns a stream-json edit into progress events and an EditResult", async () => {
    const { spawn, calls } = stubSpawn({
      lines: [
        init,
        { type: "user", message: { role: "user", content: [{ type: "text", text: "..." }] } },
        say("Looking at the header."),
        read("r1", "src/App.tsx"),
        read("r1", "src/App.tsx", "completed"),
        write("w1", join(dir, "src/App.tsx"), "started"),
        write("w1", join(dir, "src/App.tsx"), "completed"),
        "not json: ignored",
        result("Headline: Bigger header\nMade the header bigger."),
      ],
    });
    const events: AgentEvent[] = [];
    const agent = new CursorAgent({ spawn, model: "sonnet-4.5", env: {} });
    const out = await agent.run(task(), { cwd: dir, onEvent: (e) => events.push(e) });
    // #1370: a one-element edit runs scoped (the scoped prompt names the element's files), and the result says so.
    expect(out).toEqual({ changedFiles: ["src/App.tsx"], summary: "Made the header bigger.", headline: "Bigger header", mode: "scoped" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.cmd).toBe(CURSOR_BINS[0]);
    expect(calls[0]!.cwd).toBe(dir);
    expect(calls[0]!.args).toEqual(cursorArgs(dir, "edit", buildClaudePrompt(task(), { scopedFiles: scopedFiles(task(), dir)! }), "sonnet-4.5"));
    expect(events.map((e) => e.type)).toEqual(["status", "text", "tool", "tool", "file-changed"]);
    expect(events[4]).toMatchObject({ file: "src/App.tsx", message: "Editing src/App.tsx" });
  });

  it("reports every file changed in the git working tree (snapshot diff), not only reported writes", async () => {
    const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "ignore" });
    git("init", "-q");
    git("-c", "user.email=t@t", "-c", "user.name=t", "add", "-A");
    git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init");
    const { spawn } = stubSpawn({
      lines: [init, result("Done.")],
      before: () => writeFile(join(dir, "src/extra.css"), ".x{}\n"),
    });
    const out = await new CursorAgent({ spawn, env: {} }).run(task(), { cwd: dir });
    expect(out.changedFiles).toEqual(["src/extra.css"]);
    expect(out.summary).toBe("Done.");
  });

  it("plans read-only and returns the JSON answer for parsePlan", async () => {
    const plan = JSON.stringify({ directions: [{ name: "Bold", changes: ["bigger type"] }, { name: "Calm", changes: ["more space"] }] });
    const { spawn, calls } = stubSpawn({ lines: [init, read("r1", "src/App.tsx"), result(plan)] });
    const req = { prompt: "tidy", n: 2, context: task().context };
    const answer = await new CursorAgent({ spawn, env: {} }).plan(req, { cwd: dir });
    expect(answer).toBe(plan);
    expect(calls[0]!.args).toEqual(cursorArgs(dir, "plan", buildPlanPrompt(req)));
    expect(parsePlan(answer, 2).map((d) => d.name)).toEqual(["Bold", "Calm"]);
  });

  it("refuses a write while planning", async () => {
    const { spawn, calls } = stubSpawn({ lines: [write("w1", "src/App.tsx", "started")], hang: true });
    await expect(new CursorAgent({ spawn, env: {} }).plan({ prompt: "x", n: 2, context: task().context }, { cwd: dir })).rejects.toThrow(
      /read-only/,
    );
    expect(calls[0]!.killed).toContain("SIGTERM");
  });

  it("refuses a file outside cwd", async () => {
    const { spawn } = stubSpawn({ lines: [write("w1", join(dir, "..", "evil.ts"), "started")], hang: true });
    await expect(new CursorAgent({ spawn, env: {} }).run(task(), { cwd: dir })).rejects.toThrow(/outside the project/);
  });

  it("tries `agent` when `cursor-agent` is missing, and explains how to install when neither is", async () => {
    const fallback = stubSpawn({ error: "ENOENT" }, { lines: [result("Done.")] });
    await new CursorAgent({ spawn: fallback.spawn, env: {} }).run(task(), { cwd: dir });
    expect(fallback.calls.map((c) => c.cmd)).toEqual(["cursor-agent", "agent"]);

    const missing = stubSpawn({ error: "ENOENT" });
    await expect(new CursorAgent({ spawn: missing.spawn, env: {} }).run(task(), { cwd: dir })).rejects.toMatchObject({
      message: expect.stringMatching(/Cursor CLI \(cursor-agent or agent\) is not installed/),
      kind: "not-installed",
      provider: "cursor",
      hint: CURSOR_INSTALL_HINT,
    });

    const custom = stubSpawn({ error: "ENOENT" });
    await expect(new CursorAgent({ spawn: custom.spawn, env: { INSPA_CURSOR_BIN: "/opt/cursor" } }).run(task(), { cwd: dir })).rejects.toThrow(
      /not installed/,
    );
    expect(custom.calls.map((c) => c.cmd)).toEqual(["/opt/cursor"]);
  });

  it("fails on a non-zero exit with stderr, and hints at login when not signed in", async () => {
    const crash = stubSpawn({ lines: [init], stderr: "boom: model not found\n", code: 2 });
    await expect(new CursorAgent({ spawn: crash.spawn, env: {} }).run(task(), { cwd: dir })).rejects.toThrow(
      /exited with code 2: boom: model not found/,
    );
    const auth = stubSpawn({ stderr: "Error: Authentication required. Please run 'agent login' first.\n", code: 1 });
    await expect(new CursorAgent({ spawn: auth.spawn, env: {} }).run(task(), { cwd: dir })).rejects.toMatchObject({
      kind: "auth",
      hint: expect.stringMatching(/cursor-agent login/),
    });
    const errResult = stubSpawn({ lines: [{ type: "result", subtype: "error", is_error: true, result: "quota exceeded" }], code: 0 });
    await expect(new CursorAgent({ spawn: errResult.spawn, env: {} }).run(task(), { cwd: dir })).rejects.toThrow(/failed: quota exceeded/);
    const noResult = stubSpawn({ lines: [init], code: 0 });
    await expect(new CursorAgent({ spawn: noResult.spawn, env: {} }).run(task(), { cwd: dir })).rejects.toThrow(/without a result/);
  });

  it("kills the child on timeout", async () => {
    const { spawn, calls } = stubSpawn({ lines: [init], hang: true });
    await expect(new CursorAgent({ spawn, env: {}, timeoutMs: 30 }).run(task(), { cwd: dir })).rejects.toThrow(/timed out/);
    expect(calls[0]!.killed).toEqual(["SIGTERM"]);
  });

  it("stops after maxTurns tool calls", async () => {
    const { spawn, calls } = stubSpawn({ lines: [read("a", "src/App.tsx"), read("b", "src/App.tsx"), read("c", "src/App.tsx")], hang: true });
    await expect(new CursorAgent({ spawn, env: {}, maxTurns: 2 }).run(task(), { cwd: dir })).rejects.toThrow(/error_max_turns/);
    expect(calls[0]!.killed).toContain("SIGTERM");
  });

  it("kills the child and rejects with AbortError when aborted", async () => {
    const { spawn, calls } = stubSpawn({ lines: [init], hang: true });
    const ac = new AbortController();
    const run = new CursorAgent({ spawn, env: {} }).run(task(), { cwd: dir, signal: ac.signal });
    setTimeout(() => ac.abort(), 20);
    await expect(run).rejects.toMatchObject({ name: "AbortError" });
    expect(calls[0]!.killed).toContain("SIGTERM");
  });

  describe("reference images as temp files (#1080)", () => {
    const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const JPG = Buffer.from([0xff, 0xd8, 0xff, 9, 8]);
    const withImages = (): EditTask => ({
      ...task(),
      images: [
        { mediaType: "image/png", data: PNG.toString("base64") },
        { mediaType: "image/jpeg", data: JPG.toString("base64") },
      ],
    });
    const listed = (prompt: string) => [...prompt.matchAll(/^- (\/.*)$/gm)].map((m) => m[1]!);
    const exists = (p: string) => stat(p).then(() => true, () => false);

    it("lists the files in the prompt, keeps them with the right bytes during the run, removes them after", async () => {
      let seen: { paths: string[]; bytes: Buffer[]; dirExists: boolean } | undefined;
      const calls: string[][] = [];
      const events: AgentEvent[] = [];
      const t = withImages();
      const agent = new CursorAgent({
        spawn: (cmd, args, o) => {
          calls.push(args);
          const paths = listed(args.at(-1)!);
          const before = async () => {
            seen = { paths, bytes: await Promise.all(paths.map((p) => readFile(p))), dirExists: await exists(dirname(paths[0]!)) };
          };
          return stubSpawn({ lines: [init, result("Done.")], before }).spawn(cmd, args, o);
        },
        env: {},
      });
      const out = await agent.run(t, { cwd: dir, onEvent: (e) => events.push(e) });
      expect(out.summary).toBe("Done.");
      const prompt = calls[0]!.at(-1)!;
      expect(prompt.startsWith(buildClaudePrompt(t))).toBe(true);
      expect(prompt).toMatch(/reference images the designer attached; open them and match them; never copy them into the project/);
      expect(seen!.paths).toHaveLength(2);
      expect(seen!.paths[0]).toMatch(/ref-1\.png$/);
      expect(seen!.paths[1]).toMatch(/ref-2\.jpg$/);
      expect(seen!.paths.every((p) => !p.startsWith(dir))).toBe(true);
      expect(seen!.bytes[0]!.equals(PNG)).toBe(true);
      expect(seen!.bytes[1]!.equals(JPG)).toBe(true);
      expect(seen!.dirExists).toBe(true);
      expect(await exists(dirname(seen!.paths[0]!))).toBe(false);
      expect(events.filter((e) => e.type === "status").map((e) => e.message)).toContain("Cursor: passing 2 reference image(s) as files");
    });

    it("lets the CLI read the image files (outside cwd) but not write there", async () => {
      let imageDir = "";
      const out = await new CursorAgent({
        spawn: (cmd, args, o) => {
          const p = listed(args.at(-1)!)[0]!;
          imageDir = dirname(p);
          return stubSpawn({ lines: [init, read("r1", p), read("r1", p, "completed"), result("Matched.")] }).spawn(cmd, args, o);
        },
        env: {},
      }).run(withImages(), { cwd: dir });
      expect(out.summary).toBe("Matched.");
      await expect(
        new CursorAgent({
          spawn: (cmd, args, o) => {
            imageDir = dirname(listed(args.at(-1)!)[0]!);
            return stubSpawn({ lines: [write("w1", join(imageDir, "x.ts"), "started")], hang: true }).spawn(cmd, args, o);
          },
          env: {},
        }).run(withImages(), { cwd: dir }),
      ).rejects.toThrow(/outside the project/);
      expect(await exists(imageDir)).toBe(false);
    });

    it("removes the files after a failed run", async () => {
      let paths: string[] = [];
      const failing = stubSpawn({ lines: [init], stderr: "boom", code: 1 }).spawn;
      await expect(
        new CursorAgent({
          spawn: (cmd, args, o) => {
            paths = listed(args.at(-1)!);
            return failing(cmd, args, o);
          },
          env: {},
        }).run(withImages(), { cwd: dir }),
      ).rejects.toThrow(/exited with code 1/);
      expect(paths).toHaveLength(2);
      expect(await exists(dirname(paths[0]!))).toBe(false);
    });

    it("removes the files after an abort", async () => {
      let paths: string[] = [];
      const hanging = stubSpawn({ lines: [init], hang: true }).spawn;
      const ac = new AbortController();
      const run = new CursorAgent({
        spawn: (cmd, args, o) => {
          paths = listed(args.at(-1)!);
          return hanging(cmd, args, o);
        },
        env: {},
      }).run(withImages(), { cwd: dir, signal: ac.signal });
      setTimeout(() => ac.abort(), 20);
      await expect(run).rejects.toMatchObject({ name: "AbortError" });
      expect(paths).toHaveLength(2);
      expect(await exists(dirname(paths[0]!))).toBe(false);
    });

    it("leaves the prompt unchanged without images", async () => {
      const { spawn, calls } = stubSpawn({ lines: [init, result("Done.")] });
      const events: AgentEvent[] = [];
      await new CursorAgent({ spawn, env: {} }).run(task(), { cwd: dir, onEvent: (e) => events.push(e) });
      // Nothing about images is added: the prompt is the edit prompt (scoped, #1370, for this one-element task).
      expect(calls[0]!.args.at(-1)).toBe(buildClaudePrompt(task(), { scopedFiles: scopedFiles(task(), dir)! }));
      expect(events.some((e) => /reference image/.test(e.message ?? ""))).toBe(false);
    });
  });
});
