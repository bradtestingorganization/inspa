/** The chat's agent gets the tools of Inspa's MCP server that only look, and no other. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { EditTask, RunOptions } from "./adapter.js";
import { ClaudeAgent } from "./claude.js";
import { checkToolUse } from "./claude-tools.js";
import { LOOK_TOOLS } from "./look-tools.js";
import { OpenAIAgent, type CodexClientOptions } from "./openai.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "inspa-look-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const look = { command: "node", args: ["inspa.js", "mcp", "--root", "/app"] };
const args = (tools: readonly string[]) => [...look.args, "--tools", tools.join(",")];
const task = (extra: object = {}) =>
  ({ prompt: "x", context: { target: { file: "a.tsx", line: 1, column: 1 }, snippets: [] }, ...extra }) as unknown as EditTask;

describe("checkToolUse", () => {
  it("lets a run look, a scoped one too, and refuses what changes, records or prints a file", () => {
    const scope = { tools: ["Read", "Edit"], files: ["a.tsx"] };
    for (const t of LOOK_TOOLS) {
      expect(checkToolUse(`mcp__inspa_app__${t}`, {}, dir).behavior).toBe("allow");
      expect(checkToolUse(`mcp__inspa_app__${t}`, {}, dir, scope).behavior).toBe("allow");
    }
    for (const t of ["edit_styles", "record_step", "make_options", "pick_option", "handoff", "claim_scope", "reply_comment", "resolve_element"]) {
      expect(checkToolUse(`mcp__inspa_app__${t}`, {}, dir).behavior).toBe("deny");
      expect(checkToolUse(`mcp__inspa__${t}`, {}, dir).behavior).toBe("deny");
    }
  });
});

describe("a Claude run", () => {
  const options = async (opts: Partial<RunOptions>, t = task()) => {
    let seen: Record<string, unknown> = {};
    const query = ((q: { options: Record<string, unknown> }) => {
      seen = q.options;
      return (async function* () {
        yield { type: "result", subtype: "success", result: "Done" };
      })();
    }) as never;
    await new ClaudeAgent({ query }).run(t, { cwd: dir, ...opts }).catch(() => undefined);
    return seen;
  };

  it("gets the looking tools and no server of the project's own", async () => {
    const seen = await options({ look });
    expect(seen.mcpServers).toEqual({ inspa_app: { type: "stdio", command: "node", args: args(LOOK_TOOLS) } });
    expect(seen.strictMcpConfig).toBe(true);
  });

  it("gets none where no app is open", async () => {
    expect((await options({})).mcpServers).toBeUndefined();
  });
});

describe("a Codex run", () => {
  const config = async (opts: Partial<RunOptions>) => {
    let client: CodexClientOptions | undefined;
    const createCodex = (o: CodexClientOptions) => {
      client = o;
      return { startThread: () => ({ runStreamed: async () => ({ events: (async function* () {})() }) }) };
    };
    await new OpenAIAgent({ env: {}, createCodex }).run(task(), { cwd: dir, ...opts }).catch(() => undefined);
    return client!.config.mcp_servers;
  };

  it("gets the looking tools without an approval, and the question only when someone can answer", async () => {
    expect((await config({ look }))!.inspa).toMatchObject({ args: args(LOOK_TOOLS), enabled_tools: [...LOOK_TOOLS], default_tools_approval_mode: "approve" });
    const asks = await config({ look, ask: async () => "Navy" });
    expect(asks!.inspa!.enabled_tools).toEqual([...LOOK_TOOLS, "ask_designer"]);
    expect(await config({})).toBeUndefined();
  });
});
