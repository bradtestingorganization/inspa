import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ClaudeAgent,
  FakeAgent,
  INVENTORY_CAP,
  OpenAIAgent,
  buildClaudePrompt,
  checkToolUse,
  designReference,
  findFigmaMcpServer,
  findFigmaUrl,
  isFigmaReadTool,
  parseFigmaUrl,
  runEdit,
  type EditTask,
  type SdkMessage,
  withoutFigmaMcp,
} from "./index.js";

const FIXTURE = fileURLToPath(new URL("../test/fixtures/basic", import.meta.url));
const LINK = "https://www.figma.com/design/AbC123xyz/Invoices?node-id=12-34&t=abc";
const MCP_JSON = { mcpServers: { other: { type: "stdio", command: "x" }, figma: { type: "http", url: "https://mcp.figma.com/mcp" } } };

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "inspa-figma-"));
  await cp(FIXTURE, dir, { recursive: true });
  await mkdir(join(dir, "src/components"), { recursive: true });
  await writeFile(join(dir, "src/components/Card.tsx"), "export function Card() {\n  return <div />;\n}\n");
  await writeFile(join(dir, "src/components/Badge.tsx"), "export const Badge = () => <span />;\n");
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const task = (extra: Partial<EditTask> = {}): EditTask => ({
  prompt: `build this ${LINK}`,
  context: { target: { file: "src/App.tsx", line: 6, component: "App" }, tokens: [{ name: "--space-2", value: "8px" }] },
  ...extra,
});

describe("Figma links (#738)", () => {
  it("parses figma.com design links, with the node id in API form", () => {
    expect(parseFigmaUrl(LINK)).toEqual({ url: LINK, fileKey: "AbC123xyz", nodeId: "12:34" });
    expect(parseFigmaUrl("https://figma.com/file/K9/x")).toEqual({ url: "https://figma.com/file/K9/x", fileKey: "K9" });
    for (const bad of ["https://evil.com/design/K9/x", "https://www.figma.com/community/file/1", "ftp://figma.com/design/K9", "not a url", "https://figma.com.evil.com/design/K9"]) {
      expect(parseFigmaUrl(bad), bad).toBeNull();
    }
  });

  it("finds the first link in a prompt, without trailing punctuation", () => {
    expect(findFigmaUrl(`Make it like ${LINK}.`)?.nodeId).toBe("12:34");
    expect(findFigmaUrl("make it pop")).toBeNull();
  });

  it("finds the project's Figma MCP server in .mcp.json", async () => {
    expect(findFigmaMcpServer(dir)).toBeNull();
    await writeFile(join(dir, ".mcp.json"), "{ not json");
    expect(findFigmaMcpServer(dir)).toBeNull();
    await writeFile(join(dir, ".mcp.json"), JSON.stringify(MCP_JSON));
    expect(findFigmaMcpServer(dir)).toEqual({ server: "figma", config: MCP_JSON.mcpServers.figma });
  });

  it("only lets the agent use the Figma server's read-only get_* tools", () => {
    expect(isFigmaReadTool("mcp__figma__get_design_context", "figma")).toBe(true);
    expect(isFigmaReadTool("mcp__figma__create_frame", "figma")).toBe(false);
    expect(isFigmaReadTool("mcp__other__get_design_context", "figma")).toBe(false);
    expect(checkToolUse("mcp__figma__get_screenshot", { nodeId: "12:34" }, dir, "figma").behavior).toBe("allow");
    expect(checkToolUse("mcp__figma__get_screenshot", { nodeId: "12:34" }, dir).behavior).toBe("deny");
    expect(checkToolUse("Bash", { command: "ls" }, dir, "figma").behavior).toBe("deny");
  });
});

describe("designReference (#738)", () => {
  it("is empty for an ordinary prompt", () => {
    expect(designReference(dir, "make it pop", false)).toEqual({});
  });

  it("adds the link, the MCP server and the component inventory", async () => {
    await writeFile(join(dir, ".mcp.json"), JSON.stringify(MCP_JSON));
    const ref = designReference(dir, `build ${LINK}`, false);
    expect(ref.figma).toMatchObject({ fileKey: "AbC123xyz", nodeId: "12:34", mcp: { server: "figma" } });
    expect(ref.components?.map((c) => c.name).sort()).toEqual(["Badge", "Card"]);
    expect(ref.componentsTotal).toBe(2);
  });

  it("adds the inventory for an attached image without a link", () => {
    const ref = designReference(dir, "build this screen", true);
    expect(ref.figma).toBeUndefined();
    expect(ref.componentsTotal).toBe(2);
  });

  it("caps the inventory", async () => {
    for (let i = 0; i < INVENTORY_CAP + 5; i++) await writeFile(join(dir, `src/components/C${i}.tsx`), `export function C${i}() {}\n`);
    const ref = designReference(dir, LINK, false);
    expect(ref.components).toHaveLength(INVENTORY_CAP);
    expect(ref.componentsTotal).toBe(INVENTORY_CAP + 7);
  });
});

describe("agent prompts for a Figma frame (#738)", () => {
  const components = [{ name: "Card", file: "src/components/Card.tsx", line: 1 }];

  it("tells Claude to read the frame through the Figma MCP server and map it to the components", () => {
    const prompt = buildClaudePrompt(
      task({ figma: { url: LINK, fileKey: "AbC123xyz", nodeId: "12:34", mcp: { server: "figma", config: {} } }, components, componentsTotal: 1 }),
    );
    expect(prompt).toContain('mcp__figma__get_design_context with nodeId "12:34"');
    expect(prompt).toContain("- Card (src/components/Card.tsx:1)");
    expect(prompt).toContain("Map each part of the design to one of these components");
    expect(prompt).toContain("Design Check flags off-system values");
  });

  it("falls back to the attached image without an MCP server", () => {
    const withImage = buildClaudePrompt(
      task({ figma: { url: LINK, fileKey: "AbC123xyz" }, images: [{ mediaType: "image/png", data: "AA==" }], components, componentsTotal: 3 }),
    );
    expect(withImage).toContain("work from the attached image of the frame");
    expect(withImage).not.toContain("mcp__");
    expect(withImage).toContain("shared components (1 of 3)");
    expect(buildClaudePrompt(task({ figma: { url: LINK, fileKey: "AbC123xyz" } }))).toContain("cannot see the design");
  });

  it("withoutFigmaMcp drops only the MCP hint, for adapters that don't load .mcp.json (Codex, Cursor)", () => {
    const t = task({ figma: { url: LINK, fileKey: "AbC123xyz", mcp: { server: "figma", config: {} } } });
    const stripped = withoutFigmaMcp(t);
    expect(stripped.figma).toEqual({ url: LINK, fileKey: "AbC123xyz" });
    expect(t.figma?.mcp).toBeDefined();
    const plain = task();
    expect(withoutFigmaMcp(plain)).toBe(plain);
  });

  it("says nothing about Figma or inventories for an ordinary edit", () => {
    const prompt = buildClaudePrompt(task({ prompt: "make it pop" }));
    expect(prompt).not.toMatch(/Figma|shared components/);
  });

  it("loads the Figma MCP server for the Claude run and allows its read tools", async () => {
    let options: Record<string, unknown> = {};
    const decisions: string[] = [];
    const query = (params: { prompt: unknown; options: Record<string, unknown> }) => {
      options = params.options;
      const canUseTool = params.options.canUseTool as (n: string, i: Record<string, unknown>) => Promise<{ behavior: string }>;
      return (async function* (): AsyncGenerator<SdkMessage> {
        decisions.push((await canUseTool("mcp__figma__get_design_context", { nodeId: "12:34" })).behavior);
        decisions.push((await canUseTool("mcp__figma__delete_file", {})).behavior);
        yield { type: "result", subtype: "success", result: "Built it." };
      })();
    };
    const config = { type: "http", url: "https://mcp.figma.com/mcp" };
    await new ClaudeAgent({ query }).run(task({ figma: { url: LINK, fileKey: "AbC123xyz", nodeId: "12:34", mcp: { server: "figma", config } } }), { cwd: dir });
    expect(options.mcpServers).toEqual({ figma: config });
    expect(decisions).toEqual(["allow", "deny"]);

    // Without a Figma server, no MCP servers are added.
    await new ClaudeAgent({ query }).run(task(), { cwd: dir });
    expect(options.mcpServers).toBeUndefined();
  });

  it("does not tell Codex about the Claude Code MCP server", async () => {
    let seen = "";
    const agent = new OpenAIAgent({
      codex: {
        startThread: () => ({
          runStreamed: async (input: unknown) => {
            seen = String(input);
            return { events: (async function* () {})() };
          },
        }),
      },
    } as never);
    await agent.run(task({ figma: { url: LINK, fileKey: "AbC123xyz", mcp: { server: "figma", config: {} } } }), { cwd: dir }).catch(() => {});
    expect(seen).toContain("Figma");
    expect(seen).not.toContain("mcp__figma");
  });
});

describe("runEdit with a Figma link (#738)", () => {
  it("passes the link, MCP server and inventory to the agent (fake agent, no Figma calls)", async () => {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
    await writeFile(join(dir, ".mcp.json"), JSON.stringify(MCP_JSON));
    git("init", "-q");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
    const job = runEdit({ root: dir, selection: { src: "src/App.tsx:7:7", component: "App" }, prompt: `build ${LINK}`, agent: new FakeAgent() });
    const done = await job.result;
    expect(done.type).toBe("done");
    if (done.type !== "done") throw new Error("edit failed");
    expect(done.summary).toContain("(Figma frame 12:34 via MCP server figma) (with 2 components)");
    // Design Check ran on the result, as for every edit.
    expect(Array.isArray(done.findings)).toBe(true);
    expect(await readFile(join(dir, "src/App.tsx"), "utf8")).toContain("data-inspa-edit");
  });
});
