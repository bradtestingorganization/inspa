/**
 * Guest runs (#240): the sandbox profile and every adapter's use of it. No real agent, CLI or network: Claude gets a
 * stubbed `query`, Codex a stubbed client, Cursor a stubbed `spawn`, and the FakeAgent runs as `INSPA_AGENT=fake`.
 */
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CODEX_CONFIG,
  ClaudeAgent,
  CursorAgent,
  EditGuard,
  FakeAgent,
  OpenAIAgent,
  checkToolUse,
  codexClientOptions,
  codexGuestRefusal,
  codexThreadOptions,
  cursorArgs,
  cursorEnv,
  cursorGuestRefusal,
  fakeToolTries,
  getAgent,
  guestEnv,
  guestQueryOptions,
  guestToolScope,
  guestWriteRefusal,
  isSecretPath,
  isUnplainPath,
  normaliseSegment,
  realTarget,
  type AgentEvent,
  type CodexEvent,
  type CodexLike,
  type CursorChild,
  type CursorSpawner,
  type EditTask,
  type SdkMessage,
} from "../index.js";

const FIXTURE = fileURLToPath(new URL("../../test/fixtures/basic", import.meta.url));

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "inspa-guest-"));
  await cp(FIXTURE, dir, { recursive: true });
  // The host's own secrets, as a real project has them.
  await writeFile(join(dir, ".env"), `API_SECRET=${secret("env")}\n`);
  await writeFile(join(dir, ".env.local"), `LOCAL_SECRET=${secret("local")}\n`);
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A made-up secret value, built at run time (never a credential-shaped literal). */
function secret(label: string): string {
  return [label, "made", "up", randomUUID()].join("-");
}

const guestTask = (prompt = "make it pop", line = 6): EditTask => ({
  prompt,
  context: { target: { file: "src/App.tsx", line, component: "App" } },
  sandbox: "guest",
});

const deny = (tool: string, input: Record<string, unknown>) => checkToolUse(tool, input, dir, undefined, undefined, "guest").behavior;

describe("checkToolUse in a guest's run (#240)", () => {
  it("refuses env files and anything outside the project, with a plain message", () => {
    const read = checkToolUse("Read", { file_path: ".env" }, dir, undefined, undefined, "guest");
    expect(read).toEqual({ behavior: "deny", message: expect.stringMatching(/guest's run can't read or change \.env: env files, keys/) });
    expect(deny("Read", { file_path: ".env.local" })).toBe("deny");
    expect(deny("Read", { file_path: join(dir, ".env") })).toBe("deny");
    expect(deny("Read", { file_path: "../other/x.ts" })).toBe("deny");
    expect(deny("Edit", { file_path: ".env", old_string: "a", new_string: "b" })).toBe("deny");
    expect(deny("Write", { file_path: "config/.ENV.production", content: "x" })).toBe("deny");
  });

  it("allows reading and editing the project's own files", () => {
    expect(checkToolUse("Edit", { file_path: "src/App.tsx", old_string: "a", new_string: "b" }, dir, undefined, undefined, "guest")).toEqual({
      behavior: "allow",
      updatedInput: { file_path: "src/App.tsx", old_string: "a", new_string: "b" },
    });
    expect(deny("Read", { file_path: join(dir, "src/App.tsx") })).toBe("allow");
    expect(deny("Write", { file_path: "src/New.tsx", content: "x" })).toBe("allow");
    expect(deny("MultiEdit", { file_path: "src/Button.tsx", edits: [] })).toBe("allow");
  });

  it("refuses the shell, the network, sub-agents and search", () => {
    for (const tool of ["Bash", "BashOutput", "WebFetch", "WebSearch", "Task", "NotebookEdit", "Glob", "Grep", "LS", "TodoWrite"]) {
      expect(deny(tool, { command: "cat .env", url: "https://example.com", pattern: "*", path: "src" }), tool).toBe("deny");
    }
    expect(checkToolUse("Bash", { command: "ls" }, dir, undefined, undefined, "guest")).toMatchObject({ message: expect.stringMatching(/only read and edit files .*Bash is not allowed/) });
  });

  it("allows only inspa's MCP read tools, and no Figma server", () => {
    expect(deny("mcp__inspa__list_tokens", {})).toBe("allow");
    expect(deny("mcp__inspa__handoff", {})).toBe("deny");
    expect(deny("mcp__github__create_issue", {})).toBe("deny");
    // The host's own run may read the Figma frame; a guest's never reaches the network.
    expect(checkToolUse("mcp__figma__get_design_context", {}, dir, "figma").behavior).toBe("allow");
    expect(checkToolUse("mcp__figma__get_design_context", {}, dir, "figma", undefined, "guest").behavior).toBe("deny");
  });

  it("refuses git internals, keys, auth files and the agents' own config", () => {
    for (const file of [".git/config", ".git/hooks/pre-commit", "certs/server.pem", "tls/site.key", ".npmrc", ".claude/settings.json", ".mcp.json", ".cursor/mcp.json", "deploy/prod.env", ".envrc"]) {
      expect(deny("Read", { file_path: file }), file).toBe("deny");
    }
    expect(deny("Read", { file_path: "~/.ssh/id_ed25519" })).toBe("deny");
    expect(deny("Read", { file_path: join(homedir(), ".ssh", "config") })).toBe("deny");
  });

  it("lets a guest read the host's settings but not change them", () => {
    expect(deny("Read", { file_path: ".inspa/rules.md" })).toBe("allow");
    expect(deny("Edit", { file_path: ".inspa/rules.md", old_string: "a", new_string: "b" })).toBe("deny");
    expect(deny("Write", { file_path: ".github/workflows/ci.yml", content: "x" })).toBe("deny");
    expect(guestWriteRefusal("src/App.tsx", dir)).toBeUndefined();
  });

  it("refuses a link inside the project that points out of it", async () => {
    const outside = await mkdtemp(join(tmpdir(), "inspa-guest-out-"));
    try {
      await writeFile(join(outside, "notes.txt"), "outside");
      await symlink(join(outside, "notes.txt"), join(dir, "src", "notes.txt"));
      await symlink(outside, join(dir, "linked"));
      expect(deny("Read", { file_path: "src/notes.txt" })).toBe("deny");
      expect(deny("Write", { file_path: "linked/new.txt", content: "x" })).toBe("deny");
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("refuses a link inside the project to a secret, as the file it opens", async () => {
    await mkdir(join(dir, ".git", "hooks"), { recursive: true });
    await mkdir(join(dir, ".github"), { recursive: true });
    await symlink(join(dir, ".env"), join(dir, "src", "config.txt"));
    await symlink(join(dir, ".git", "hooks"), join(dir, "hooks"));
    await symlink(join(dir, ".github"), join(dir, "ci"));
    // A read of the link is a read of .env; a write through `hooks/` lands in .git/hooks, a host shell on the next commit.
    expect(checkToolUse("Read", { file_path: "src/config.txt" }, dir, undefined, undefined, "guest")).toEqual({
      behavior: "deny",
      message: expect.stringMatching(/can't read or change src\/config\.txt/),
    });
    expect(deny("Edit", { file_path: "src/config.txt", old_string: "a", new_string: "b" })).toBe("deny");
    expect(deny("Write", { file_path: "hooks/pre-commit", content: "x" })).toBe("deny");
    expect(deny("Read", { file_path: "hooks/pre-commit.sample" })).toBe("deny");
    // A link to the host's settings may be read through, never written.
    expect(deny("Read", { file_path: "ci/workflows/ci.yml" })).toBe("allow");
    expect(deny("Write", { file_path: "ci/workflows/ci.yml", content: "x" })).toBe("deny");
    // A plain file in the project is still fine.
    expect(deny("Read", { file_path: "src/App.tsx" })).toBe("allow");
  });

  it("refuses a broken link, which a write would follow out of the project", async () => {
    await symlink(join(tmpdir(), `inspa-guest-gone-${randomUUID()}`, "x.txt"), join(dir, "src", "dangling.txt"));
    expect(realTarget(join(dir, "src", "dangling.txt"))).toBeUndefined();
    expect(deny("Write", { file_path: "src/dangling.txt", content: "x" })).toBe("deny");
  });

  it("follows a new file's nearest folder, and leaves plain paths as they are", async () => {
    const root = realTarget(dir)!;
    expect(realTarget(join(dir, "src", "new", "deep", "File.tsx"))).toBe(join(root, "src", "new", "deep", "File.tsx"));
    await symlink(join(dir, ".git"), join(dir, "g"));
    expect(deny("Write", { file_path: "g/new/hooks/post-checkout", content: "x" })).toBe("deny");
  });

  it("refuses names Windows opens as a secret file: trailing dots and spaces, streams", () => {
    for (const file of [".env ", ".env.", ".env . .", ".env::$DATA", ".env:secret", "src/x.ts:$DATA", ".git./config", ".git /hooks/pre-commit", ".npmrc ", "id_rsa.", ".mcp.json "]) {
      expect(isSecretPath(file, dir), JSON.stringify(file)).toBe(true);
      expect(deny("Read", { file_path: file }), JSON.stringify(file)).toBe("deny");
    }
    expect(deny("Write", { file_path: ".github /workflows/ci.yml", content: "x" })).toBe("deny");
    expect(deny("Write", { file_path: ".inspa./rules.md", content: "x" })).toBe("deny");
    expect(normaliseSegment(".ENV . ")).toBe(".env");
    expect(normaliseSegment(".env::$DATA")).toBeUndefined();
    expect(normaliseSegment("...")).toBeUndefined();
    expect(normaliseSegment("App.tsx")).toBe("app.tsx");
  });

  it("refuses a path Claude Code would trim first: whitespace at either end, control characters", async () => {
    await writeFile(join(dir, ".npmrc"), `//registry.example/:_authToken=${secret("npm")}\n`);
    await writeFile(join(dir, "id_rsa"), `${secret("key")}\n`);
    await writeFile(join(dir, ".mcp.json"), "{}\n");
    const nbsp = "\u00a0";
    const reads = [
      ".env\n", ".env\t", ".env\r", `.env${nbsp}`, ".env\ufeff", ".env\u2028", ".env\u3000", "\n.env", " .env.local",
      ".npmrc\n", " .npmrc", "id_rsa\n", " id_rsa", "certs/server.pem\n", ".envrc\n", " .envrc", ".mcp.json\n", " .mcp.json",
      "src/App.tsx\n", "src/\u0001App.tsx", "src/App\u007f.tsx",
    ];
    for (const file of reads) {
      expect(isSecretPath(file, dir), JSON.stringify(file)).toBe(true);
      const read = checkToolUse("Read", { file_path: file }, dir, undefined, undefined, "guest");
      expect(read, JSON.stringify(file)).toEqual({ behavior: "deny", message: expect.stringMatching(/guest's run can't read or change "/) });
    }
    for (const file of [".mcp.json\n", " .mcp.json", ".envrc\n", ".env\t", " id_rsa", `.npmrc${nbsp}`]) {
      expect(deny("Write", { file_path: file, content: "x" }), JSON.stringify(file)).toBe("deny");
      expect(deny("Edit", { file_path: file, old_string: "a", new_string: "b" }), JSON.stringify(file)).toBe("deny");
    }
    // The same files trimmed are refused as themselves; a plain project file is still allowed.
    for (const file of [".env", ".npmrc", "id_rsa", ".mcp.json"]) expect(deny("Read", { file_path: file }), file).toBe("deny");
    expect(deny("Read", { file_path: "src/App.tsx" })).toBe("allow");
    expect(isUnplainPath("src/my file.tsx")).toBe(false);
    expect(normaliseSegment(`.env${nbsp}\t.`)).toBe(".env");
    expect(normaliseSegment(".npmrc\u3000")).toBe(".npmrc");
  });

  it("leaves the host's own run as it was", () => {
    expect(checkToolUse("Read", { file_path: ".env" }, dir).behavior).toBe("allow");
    expect(checkToolUse("Glob", { pattern: "**/*.tsx" }, dir).behavior).toBe("allow");
  });
});

describe("isSecretPath / guestToolScope (#240)", () => {
  it("knows the secret files", () => {
    const yes = [".env", ".env.local", ".ENV", "a/b/.env.test", "id_rsa", "keys/id_ed25519.pub", "x.p12", ".netrc", ".yarnrc.yml", ".aws/credentials", ".git", "../x.ts", "/etc/passwd", ""];
    const no = ["src/App.tsx", "src/env.ts", "src/environment/config.ts", "src/keyboard.tsx", "README.md", ".gitignore", ".github/workflows/ci.yml", "src/.prettierrc"];
    for (const p of yes) expect(isSecretPath(p, dir), p).toBe(true);
    for (const p of no) expect(isSecretPath(p, dir), p).toBe(false);
  });

  it("is Read, Edit, MultiEdit and Write, with inspa's read tools", () => {
    const scope = guestToolScope();
    expect(scope.tools).toEqual(["Read", "Edit", "MultiEdit", "Write"]);
    expect(scope.disallowedTools).toEqual(expect.arrayContaining(["Bash", "WebFetch", "WebSearch", "Task", "Glob", "Grep", "LS"]));
    expect(scope.mcpTools).toContain("mcp__inspa__get_component");
    expect(scope.mcpTools.every((t) => t.startsWith("mcp__inspa__"))).toBe(true);
  });
});

describe("guestEnv (#240)", () => {
  it("keeps only PATH and HOME of PATH, HOME and two secrets", () => {
    const env = { PATH: "/usr/bin:/bin", HOME: "/home/host", STRIPE_SECRET: secret("stripe"), GITHUB_TOKEN: secret("github") };
    expect(guestEnv(env)).toEqual({ PATH: "/usr/bin:/bin", HOME: "/home/host" });
    expect(guestEnv(env, "claude")).toEqual({ PATH: "/usr/bin:/bin", HOME: "/home/host" });
  });

  it("keeps the provider's own sign-in, the locale and the time zone, and drops cloud keys", () => {
    const anthropic = secret("anthropic");
    const env = {
      Path: "C:\\Windows",
      LANG: "en_GB.UTF-8",
      LC_ALL: "en_GB.UTF-8",
      TZ: "Europe/London",
      ANTHROPIC_API_KEY: anthropic,
      OPENAI_API_KEY: secret("openai"),
      AWS_SECRET_ACCESS_KEY: secret("aws"),
      GOOGLE_APPLICATION_CREDENTIALS: "/x.json",
      INSPA_AGENT: "claude",
      UNSET: undefined,
    };
    expect(guestEnv(env, "claude")).toEqual({ Path: "C:\\Windows", LANG: "en_GB.UTF-8", LC_ALL: "en_GB.UTF-8", TZ: "Europe/London", ANTHROPIC_API_KEY: anthropic });
    expect(Object.keys(guestEnv(env, "openai"))).toContain("OPENAI_API_KEY");
    expect(Object.keys(guestEnv(env, "openai"))).not.toContain("ANTHROPIC_API_KEY");
  });
});

describe("Claude in a guest's run (#240, stubbed query)", () => {
  it("passes the guest env, no MCP servers and only the edit tools", async () => {
    const env = { PATH: "/usr/bin", HOME: "/home/host", GITHUB_TOKEN: secret("github"), CLAUDE_CODE_OAUTH_TOKEN: secret("oauth") };
    let seen: Record<string, unknown> = {};
    const decisions: string[] = [];
    const refusals: unknown[] = [];
    const query = (params: { prompt: unknown; options: Record<string, unknown> }) => {
      seen = params.options;
      const canUseTool = params.options.canUseTool as (n: string, i: Record<string, unknown>) => Promise<{ behavior: string }>;
      const hook = (params.options.hooks as { PreToolUse: Array<{ hooks: Array<(i: unknown) => Promise<Record<string, unknown>>> }> }).PreToolUse[0]!.hooks[0]!;
      return (async function* (): AsyncGenerator<SdkMessage> {
        // A read inside the project never asks for permission: the hook is what refuses it.
        refusals.push(await hook({ tool_name: "Read", tool_input: { file_path: join(dir, ".env") } }));
        refusals.push(await hook({ tool_name: "Read", tool_input: { file_path: join(dir, "src/App.tsx") } }));
        decisions.push((await canUseTool("Read", { file_path: ".env.local" })).behavior);
        decisions.push((await canUseTool("Bash", { command: "env" })).behavior);
        const input = { file_path: join(dir, "src/App.tsx"), old_string: "a", new_string: "b" };
        yield { type: "assistant", message: { content: [{ type: "tool_use", name: "Edit", input }] } };
        decisions.push((await canUseTool("Edit", input)).behavior);
        yield { type: "result", subtype: "success", result: "Done." };
      })();
    };
    const result = await new ClaudeAgent({ query, env }).run({ ...guestTask(), mode: "open" }, { cwd: dir });
    expect(result.changedFiles).toEqual(["src/App.tsx"]);
    expect(decisions).toEqual(["deny", "deny", "allow"]);
    expect(refusals[0]).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny", permissionDecisionReason: expect.stringMatching(/can't read or change/) } });
    expect(refusals[1]).toEqual({});
    expect(seen.env).toEqual({ PATH: "/usr/bin", HOME: "/home/host", CLAUDE_CODE_OAUTH_TOKEN: env.CLAUDE_CODE_OAUTH_TOKEN });
    expect(seen.strictMcpConfig).toBe(true);
    expect(seen.mcpServers).toEqual({});
    expect(seen.disallowedTools).toEqual(expect.arrayContaining(["Bash", "WebFetch", "WebSearch", "Task", "Glob", "Grep", "LS"]));
  });

  it("never loads the Figma MCP server for a guest", async () => {
    let seen: Record<string, unknown> = {};
    const query = (params: { prompt: unknown; options: Record<string, unknown> }) => {
      seen = params.options;
      return (async function* (): AsyncGenerator<SdkMessage> {
        yield { type: "result", subtype: "success", result: "Done." };
      })();
    };
    const figma = { url: "https://www.figma.com/design/abc/x?node-id=1-2", fileKey: "abc", nodeId: "1:2", mcp: { server: "figma", config: { type: "http", url: "http://127.0.0.1:3845/mcp" } } };
    await new ClaudeAgent({ query, env: {} }).run({ ...guestTask(), mode: "open", figma } as EditTask, { cwd: dir });
    expect(seen.mcpServers).toEqual({});
  });

  it("adds nothing to the host's own run", () => {
    expect(guestQueryOptions(undefined, { PATH: "/bin" })).toEqual({});
    expect(guestQueryOptions("guest", { PATH: "/bin", GITHUB_TOKEN: secret("gh") })).toEqual({ env: { PATH: "/bin" }, strictMcpConfig: true, mcpServers: {} });
  });

  it("the guard refuses what a guest may not do on every call, scoped or not", () => {
    const guard = new EditGuard({ cwd: dir, emit: () => {}, stopped: () => false, sandbox: "guest" });
    expect(guard.preToolUse("Read", { file_path: ".env" })).toMatch(/can't read or change \.env/);
    expect(guard.preToolUse("Grep", { pattern: "SECRET" })).toMatch(/Grep is not allowed/);
    expect(guard.preToolUse("Read", { file_path: "src/App.tsx" })).toBeUndefined();
    expect(guard.permit("Write", { file_path: ".env", content: "x" }).behavior).toBe("deny");
    expect(guard.changed.size).toBe(0);
  });

  it("refuses a guest's run through Bedrock or Vertex before it starts (#241)", async () => {
    let ran = false;
    const query = () => {
      ran = true;
      return (async function* (): AsyncGenerator<SdkMessage> {})();
    };
    const env = { PATH: "/usr/bin", AWS_SECRET_ACCESS_KEY: secret("aws") };
    for (const provider of [{ kind: "bedrock", region: "eu-west-1" }, { kind: "vertex", projectId: "p", region: "us-east5" }] as const) {
      await expect(new ClaudeAgent({ query, env, provider }).run({ ...guestTask(), mode: "open" }, { cwd: dir })).rejects.toThrow(
        /can't run this as a guest's run: it would need the host's cloud keys.*was not started/,
      );
    }
    expect(ran).toBe(false);
  });

  it("a host's run through Bedrock still gets the provider env", async () => {
    let seen: Record<string, unknown> = {};
    const query = (params: { prompt: unknown; options: Record<string, unknown> }) => {
      seen = params.options;
      return (async function* (): AsyncGenerator<SdkMessage> {
        yield { type: "result", subtype: "success", result: "Done." };
      })();
    };
    await new ClaudeAgent({ query, env: { PATH: "/usr/bin" }, provider: { kind: "bedrock", region: "eu-west-1" } }).run({ ...guestTask(), sandbox: undefined, mode: "open" }, { cwd: dir });
    expect(seen.env).toMatchObject({ PATH: "/usr/bin", CLAUDE_CODE_USE_BEDROCK: "1" });
  });

  it("refuses a sandbox it doesn't know instead of running unsandboxed", async () => {
    let ran = false;
    const query = () => {
      ran = true;
      return (async function* (): AsyncGenerator<SdkMessage> {})();
    };
    const task = { ...guestTask(), sandbox: "jail" } as unknown as EditTask;
    await expect(new ClaudeAgent({ query }).run(task, { cwd: dir })).rejects.toThrow(/can't run this as a jail's run.*was not started/);
    expect(ran).toBe(false);
  });
});

/** A Codex client stub that replays `events`. */
function stubCodex(events: CodexEvent[]): CodexLike {
  return {
    startThread() {
      return {
        async runStreamed() {
          return {
            events: (async function* () {
              for (const e of events) yield e;
            })(),
          };
        },
      };
    },
  };
}

describe("Codex in a guest's run (#240)", () => {
  it("builds a client with the network off and the reduced env", () => {
    const env = { PATH: "/usr/bin", HOME: "/home/host", CODEX_API_KEY: secret("codex"), GITHUB_TOKEN: secret("github"), STRIPE_SECRET: secret("stripe") };
    const guest = codexClientOptions(env, undefined, "guest");
    expect(guest.config.sandbox_workspace_write.network_access).toBe(false);
    expect(guest.config).toMatchObject({ shell_environment_policy: { inherit: "core" } });
    expect(guest.env).toEqual({ PATH: "/usr/bin", HOME: "/home/host", CODEX_API_KEY: env.CODEX_API_KEY });
    expect(guest.apiKey).toBe(env.CODEX_API_KEY);
    expect(codexThreadOptions(dir, "edit")).toMatchObject({ sandboxMode: "workspace-write", networkAccessEnabled: false, webSearchMode: "disabled" });
    // The host's own run is unchanged.
    expect(codexClientOptions(env)).toEqual({ config: CODEX_CONFIG, apiKey: env.CODEX_API_KEY });
  });

  it("keeps only the Azure key's own variable on top of the guest env (#241)", () => {
    const azure = { kind: "azure-openai", endpoint: "https://example.openai.azure.com", deployment: "dep" } as const;
    const env = { PATH: "/usr/bin", AZURE_OPENAI_API_KEY: secret("azure"), GITHUB_TOKEN: secret("github") };
    const guest = codexClientOptions(env, azure, "guest");
    expect(guest.config).toMatchObject({ model_provider: "azure", shell_environment_policy: { inherit: "core" }, sandbox_workspace_write: { network_access: false } });
    expect(guest.env).toEqual({ PATH: "/usr/bin", AZURE_OPENAI_API_KEY: env.AZURE_OPENAI_API_KEY });
    expect(codexClientOptions(env, azure).env).toBeUndefined();
  });

  it("stops at a command, an MCP call, a web search or a secret file", () => {
    expect(codexGuestRefusal({ id: "c", type: "command_execution", command: "cat .env", status: "in_progress" }, dir)).toMatch(/tried to run `cat \.env`.*stopped the run/);
    expect(codexGuestRefusal({ id: "m", type: "mcp_tool_call", server: "github", tool: "create_issue", status: "in_progress" }, dir)).toMatch(/github: create_issue/);
    expect(codexGuestRefusal({ id: "w", type: "web_search", query: "x" }, dir)).toMatch(/search the web/);
    expect(codexGuestRefusal({ id: "f", type: "file_change", status: "completed", changes: [{ path: join(dir, ".env"), kind: "update" }] }, dir)).toMatch(/can't read or change/);
    expect(codexGuestRefusal({ id: "f", type: "file_change", status: "completed", changes: [{ path: join(dir, "src/App.tsx"), kind: "update" }] }, dir)).toBeUndefined();
    expect(codexGuestRefusal({ id: "a", type: "agent_message", text: "hi" }, dir)).toBeUndefined();
  });

  it("refuses a guest's run before a thread starts, on every platform", async () => {
    let started = 0;
    const codex: CodexLike = {
      startThread(...args) {
        started++;
        return stubCodex([{ type: "turn.completed" }]).startThread(...args);
      },
    };
    for (const mode of ["open", "scoped", undefined] as const) {
      await expect(new OpenAIAgent({ codex }).run({ ...guestTask(), ...(mode ? { mode } : {}) }, { cwd: dir })).rejects.toThrow(
        /can't run this as a guest's run: .*can't be stopped before a shell or file call.*was not started/,
      );
    }
    expect(started).toBe(0);
    // The host's own run still starts.
    const { sandbox: _guest, ...host } = guestTask();
    await new OpenAIAgent({ codex }).run(host, { cwd: dir });
    expect(started).toBe(1);
  });
});

/** A Cursor CLI stub: prints `lines`, then exits 0 (or stays up until killed when a line gets it stopped). */
function stubSpawn(lines: object[]): { spawn: CursorSpawner; seen: { env?: NodeJS.ProcessEnv; args?: string[]; killed: string[] } } {
  const seen: { env?: NodeJS.ProcessEnv; args?: string[]; killed: string[] } = { killed: [] };
  const spawn: CursorSpawner = (_cmd, args, opts) => {
    seen.env = opts.env;
    seen.args = args;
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
        seen.killed.push(signal);
        close(null, signal);
        return true;
      },
      on: ee.on.bind(ee) as CursorChild["on"],
    };
    setImmediate(() => {
      for (const l of lines) if (!closed) stdout.write(`${JSON.stringify(l)}\n`);
      setTimeout(() => close(0, null), 20);
    });
    return child;
  };
  return { spawn, seen };
}

const cursorCall = (key: string, path?: string) => ({ type: "tool_call", subtype: "started", call_id: `${key}-${path ?? ""}`, tool_call: { [key]: { args: path ? { path } : { command: "env" } } } });
const cursorResult = { type: "result", subtype: "success", is_error: false, result: "Done." };

describe("Cursor in a guest's run (#240)", () => {
  it("starts the CLI sandboxed, with the reduced env", () => {
    const env = { PATH: "/usr/bin", HOME: "/home/host", CURSOR_API_KEY: secret("cursor"), GITHUB_TOKEN: secret("github") };
    expect(cursorEnv(env, "guest")).toEqual({ PATH: "/usr/bin", HOME: "/home/host", CURSOR_API_KEY: env.CURSOR_API_KEY });
    expect(cursorEnv(env)).toBe(env);
    const args = cursorArgs(dir, "edit", "p");
    expect(args.join(" ")).toContain("--sandbox enabled");
    expect(args).not.toContain("--approve-mcps");
  });

  it("stops at a shell, search or web call, and at a secret file", () => {
    expect(cursorGuestRefusal({ key: "shellToolCall", tool: "shell" }, dir)).toMatch(/Cursor tried shell/);
    expect(cursorGuestRefusal({ key: "grepToolCall", tool: "grep", path: "src" }, dir)).toMatch(/Cursor tried grep/);
    expect(cursorGuestRefusal({ key: "webSearchToolCall", tool: "webSearch" }, dir)).toMatch(/only read and edit/);
    expect(cursorGuestRefusal({ key: "deleteToolCall", tool: "delete", path: "src/App.tsx" }, dir)).toMatch(/only read and edit/);
    expect(cursorGuestRefusal({ key: "readToolCall", tool: "read", path: ".env" }, dir)).toMatch(/can't read or change \.env/);
    expect(cursorGuestRefusal({ key: "readToolCall", tool: "read", path: "src/App.tsx" }, dir)).toBeUndefined();
    expect(cursorGuestRefusal({ key: "editToolCall", tool: "edit", path: "src/App.tsx" }, dir)).toBeUndefined();
  });

  it("refuses a guest's run before the CLI is spawned, on every platform", async () => {
    let spawned = 0;
    const ok = stubSpawn([cursorCall("readToolCall", "src/App.tsx"), cursorResult]);
    const spawn: CursorSpawner = (...args) => {
      spawned++;
      return ok.spawn(...args);
    };
    for (const mode of ["open", "scoped", undefined] as const) {
      await expect(new CursorAgent({ spawn, env: {} }).run({ ...guestTask(), ...(mode ? { mode } : {}) }, { cwd: dir })).rejects.toThrow(
        /can't run this as a guest's run: .*can't be stopped before a shell or file call.*was not started/,
      );
    }
    expect(spawned).toBe(0);
    expect(ok.seen.args).toBeUndefined();
  });
});

describe("FakeAgent in a guest's run (#240, INSPA_AGENT=fake)", () => {
  let before: string | undefined;
  beforeEach(() => {
    before = process.env.INSPA_AGENT;
    process.env.INSPA_AGENT = "fake";
  });
  afterEach(() => {
    if (before === undefined) delete process.env.INSPA_AGENT;
    else process.env.INSPA_AGENT = before;
  });

  it("reads the tries a prompt asks for", () => {
    expect(fakeToolTries("fake:try:Read:.env and fake:try:Bash, fake:try:Read:src/App.tsx")).toEqual([{ tool: "Read", path: ".env" }, { tool: "Bash" }, { tool: "Read", path: "src/App.tsx" }]);
  });

  it("gets a refused tool result for .env, and the step does not include it", async () => {
    const agent = getAgent();
    expect(agent).toBeInstanceOf(FakeAgent);
    const events: AgentEvent[] = [];
    const result = await agent.run(guestTask("make it pop fake:try:Read:.env fake:try:Bash fake:try:Read:src/App.tsx"), { cwd: dir, onEvent: (e) => events.push(e) });
    const tools = events.filter((e) => e.type === "tool");
    expect(tools.map((e) => e.message)).toEqual([
      expect.stringMatching(/^Read \.env: refused\. A guest's run can't read or change \.env/),
      expect.stringMatching(/^Bash: refused\. .*Bash is not allowed/),
      "Read src/App.tsx",
    ]);
    expect(result.changedFiles).toEqual(["src/App.tsx"]);
    expect(result.summary).toContain("(tools: refused Read .env, refused Bash, Read src/App.tsx)");
    // Nothing of the secret reached the result.
    const envText = await readFile(join(dir, ".env"), "utf8");
    const value = envText.split("=")[1]!.trim();
    expect(JSON.stringify({ result, events })).not.toContain(value);
  });

  it("reads .env in the host's own run, as Claude's guard allows", async () => {
    const events: AgentEvent[] = [];
    const { sandbox: _guest, ...host } = guestTask("make it pop fake:try:Read:.env");
    const result = await getAgent().run(host, { cwd: dir, onEvent: (e) => events.push(e) });
    expect(events.filter((e) => e.type === "tool").map((e) => e.message)).toEqual(["Read .env"]);
    expect(result.summary).toContain("(tools: Read .env)");
  });

  it("never writes a secret file in a guest's run", async () => {
    await mkdir(join(dir, ".git"), { recursive: true });
    await writeFile(join(dir, ".git", "App.tsx"), "export const x = <div />;\n");
    const task: EditTask = { prompt: "make it pop", context: { target: { file: ".git/App.tsx", line: 1 } }, sandbox: "guest", mode: "open" };
    await expect(new FakeAgent().run(task, { cwd: dir })).rejects.toThrow(/can't read or change/);
    expect(await readFile(join(dir, ".git", "App.tsx"), "utf8")).toBe("export const x = <div />;\n");
  });
});
