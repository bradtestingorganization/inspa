import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseArgs, UsageError } from "./args.js";
import { HELP, run } from "./index.js";
import {
  A11Y_REVIEW_SKILL,
  CODEX_HOOKS_TOML,
  codexToml,
  hookCommand,
  isInspaHookCommand,
  isInspaMcpEntry,
  HARNESS_SKILLS,
  mcpServerEntry,
  UI_EDIT_SKILL,
  claudeHooksChange,
  claudePluginOn,
  codexHooksChange,
  cursorHooksChange,
  cursorRuleFile,
  detectAgents,
  planAgent,
  renderChange,
  runInitAgent,
  skillFile,
  type InitAgentOptions,
} from "./init-agent.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "inspa-init-agent-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Run `init --agent`, confirmed up front (`yes`) unless the test says otherwise. */
async function initAgent(opts: InitAgentOptions) {
  let out = "";
  let err = "";
  const code = await runInitAgent({ out: (t) => (out += t), err: (t) => (err += t) }, dir, { yes: true, ...opts });
  return { code, out, err };
}

const read = (rel: string) => readFileSync(join(dir, rel), "utf8");
const json = (rel: string) => JSON.parse(read(rel)) as Record<string, unknown>;
/** Every file under the temp folder, relative, sorted. */
function tree(at = ""): string[] {
  return readdirSync(join(dir, at), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? tree(join(at, e.name)) : [join(at, e.name)]))
    .sort();
}

describe("inspa init --agent claude", () => {
  it("writes nothing when Inspa's plugin is on, still takes out what it wrote before, and a plugin turned off here doesn't count", async () => {
    const settings = (rel: string, on: boolean) => {
      mkdirSync(join(dir, rel, ".."), { recursive: true });
      writeFileSync(join(dir, rel), JSON.stringify({ enabledPlugins: { "inspa@inspa": on } }));
    };
    await initAgent({ agent: "claude" });
    settings(".claude/settings.local.json", true);
    const before = tree();
    const again = await initAgent({ agent: "claude" });
    expect(again).toMatchObject({ code: 0, err: "" });
    expect(again.out).toContain("plugin is on");
    expect(again.out).toContain("inspa init --agent claude --remove");
    expect(tree()).toEqual(before);
    await initAgent({ agent: "claude", remove: true });
    expect(tree()).toEqual([".claude/settings.local.json"]);
    expect((await initAgent({ agent: "claude" })).out).not.toContain("--remove");
    expect(tree()).toEqual([".claude/settings.local.json"]);

    settings("home/settings.json", true);
    settings(".claude/settings.local.json", false);
    expect(claudePluginOn(dir, join(dir, "home"))).toBe(false);
    rmSync(join(dir, ".claude/settings.local.json"));
    expect(claudePluginOn(dir, join(dir, "home"))).toBe(true);
  });

  it("writes .mcp.json and the skill on a fresh folder, and says what to do next", async () => {
    const r = await initAgent({ agent: "claude" });
    expect(r.code).toBe(0);
    expect(JSON.parse(read(".mcp.json"))).toEqual({ mcpServers: { inspa: mcpServerEntry() } });
    const skill = read(".claude/skills/inspa/SKILL.md");
    expect(skill).toMatch(/^---\nname: inspa\n/);
    for (const tool of ["resolve_element", "check", "screenshot", "handoff"]) expect(skill).toContain(tool);
    expect(skill).toContain("Always run `check` before `handoff`");
    expect(r.out).toContain("Created .mcp.json");
    expect(r.out).toContain("Created .claude/skills/inspa/SKILL.md");
    expect(r.out).toContain("restart Claude Code");
    expect(r.out).toContain("inspa.resolve_element");
    expect(r.out).toContain(".inspa/rules.md");
  });

  it("is idempotent: a second run leaves every file byte-identical", async () => {
    await initAgent({ agent: "claude" });
    const files = tree();
    const before = files.map(read);
    const r = await initAgent({ agent: "claude" });
    expect(r.code).toBe(0);
    expect(r.out).toContain("nothing to change");
    expect(r.out).not.toContain("Created");
    expect(r.out).not.toContain("would write");
    expect(tree()).toEqual(files);
    expect(files.map(read)).toEqual(before);
  });

  it("merges into an existing .mcp.json, keeping other servers and keys", async () => {
    const existing = { other: true, mcpServers: { github: { command: "gh-mcp", args: ["--x"], env: { A: "1" } } } };
    writeFileSync(join(dir, ".mcp.json"), JSON.stringify(existing));
    const r = await initAgent({ agent: "claude" });
    expect(r.code).toBe(0);
    expect(r.out).toContain("Updated .mcp.json");
    expect(JSON.parse(read(".mcp.json"))).toEqual({ ...existing, mcpServers: { ...existing.mcpServers, inspa: mcpServerEntry() } });
    const after = read(".mcp.json");
    await initAgent({ agent: "claude" });
    expect(read(".mcp.json")).toBe(after);
  });

  it("keeps a customised inspa entry and an edited skill", async () => {
    const custom = JSON.stringify({ mcpServers: { inspa: { command: "node", args: ["x.js", "mcp"] } } });
    writeFileSync(join(dir, ".mcp.json"), custom);
    mkdirSync(join(dir, ".claude/skills/inspa"), { recursive: true });
    writeFileSync(join(dir, ".claude/skills/inspa/SKILL.md"), "mine\n");
    const r = await initAgent({ agent: "claude" });
    expect(r.code).toBe(0);
    expect(read(".mcp.json")).toBe(custom);
    expect(read(".claude/skills/inspa/SKILL.md")).toBe("mine\n");
    expect(r.out).toContain("left as is");
  });

  it("refuses malformed JSON and never overwrites it", async () => {
    for (const bad of ["{ not json", "[1,2]", '{"mcpServers": []}']) {
      writeFileSync(join(dir, ".mcp.json"), bad);
      const r = await initAgent({ agent: "claude" });
      expect(r.code).toBe(1);
      expect(r.err).toMatch(/Not changed/);
      expect(read(".mcp.json")).toBe(bad);
    }
    expect(existsSync(join(dir, ".claude"))).toBe(false);
  });
});

describe("inspa init --agent cursor", () => {
  it("writes .cursor/mcp.json and .cursor/rules/inspa.mdc, idempotently", async () => {
    const r = await initAgent({ agent: "cursor" });
    expect(r.code).toBe(0);
    expect(JSON.parse(read(".cursor/mcp.json"))).toEqual({ mcpServers: { inspa: mcpServerEntry() } });
    const rule = read(".cursor/rules/inspa.mdc");
    expect(rule).toMatch(/^---\ndescription: /);
    expect(rule).toContain("Always run `check` before `handoff`");
    expect(existsSync(join(dir, ".mcp.json"))).toBe(false);
    const before = [read(".cursor/mcp.json"), rule];
    expect((await initAgent({ agent: "cursor" })).code).toBe(0);
    expect([read(".cursor/mcp.json"), read(".cursor/rules/inspa.mdc")]).toEqual(before);
  });
});

describe("inspa init --agent codex", () => {
  it("prints the config.toml snippets and leaves AGENTS.md alone by default", async () => {
    const r = await initAgent({ agent: "codex" });
    expect(r.code).toBe(0);
    expect(r.out).toContain(codexToml());
    const { command, args } = mcpServerEntry();
    expect(codexToml()).toBe(`[mcp_servers.inspa]\ncommand = ${JSON.stringify(command)}\nargs = [${args.map((a) => JSON.stringify(a)).join(", ")}]\n`);
    expect(r.out).toContain(CODEX_HOOKS_TOML);
    expect(r.out).toContain("~/.codex/config.toml");
    expect(r.out).toContain("--write-agents-md");
    expect(existsSync(join(dir, "AGENTS.md"))).toBe(false);
  });

  it("--write-agents-md appends the guidance once, keeping what's there", async () => {
    writeFileSync(join(dir, "AGENTS.md"), "# Rules\nBe nice.\n");
    expect((await initAgent({ agent: "codex", writeAgentsMd: true })).code).toBe(0);
    const after = read("AGENTS.md");
    expect(after.startsWith("# Rules\nBe nice.\n\n")).toBe(true);
    expect(after).toContain("## Inspa");
    expect(after).toContain("Always run `check` before `handoff`");
    await initAgent({ agent: "codex", writeAgentsMd: true });
    expect(read("AGENTS.md")).toBe(after);
  });
});

// The harness pack (#1380). The three hook formats are written from the vendors' documentation
// as known when this was built and are NOT verified against their current docs: these tests pin
// the exact files, so a format fix is one edit here and one in the writer.
describe("hook config, one writer per agent (#1380)", () => {
  it("claude: .claude/settings.json, nested matcher + hooks entries", async () => {
    await initAgent({ agent: "claude" });
    expect(read(".claude/settings.json")).toBe(
      `${JSON.stringify(
        {
          hooks: {
            PreToolUse: [
              { matcher: "Edit|MultiEdit|Write|NotebookEdit", hooks: [{ type: "command", command: hookCommand("pre-edit", "claude") }] },
              { matcher: "Bash", hooks: [{ type: "command", command: hookCommand("pre-shell", "claude") }] },
            ],
            PostToolUse: [{ matcher: "Edit|MultiEdit|Write", hooks: [{ type: "command", command: hookCommand("post-edit", "claude"), timeout: 60 }] }],
          },
        },
        null,
        2,
      )}\n`,
    );
  });

  it("codex: .codex/hooks.json, the same nested shape with apply_patch", async () => {
    await initAgent({ agent: "codex" });
    expect(read(".codex/hooks.json")).toBe(
      `${JSON.stringify(
        {
          hooks: {
            PreToolUse: [
              { matcher: "apply_patch|Edit|Write", hooks: [{ type: "command", command: hookCommand("pre-edit", "codex") }] },
              { matcher: "Bash", hooks: [{ type: "command", command: hookCommand("pre-shell", "codex") }] },
            ],
            PostToolUse: [{ matcher: "apply_patch|Edit|Write", hooks: [{ type: "command", command: hookCommand("post-edit", "codex"), timeout: 60 }] }],
          },
        },
        null,
        2,
      )}\n`,
    );
  });

  it("cursor: .cursor/hooks.json, version 1 and a flat list per event", async () => {
    await initAgent({ agent: "cursor" });
    expect(read(".cursor/hooks.json")).toBe(
      `${JSON.stringify(
        {
          version: 1,
          hooks: {
            preToolUse: [{ command: hookCommand("pre-edit", "cursor"), matcher: "Write|Edit|Delete" }],
            beforeShellExecution: [{ command: hookCommand("pre-shell", "cursor") }],
            afterFileEdit: [{ command: hookCommand("format", "cursor") }],
            postToolUse: [{ command: hookCommand("check", "cursor"), matcher: "Write|Edit" }],
          },
        },
        null,
        2,
      )}\n`,
    );
  });

  it("keeps the user's own hooks and settings, and adds each hook once", async () => {
    const mine = {
      permissions: { allow: ["Bash(npm test)"] },
      hooks: {
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "./scripts/audit.sh" }] }],
        Stop: [{ hooks: [{ type: "command", command: "say done" }] }],
      },
    };
    mkdirSync(join(dir, ".claude"));
    writeFileSync(join(dir, ".claude/settings.json"), JSON.stringify(mine));
    await initAgent({ agent: "claude" });
    const doc = json(".claude/settings.json") as typeof mine & { hooks: Record<string, unknown[]> };
    expect(doc.permissions).toEqual(mine.permissions);
    expect(doc.hooks.Stop).toEqual(mine.hooks.Stop);
    expect(doc.hooks.PreToolUse![0]).toEqual(mine.hooks.PreToolUse[0]);
    expect(doc.hooks.PreToolUse).toHaveLength(3);
    expect(doc.hooks.PostToolUse).toHaveLength(1);
    const after = read(".claude/settings.json");
    await initAgent({ agent: "claude" });
    expect(read(".claude/settings.json")).toBe(after);
  });

  it("a hook the user re-tuned (same command, their matcher) is left as it is", async () => {
    await initAgent({ agent: "cursor" });
    const doc = json(".cursor/hooks.json") as { hooks: Record<string, Array<Record<string, string>>> };
    doc.hooks.preToolUse![0]!.matcher = "Write";
    writeFileSync(join(dir, ".cursor/hooks.json"), JSON.stringify(doc, null, 2));
    const tuned = read(".cursor/hooks.json");
    await initAgent({ agent: "cursor" });
    expect(read(".cursor/hooks.json")).toBe(tuned);
  });

  it("refuses malformed hook files, and then writes nothing at all", async () => {
    for (const [file, agent, bad] of [
      [".claude/settings.json", "claude", "{ nope"],
      [".claude/settings.json", "claude", '{"hooks": []}'],
      [".claude/settings.json", "claude", '{"hooks": {"PreToolUse": {}}}'],
      [".cursor/hooks.json", "cursor", '{"hooks": {"afterFileEdit": "x"}}'],
      [".codex/hooks.json", "codex", "[]"],
    ] as const) {
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(join(dir, file, ".."), { recursive: true });
      writeFileSync(join(dir, file), bad);
      const r = await initAgent({ agent });
      expect(r.code, `${file}: ${bad}`).toBe(1);
      expect(r.err).toMatch(/Not changed/);
      expect(tree()).toEqual([file]);
      expect(read(file)).toBe(bad);
    }
  });

  it("the writers are pure plans: nothing is written until the plan is applied", () => {
    for (const change of [claudeHooksChange(dir), codexHooksChange(dir), cursorHooksChange(dir)]) {
      expect(change).toMatchObject({ outcome: "created", before: null, what: "hooks" });
      expect(change.path.startsWith(dir)).toBe(true);
    }
    expect(tree()).toEqual([]);
  });
});

describe("the two skills (#1380)", () => {
  it("the front matter is valid YAML: one-line plain values with no colon-space, hash or quote to trip a parser", () => {
    for (const s of HARNESS_SKILLS) {
      expect(s.name).toMatch(/^[a-z][a-z0-9-]+$/);
      expect(s.description, s.name).not.toMatch(/: |\n| #|^[-?:,[\]{}#&*!|>'"%@`]/);
    }
  });

  it("claude and codex get SKILL.md files, cursor gets rules", async () => {
    await initAgent({ agent: "claude" });
    await initAgent({ agent: "codex" });
    await initAgent({ agent: "cursor" });
    for (const s of HARNESS_SKILLS) {
      expect(read(`.claude/skills/${s.name}/SKILL.md`)).toBe(skillFile(s));
      expect(read(`.codex/skills/${s.name}/SKILL.md`)).toBe(skillFile(s));
      expect(read(`.cursor/rules/${s.name}.mdc`)).toBe(cursorRuleFile(s));
    }
    expect(HARNESS_SKILLS.map((s) => s.name)).toEqual(["inspa-ui-edit", "inspa-a11y-review"]);
  });

  it("a skill file has name and description front matter, a rule has description and alwaysApply", () => {
    expect(skillFile(UI_EDIT_SKILL)).toMatch(/^---\nname: inspa-ui-edit\ndescription: Make a scoped UI change[^\n]+\n---\n\n# Scoped UI edit\n/);
    expect(cursorRuleFile(A11Y_REVIEW_SKILL)).toMatch(/^---\ndescription: Review a screen[^\n]+\nalwaysApply: false\n---\n\n# Accessibility review\n/);
  });

  it("the scoped edit names its scope, the tokens, the house rules and the check; the review reports first", () => {
    for (const phrase of [
      "resolve_element",
      "Name the scope",
      "list_tokens",
      ".inspa/rules.md",
      "inspa.check",
      "do not start, stop or restart the dev server",
    ]) {
      expect(UI_EDIT_SKILL.body).toContain(phrase);
    }
    for (const phrase of ["Review and report", "4.5:1", "aria-label", "Keyboard", "WCAG criterion"]) expect(A11Y_REVIEW_SKILL.body).toContain(phrase);
  });
});

describe("the diff is shown and confirmed first (#1380)", () => {
  const collect = () => {
    const o = { out: "", err: "", asked: [] as string[] };
    return { o, io: { out: (t: string) => (o.out += t), err: (t: string) => (o.err += t) } };
  };

  it("shows every file it would write before asking, and writes nothing on a no", async () => {
    const { o, io } = collect();
    const code = await runInitAgent(io, dir, {
      agent: "claude",
      confirm: async (q) => {
        o.asked.push(q);
        // The whole plan is on screen before the question.
        expect(o.out).toContain("Inspa for claude would write:");
        expect(o.out).toContain("  create .mcp.json (inspa MCP server)");
        expect(o.out).toContain('    +     "inspa": {');
        expect(o.out).toContain("  create .claude/settings.json (hooks)");
        expect(o.out).toContain("  create .claude/skills/inspa-ui-edit/SKILL.md (skill)");
        expect(tree()).toEqual([]);
        return false;
      },
    });
    expect(code).toBe(1);
    expect(o.asked).toEqual(["Write these 5 files? [y/N] "]);
    expect(o.err).toContain("nothing was changed");
    expect(tree()).toEqual([]);
  });

  it("writes on a yes", async () => {
    const { o, io } = collect();
    expect(await runInitAgent(io, dir, { agent: "cursor", confirm: async () => true })).toBe(0);
    expect(o.out).toContain("Created .cursor/hooks.json (hooks)");
    expect(tree()).toHaveLength(5);
  });

  it("with nobody to ask and no --yes, it shows the plan, writes nothing and says how to confirm", async () => {
    const { o, io } = collect();
    expect(await runInitAgent(io, dir, { agent: "claude" })).toBe(1);
    expect(o.out).toContain("would write:");
    expect(o.err).toContain("pass --yes");
    expect(tree()).toEqual([]);
  });

  it("does not ask when there is nothing to change", async () => {
    await initAgent({ agent: "claude" });
    const { io } = collect();
    const code = await runInitAgent(io, dir, {
      agent: "claude",
      confirm: async () => {
        throw new Error("should not ask");
      },
    });
    expect(code).toBe(0);
  });

  it("an update is shown as the changed block with context, a long new file is capped", () => {
    writeFileSync(join(dir, ".mcp.json"), `${JSON.stringify({ mcpServers: { github: { command: "gh-mcp" } } }, null, 2)}\n`);
    const [mcp, , , skill] = planAgent(dir, "claude");
    expect(renderChange(dir, mcp!)).toBe(
      [
        "  update .mcp.json (inspa MCP server)",
        "    @@ line 3",
        '          "github": {',
        '            "command": "gh-mcp"',
        "    +     },",
        '    +     "inspa": {',
        ...JSON.stringify(mcpServerEntry(), null, 2)
          .split("\n")
          .slice(1, -1)
          .map((l) => `    +     ${l}`),
        "          }",
        "        }",
        "",
      ].join("\n"),
    );
    const shown = renderChange(dir, skill!);
    expect(shown).toContain("  create .claude/skills/inspa-ui-edit/SKILL.md (skill)");
    expect(shown).toMatch(/ {4}\+ … \d+ more lines\n$/);
  });
});

describe("--agent with no name sets up every detected agent (#1380)", () => {
  it("detects agents by their config files", () => {
    expect(detectAgents(dir)).toEqual([]);
    writeFileSync(join(dir, "CLAUDE.md"), "x");
    mkdirSync(join(dir, ".cursor"));
    expect(detectAgents(dir)).toEqual(["claude", "cursor"]);
    writeFileSync(join(dir, "AGENTS.md"), "x");
    expect(detectAgents(dir)).toEqual(["claude", "cursor", "codex"]);
  });

  it("writes hooks for each one found", async () => {
    mkdirSync(join(dir, ".claude"));
    mkdirSync(join(dir, ".codex"));
    const r = await initAgent({ agent: "detect" });
    expect(r.code).toBe(0);
    expect(existsSync(join(dir, ".claude/settings.json"))).toBe(true);
    expect(existsSync(join(dir, ".codex/hooks.json"))).toBe(true);
    expect(existsSync(join(dir, ".cursor"))).toBe(false);
    expect(r.out).toContain("Inspa for claude:");
    expect(r.out).toContain("Inspa for codex:");
  });

  it("finding none is an error that says how to name one", async () => {
    const r = await initAgent({ agent: "detect" });
    expect(r.code).toBe(1);
    expect(r.err).toContain("no coding agent found");
    expect(r.err).toContain("--agent claude|cursor|codex");
    expect(tree()).toEqual([]);
  });
});

describe("the inspa command that runs here (#1609, ON-7)", () => {
  const npxForm = { command: "npx", args: ["inspa", "mcp"] };
  const npxHook = (event: string, agent: string) => `npx inspa hook ${event} --agent ${agent}`;

  it("knows every form Inspa wrote, and nothing else", () => {
    expect(isInspaMcpEntry(npxForm)).toBe(true);
    expect(isInspaMcpEntry({ command: "inspa", args: ["mcp"] })).toBe(true);
    expect(isInspaMcpEntry({ command: "/opt/node/bin/node", args: ["/x/node_modules/inspa/bin/inspa.js", "mcp"] })).toBe(true);
    expect(isInspaMcpEntry(mcpServerEntry())).toBe(true);
    expect(isInspaMcpEntry({ command: "npx", args: ["inspa", "mcp"], env: { A: "1" } })).toBe(false);
    expect(isInspaMcpEntry({ command: "gh-mcp", args: [] })).toBe(false);
    for (const c of [
      npxHook("pre-edit", "claude"),
      hookCommand("pre-edit", "claude"),
      "inspa hook check --agent cursor",
      '"/Program Files/node.exe" "/a b/bin/inspa.js" hook format --agent cursor',
    ])
      expect(isInspaHookCommand(c), c).toBe(true);
    for (const c of ["say done", "npx inspa check", "inspa-other hook x"]) expect(isInspaHookCommand(c), c).toBe(false);
  });

  it("brings an earlier npx .mcp.json entry and npx hooks up to date, without duplicates", async () => {
    writeFileSync(join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { inspa: npxForm } }));
    mkdirSync(join(dir, ".claude"));
    writeFileSync(
      join(dir, ".claude/settings.json"),
      JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: npxHook("pre-shell", "claude") }] }] } }),
    );
    expect((await initAgent({ agent: "claude" })).code).toBe(0);
    expect(json(".mcp.json")).toEqual({ mcpServers: { inspa: mcpServerEntry() } });
    const commands = JSON.stringify(json(".claude/settings.json"));
    expect(commands).not.toContain("npx inspa");
    expect(commands.split(JSON.stringify(hookCommand("pre-shell", "claude")).slice(1, -1)).length - 1).toBe(1);
  });

  it("--remove takes out an earlier npx entry too", async () => {
    writeFileSync(join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { inspa: npxForm, github: { command: "gh-mcp" } } }));
    expect((await initAgent({ agent: "claude", remove: true })).code).toBe(0);
    expect(json(".mcp.json")).toEqual({ mcpServers: { github: { command: "gh-mcp" } } });
  });
});

describe("inspa init --agent --remove (#1380)", () => {
  it("takes everything out of a folder that had nothing else", async () => {
    for (const agent of ["claude", "cursor", "codex"] as const) {
      await initAgent({ agent, ...(agent === "codex" ? { writeAgentsMd: true } : {}) });
      expect(tree().length).toBeGreaterThan(2);
      const r = await initAgent({ agent, remove: true });
      expect(r.code).toBe(0);
      expect(r.out).toContain(`Inspa for ${agent} would remove:`);
      expect(r.out).toContain("Removed");
      expect(tree(), agent).toEqual([]);
      expect(readdirSync(dir), `${agent}: no empty folders left`).toEqual([]);
    }
  });

  it("keeps the user's servers, hooks, settings and AGENTS.md text", async () => {
    const settings = { permissions: { allow: ["Bash(npm test)"] }, hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] } };
    mkdirSync(join(dir, ".claude"));
    writeFileSync(join(dir, ".claude/settings.json"), JSON.stringify(settings));
    writeFileSync(join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { github: { command: "gh-mcp" } } }));
    writeFileSync(join(dir, "AGENTS.md"), "# Rules\nBe nice.\n");
    await initAgent({ agent: "claude" });
    await initAgent({ agent: "codex", writeAgentsMd: true });

    expect((await initAgent({ agent: "claude", remove: true })).code).toBe(0);
    expect((await initAgent({ agent: "codex", remove: true })).code).toBe(0);
    expect(json(".claude/settings.json")).toEqual(settings);
    expect(json(".mcp.json")).toEqual({ mcpServers: { github: { command: "gh-mcp" } } });
    expect(read("AGENTS.md")).toBe("# Rules\nBe nice.\n");
    expect(tree()).toEqual([".claude/settings.json", ".mcp.json", "AGENTS.md"]);
  });

  it("leaves a skill or server entry the user changed", async () => {
    await initAgent({ agent: "claude" });
    writeFileSync(join(dir, ".claude/skills/inspa-ui-edit/SKILL.md"), "ours now\n");
    writeFileSync(join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { inspa: { command: "node", args: ["x.js"] } } }));
    const r = await initAgent({ agent: "claude", remove: true });
    expect(r.code).toBe(0);
    expect(r.out).toContain("left as is");
    expect(tree()).toEqual([".claude/skills/inspa-ui-edit/SKILL.md", ".mcp.json"]);
  });

  it("asks first, and a no removes nothing", async () => {
    await initAgent({ agent: "cursor" });
    const files = tree();
    const asked: string[] = [];
    const code = await runInitAgent({ out: () => {}, err: () => {} }, dir, { agent: "cursor", remove: true, confirm: async (q) => (asked.push(q), false) });
    expect(code).toBe(1);
    expect(asked).toEqual(["Remove Inspa from these 5 files? [y/N] "]);
    expect(tree()).toEqual(files);
  });

  it("is a no-op with a clear message when there is nothing of Inspa's", async () => {
    const r = await initAgent({ agent: "claude", remove: true });
    expect(r.code).toBe(0);
    expect(r.out).toContain("nothing to remove");
    expect(tree()).toEqual([]);
  });
});

describe("--agent through the CLI", () => {
  const io = () => {
    const o = { out: "", err: "" };
    return { o, io: { out: (t: string) => (o.out += t), err: (t: string) => (o.err += t) } };
  };

  it("parses --agent and --write-agents-md only with init, and lists the agents on a bad name", () => {
    expect(parseArgs(["init", "--agent", "claude"])).toMatchObject({ command: "init", agent: "claude" });
    expect(parseArgs(["init", "--agent=codex", "--write-agents-md"])).toMatchObject({ agent: "codex", writeAgentsMd: true });
    expect(() => parseArgs(["init", "--agent", "vim"])).toThrow(/claude, cursor, codex/);
    expect(() => parseArgs(["--agent", "claude"])).toThrow(/only works with `inspa init`/);
    expect(() => parseArgs(["init", "--agent", "claude", "--write-agents-md"])).toThrow(/--agent codex/);
  });

  // Before #1380 a bare `--agent` was a usage error; it now means "every agent found here".
  it("--agent without a name detects, and --remove / --yes need --agent (#1380)", () => {
    expect(parseArgs(["init", "--agent"])).toMatchObject({ command: "init", agent: "detect" });
    expect(parseArgs(["init", "--agent", "--remove", "--yes"])).toMatchObject({ agent: "detect", remove: true, yes: true });
    expect(parseArgs(["init", "--agent", "cursor", "--remove", "-y"])).toMatchObject({ agent: "cursor", remove: true, yes: true });
    expect(() => parseArgs(["init", "--remove"])).toThrow(/--remove only works with `inspa init --agent`/);
    // --yes also answers plain `inspa init`'s question (#1442); it still needs `init`.
    expect(parseArgs(["init", "--yes"])).toMatchObject({ command: "init", yes: true });
    expect(() => parseArgs(["--yes"])).toThrow(UsageError);
    expect(() => parseArgs(["--agent"])).toThrow(/only works with `inspa init`/);
    expect(() => parseArgs(["init", "--agent", "codex", "--remove", "--write-agents-md"])).toThrow(/drop --write-agents-md/);
  });

  it("an unknown agent is a usage error that lists the three", async () => {
    const { o, io: cli } = io();
    expect(await run(["init", "--agent", "emacs"], cli, dir)).toBe(1);
    expect(o.err).toContain("claude, cursor, codex");
  });

  it("works with no vite.config (skips that step) and with the plugin already there", async () => {
    const a = io();
    expect(await run(["init", "--agent", "claude", "--yes"], a.io, dir)).toBe(0);
    expect(a.o.out).toContain("skipping the Vite plugin step");
    expect(JSON.parse(read(".mcp.json")).mcpServers.inspa).toEqual(mcpServerEntry());

    const config = 'import inspa from "@inspa/vite-plugin";\nexport default { plugins: [inspa()] };\n';
    writeFileSync(join(dir, "vite.config.js"), config);
    const b = io();
    expect(await run(["init", "--agent", "claude", "--yes"], b.io, dir)).toBe(0);
    expect(b.o.out).not.toContain("vite.config");
    expect(read("vite.config.js")).toBe(config);
  });

  it("combines with the Vite plugin step when the plugin is missing", async () => {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "app", type: "module" }));
    writeFileSync(join(dir, "vite.config.js"), "export default { plugins: [] };\n");
    const { o, io: cli } = io();
    expect(await run(["init", "--agent", "cursor", "--yes"], cli, dir)).toBe(0);
    expect(o.out).toContain("Updated vite.config.js");
    expect(read("vite.config.js")).toContain("plugins: [inspa()]");
    expect(existsSync(join(dir, ".cursor/mcp.json"))).toBe(true);
  });

  it("in a Next.js app wraps next.config in withInspa, then wires the agent", async () => {
    writeFileSync(join(dir, "next.config.mjs"), "export default {};\n");
    const { o, io: cli } = io();
    expect(await run(["init", "--agent", "claude", "--yes"], cli, dir)).toBe(0);
    expect(o.out).toContain("Updated next.config.mjs");
    expect(o.out).not.toContain("skipping the Vite plugin step");
    expect(read("next.config.mjs")).toContain("withInspa(");
    expect(JSON.parse(read(".mcp.json")).mcpServers.inspa).toEqual(mcpServerEntry());
  });

  it("asks through the CLI and honours the answer; --remove leaves vite.config alone (#1380)", async () => {
    const config = 'import inspa from "@inspa/vite-plugin";\nexport default { plugins: [inspa()] };\n';
    writeFileSync(join(dir, "vite.config.js"), config);
    const no = io();
    expect(await run(["init", "--agent", "claude"], no.io, dir, { confirm: async () => false })).toBe(1);
    expect(tree()).toEqual(["vite.config.js"]);
    expect(await run(["init", "--agent", "claude"], io().io, dir, { confirm: async () => true })).toBe(0);
    expect(tree()).toContain(".claude/settings.json");
    const gone = io();
    expect(await run(["init", "--agent", "claude", "--remove", "--yes"], gone.io, dir)).toBe(0);
    expect(tree()).toEqual(["vite.config.js"]);
    expect(read("vite.config.js")).toBe(config);
    expect(gone.o.out).not.toContain("Vite plugin");
  });

  it("--help mentions --agent, --remove and --yes", async () => {
    expect(HELP).toContain("--agent [claude|cursor|codex]");
    expect(HELP).toContain("--remove");
    expect(HELP).toContain("--yes");
    const { o, io: cli } = io();
    expect(await run(["init", "--help"], cli, dir)).toBe(0);
    expect(o.out).toContain("--agent");
  });
});
