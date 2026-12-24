/** Codex reads files through its shell, so Inspa's own token file is left out by a permission profile. */
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { EditTask } from "./adapter.js";
import {
  codexKeyFileProfile,
  codexWindowsSandbox,
  OpenAIAgent,
  takesProfile,
  type CodexClientOptions,
  type CodexThreadOptions,
  type OpenAIAgentOptions,
} from "./openai.js";

let root: string;
let design: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "inspa-codex-key-")));
  design = join(root, ".inspa", "worktrees", "designs", "one");
  mkdirSync(design, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const running = () => writeFileSync(join(root, ".inspa", "server.json"), "{}");

async function started(executable?: string, more: Partial<OpenAIAgentOptions> = {}) {
  let client: CodexClientOptions | undefined;
  let thread: CodexThreadOptions | undefined;
  const agent = new OpenAIAgent({
    env: {},
    ...more,
    ...(executable ? { executable: () => executable } : {}),
    createCodex: (options) => {
      client = options;
      return {
        startThread: (t) => {
          thread = t;
          return {
            runStreamed: async () => ({
              events: (async function* () {
                yield { type: "turn.completed", usage: {} } as never;
              })(),
            }),
          };
        },
      };
    },
  });
  const task = { prompt: "x", context: { target: { file: "a.tsx", line: 1, column: 1 }, snippets: [] } } as unknown as EditTask;
  await agent.run(task, { cwd: design }).catch(() => undefined);
  return { client: client!, thread: thread! };
}

describe("codexKeyFileProfile", () => {
  it("leaves out the project's file for a run in a design's folder, and nothing when Inspa isn't running there", () => {
    expect(codexKeyFileProfile(design, "edit")).toBeUndefined();
    running();
    const file = JSON.stringify(join(root, ".inspa", "server.json"));
    expect(codexKeyFileProfile(design, "edit")).toEqual([
      'default_permissions="inspa-chat"',
      `permissions.inspa-chat={extends=":workspace",filesystem={":slash_tmp"="read",":tmpdir"="read",${file}="deny"}}`,
    ]);
    expect(codexKeyFileProfile(design, "plan")![1]).toBe(`permissions.inspa-chat={extends=":read-only",filesystem={${file}="deny"}}`);
  });

  it("leaves out a sign-in kept outside the project, once there is one", () => {
    const signIn = join(root, "github.json");
    expect(codexKeyFileProfile(design, "plan", [signIn])).toBeUndefined();
    writeFileSync(signIn, "{}");
    expect(codexKeyFileProfile(design, "plan", [signIn])![1]).toContain(`${JSON.stringify(signIn)}="deny"`);
  });

  it("is for a Codex that is known to hold it", () => {
    expect(["codex-cli 0.135.0", "codex-cli 0.167.0", "codex-cli 1.0.0"].map(takesProfile)).toEqual([true, true, true]);
    expect(["codex-cli 0.134.9", "", "codex"].map(takesProfile)).toEqual([false, false, false]);
  });
});

describe.skipIf(process.platform === "win32")("a Codex run while Inspa is running", () => {
  beforeEach(running);

  it("passes the profile and none of the older sandbox settings, which would switch it off", async () => {
    const { client, thread } = await started();
    expect(client.configOverrides).toEqual(codexKeyFileProfile(design, "edit"));
    expect(client.config).not.toHaveProperty("sandbox_workspace_write");
    expect(thread).not.toHaveProperty("sandboxMode");
    expect(thread).not.toHaveProperty("networkAccessEnabled");
  });

  it("keeps the older sandbox with an older Codex of the user's", async () => {
    const exe = join(root, "codex");
    writeFileSync(exe, "#!/bin/sh\necho codex-cli 0.130.0\n");
    chmodSync(exe, 0o755);
    const { client, thread } = await started(exe);
    expect(client.configOverrides).toBeUndefined();
    expect(client.config).toHaveProperty("sandbox_workspace_write");
    expect(thread).toMatchObject({ sandboxMode: "workspace-write", networkAccessEnabled: false });
  });
});

describe("Codex on Windows", () => {
  const config = (toml: string) => writeFileSync(join(root, "config.toml"), toml);
  const windows = () => started(undefined, { platform: "win32", env: { CODEX_HOME: root } });
  beforeEach(running);

  it("asks for the sandbox that can leave files out when the user never picked one: without any, Codex can't write a file", async () => {
    const { client, thread } = await windows();
    expect(client.config).toMatchObject({ windows: { sandbox: "elevated" } });
    expect(client.configOverrides).toEqual(codexKeyFileProfile(design, "edit"));
    expect(thread).not.toHaveProperty("sandboxMode");
  });

  it("keeps the one the user picked, and leaves Inspa's file out where that sandbox can", async () => {
    config('[windows]\nsandbox = "unelevated"\n');
    const plain = await windows();
    expect(plain.client.config).not.toHaveProperty("windows");
    expect(plain.client.configOverrides).toBeUndefined();

    config('model = "x"\r\n[windows]\r\nsandbox = "elevated"\r\n');
    const elevated = await windows();
    expect(elevated.client.config).not.toHaveProperty("windows");
    expect(elevated.client.configOverrides).toEqual(codexKeyFileProfile(design, "edit"));
    expect(elevated.thread).not.toHaveProperty("sandboxMode");
  });

  it("reads the choice from Codex's config, however it is written", () => {
    const read = (toml: string) => (config(toml), codexWindowsSandbox({ CODEX_HOME: root }));
    expect(read("windows.sandbox = 'elevated'\n")).toBe("elevated");
    expect(read('[ windows ] # mine\nsandbox="elevated"')).toBe("elevated");
    expect(read('[other]\nsandbox = "elevated"\n')).toBeUndefined();
    expect(read('[windows]\n# sandbox = "elevated"\n')).toBeUndefined();
  });
});
