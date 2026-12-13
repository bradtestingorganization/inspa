import { describe, expect, it } from "vitest";
import { assemblePlugin, checkPluginShape, publishedCommandLine, publishedServer } from "./build-claude-plugin.mjs";
import { mcpbManifest } from "./build-mcpb.mjs";

const skill = (name) => `---\nname: ${name}\ndescription: Use it.\n---\n\nBody.\n`;
const hooks = { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "npx inspa hook pre-shell --agent claude" }] }] };
const initFiles = {
  ".mcp.json": JSON.stringify({ mcpServers: { inspa: { command: "npx", args: ["inspa", "mcp"] } } }),
  ".claude/settings.json": JSON.stringify({ hooks }),
  ".claude/skills/inspa/SKILL.md": skill("inspa"),
  ".claude/skills/inspa-ui-edit/SKILL.md": skill("inspa-ui-edit"),
  ".claude/commands/design-screen.md": "Design a screen.\n",
};
const meta = { version: "0.2.0", license: "FSL-1.1-ALv2" };

describe("Claude Code plugin build (#1479)", () => {
  it("maps what init --agent claude writes into the plugin layout", () => {
    const out = assemblePlugin(initFiles, meta);
    expect(Object.keys(out).sort()).toEqual([
      ".claude-plugin/marketplace.json",
      ".claude-plugin/plugin.json",
      ".mcp.json",
      "commands/design-screen.md",
      "hooks/hooks.json",
      "skills/inspa-ui-edit/SKILL.md",
      "skills/inspa/SKILL.md",
    ]);
    expect(JSON.parse(out[".mcp.json"])).toEqual(JSON.parse(initFiles[".mcp.json"]));
    expect(JSON.parse(out["hooks/hooks.json"])).toEqual({ hooks });
    expect(JSON.parse(out[".claude-plugin/plugin.json"])).toMatchObject({ name: "inspa", version: "0.2.0" });
    expect(JSON.parse(out[".claude-plugin/marketplace.json"]).plugins).toEqual([expect.objectContaining({ name: "inspa", source: "./" })]);
    expect(checkPluginShape(out)).toEqual([]);
  });

  it("fails the build on a file it doesn't map, so the plugin can't fall behind init", () => {
    expect(() => assemblePlugin({ ...initFiles, ".claude/output-styles/x.md": "x" }, meta)).toThrow(/output-styles\/x\.md/);
    expect(() => assemblePlugin({ ...initFiles, ".claude/settings.json": JSON.stringify({ hooks, permissions: {} }) }, meta)).toThrow(/permissions/);
  });

  it("ships the published `inspa` command when init wrote the build machine's node and bin paths (#1954)", () => {
    // What init writes when inspa isn't on PATH, as on the CI runner (#1915's run): `<node> <…>/bin/inspa.js <sub>`.
    const node = "/opt/hostedtoolcache/node/22.23.5/x64/bin/node";
    const bin = "/home/runner/work/inspa/inspa/packages/cli/bin/inspa.js";
    const machine = {
      ...initFiles,
      ".mcp.json": JSON.stringify({ mcpServers: { inspa: { command: node, args: [bin, "mcp"] } } }),
      ".claude/settings.json": JSON.stringify({
        hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: `${node} ${bin} hook pre-shell --agent claude` }] }] },
      }),
    };
    const out = assemblePlugin(machine, meta);
    expect(JSON.parse(out[".mcp.json"])).toEqual({ mcpServers: { inspa: { command: "inspa", args: ["mcp"] } } });
    expect(JSON.parse(out["hooks/hooks.json"]).hooks.PreToolUse[0].hooks[0].command).toBe("inspa hook pre-shell --agent claude");
    expect(Object.values(out).join("\n")).not.toContain("/opt/hostedtoolcache");
    expect(checkPluginShape(out)).toEqual([]);
  });

  it("rewrites quoted and Windows launchers, and leaves every other command alone", () => {
    const win = { command: "C:\\Program Files\\nodejs\\node.exe", args: ["C:\\src\\inspa\\packages\\cli\\bin\\inspa.js", "mcp"] };
    expect(publishedServer(win)).toEqual({ command: "inspa", args: ["mcp"] });
    expect(publishedServer({ command: "npx", args: ["inspa", "mcp"] })).toEqual({ command: "npx", args: ["inspa", "mcp"] });
    expect(publishedServer({ command: "node", args: ["other.js", "mcp"] })).toEqual({ command: "node", args: ["other.js", "mcp"] });
    expect(publishedCommandLine('"/Users/a b/.nvm/node" "/Users/a b/inspa/bin/inspa.js" hook post-edit --agent claude')).toBe(
      "inspa hook post-edit --agent claude",
    );
    expect(publishedCommandLine("npx inspa hook pre-shell --agent claude")).toBe("npx inspa hook pre-shell --agent claude");
  });

  it("catches a plugin that still carries a path on the build machine", () => {
    const out = assemblePlugin(initFiles, meta);
    out[".mcp.json"] = JSON.stringify({ mcpServers: { inspa: { command: "/usr/local/bin/inspa", args: ["mcp"] } } });
    out["hooks/hooks.json"] = JSON.stringify({
      hooks: { PreToolUse: [{ hooks: [{ type: "command", command: "/usr/local/bin/inspa hook pre-shell" }] }] },
    });
    expect(checkPluginShape(out)).toEqual([expect.stringMatching(/\.mcp\.json: .*build machine/), expect.stringMatching(/hooks\.json: .*build machine/)]);
  });

  it("catches a plugin whose server isn't inspa mcp or whose skills lack front matter", () => {
    const out = assemblePlugin(initFiles, meta);
    out[".mcp.json"] = JSON.stringify({ mcpServers: { inspa: { command: "node", args: ["other.js"] } } });
    out["skills/inspa/SKILL.md"] = "no front matter";
    const problems = checkPluginShape(out);
    expect(problems).toEqual([expect.stringMatching(/not inspa mcp/), expect.stringMatching(/skills\/inspa\/SKILL\.md/)]);
  });

  it("catches this machine's Node and checkout paths in .mcp.json or a hook (the plugin runs on other machines; ON-7b)", () => {
    const out = assemblePlugin(initFiles, meta);
    const local = ["/usr/bin/node", "/home/me/inspa/packages/cli/bin/inspa.js"];
    out[".mcp.json"] = JSON.stringify({ mcpServers: { inspa: { command: local[0], args: [local[1], "mcp"] } } });
    const hook = { type: "command", command: `${local.join(" ")} hook pre-shell --agent claude` };
    out["hooks/hooks.json"] = JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [hook] }] } });
    expect(checkPluginShape(out)).toEqual([expect.stringMatching(/not inspa mcp/), expect.stringMatching(/PreToolUse hook runs .*, not inspa hook/)]);
  });
});

describe(".mcpb manifest (#1479)", () => {
  it("runs the launcher with the project folder the user picks", () => {
    const m = mcpbManifest({ version: "0.2.0" });
    expect(m.server).toMatchObject({ type: "node", entry_point: "server/index.js" });
    expect(m.server.mcp_config.args).toEqual(["${__dirname}/server/index.js", "--root", "${user_config.project_folder}"]);
    expect(m.user_config.project_folder).toMatchObject({ type: "directory", required: true });
  });
});
