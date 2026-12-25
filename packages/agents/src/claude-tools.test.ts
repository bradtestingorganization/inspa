/**
 * The path guard in a guest's run (#240), moved from core's src/agent/guest-sandbox.test.ts with claude-tools.ts
 * (#200, part 2). Pure apart from following symlinks: no agent, CLI or network. The project is a small folder written
 * here (core's `test/fixtures/basic` is another package's): `src/` with two components, and the host's own secrets.
 */
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkToolUse, EditGuard, toolOptionsFor, toolScope } from "./claude-tools.js";
import { guestWriteRefusal, isSecretPath, isUnplainPath, normaliseSegment, realTarget } from "./guest-sandbox.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "inspa-guest-"));
  await mkdir(join(dir, "src"), { recursive: true });
  await writeFile(join(dir, "src", "App.tsx"), "export function App() {\n  return <div />;\n}\n");
  await writeFile(join(dir, "src", "Button.tsx"), "export const Button = () => <button />;\n");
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

const deny = (tool: string, input: Record<string, unknown>) => checkToolUse(tool, input, dir, undefined, "guest").behavior;

describe("checkToolUse in a guest's run (#240)", () => {
  it("refuses env files and anything outside the project, with a plain message", () => {
    const read = checkToolUse("Read", { file_path: ".env" }, dir, undefined, "guest");
    expect(read).toEqual({ behavior: "deny", message: expect.stringMatching(/guest's run can't read or change \.env: env files, keys/) });
    expect(deny("Read", { file_path: ".env.local" })).toBe("deny");
    expect(deny("Read", { file_path: join(dir, ".env") })).toBe("deny");
    expect(deny("Read", { file_path: "../other/x.ts" })).toBe("deny");
    expect(deny("Edit", { file_path: ".env", old_string: "a", new_string: "b" })).toBe("deny");
    expect(deny("Write", { file_path: "config/.ENV.production", content: "x" })).toBe("deny");
  });

  it("allows reading and editing the project's own files", () => {
    expect(checkToolUse("Edit", { file_path: "src/App.tsx", old_string: "a", new_string: "b" }, dir, undefined, "guest")).toEqual({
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
    expect(checkToolUse("Bash", { command: "ls" }, dir, undefined, "guest")).toMatchObject({
      message: expect.stringMatching(/only read and edit files .*Bash is not allowed/),
    });
  });

  it("allows only inspa's MCP read tools", () => {
    expect(deny("mcp__inspa__list_tokens", {})).toBe("allow");
    expect(deny("mcp__inspa__handoff", {})).toBe("deny");
    expect(deny("mcp__github__create_issue", {})).toBe("deny");
  });

  it("refuses git internals, keys, auth files and the agents' own config", () => {
    for (const file of [
      ".git/config",
      ".git/hooks/pre-commit",
      "certs/server.pem",
      "tls/site.key",
      ".npmrc",
      ".claude/settings.json",
      ".mcp.json",
      ".cursor/mcp.json",
      "deploy/prod.env",
      ".envrc",
    ]) {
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
    expect(checkToolUse("Read", { file_path: "src/config.txt" }, dir, undefined, "guest")).toEqual({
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
    for (const file of [
      ".env ",
      ".env.",
      ".env . .",
      ".env::$DATA",
      ".env:secret",
      "src/x.ts:$DATA",
      ".git./config",
      ".git /hooks/pre-commit",
      ".npmrc ",
      "id_rsa.",
      ".mcp.json ",
    ]) {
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
      ".env\n",
      ".env\t",
      ".env\r",
      `.env${nbsp}`,
      ".env\ufeff",
      ".env\u2028",
      ".env\u3000",
      "\n.env",
      " .env.local",
      ".npmrc\n",
      " .npmrc",
      "id_rsa\n",
      " id_rsa",
      "certs/server.pem\n",
      ".envrc\n",
      " .envrc",
      ".mcp.json\n",
      " .mcp.json",
      "src/App.tsx\n",
      "src/\u0001App.tsx",
      "src/App\u007f.tsx",
    ];
    for (const file of reads) {
      expect(isSecretPath(file, dir), JSON.stringify(file)).toBe(true);
      const read = checkToolUse("Read", { file_path: file }, dir, undefined, "guest");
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

describe("saved context", () => {
  const scope = toolScope(
    { contextFiles: [{ path: ".inspa/context/Call.transcript.md", kind: "transcript", title: "Call" }] },
    ["Read", "Edit"],
    ["src/App.tsx"],
  );
  const use = (tool: string, file_path: string, open?: "open") => checkToolUse(tool, { file_path }, dir, open ? undefined : scope).behavior;

  it("is read in a scoped run, and nothing else outside its files is", () => {
    expect(use("Read", ".inspa/context/Call.transcript.md")).toBe("allow");
    expect(use("Read", ".inspa/context/Other.md")).toBe("deny");
    expect(use("Read", "src/Button.tsx")).toBe("deny");
  });

  it("is never changed, in a scoped run or an open one", () => {
    expect(use("Edit", ".inspa/context/Call.transcript.md")).toBe("deny");
    expect(use("Write", ".inspa/context/Call.transcript.md", "open")).toBe("deny");
    expect(use("Write", "src/Button.tsx", "open")).toBe("allow");
  });
});

describe("the host's own open run", () => {
  const guard = () => new EditGuard({ cwd: dir, emit: () => {}, stopped: () => false });

  it("starts Claude Code with Inspa's tools and the project's skills only", async () => {
    expect(toolOptionsFor(dir, false)).toEqual({ tools: ["Read", "Edit", "MultiEdit", "Write", "Glob", "Grep", "LS"], skills: [] });
    await mkdir(join(dir, ".claude/skills/brand"), { recursive: true });
    await writeFile(join(dir, ".claude/skills/brand/SKILL.md"), "---\nname: Brand rules\ndescription: Look\n---\nButtons are round.\n");
    expect(toolOptionsFor(dir, false)).toMatchObject({ tools: expect.arrayContaining(["Skill"]) as string[], skills: ["brand", "Brand rules"] });
    expect(toolOptionsFor(dir, true)).toEqual({ tools: ["Read", "Edit", "MultiEdit", "Skill"], skills: ["brand", "Brand rules"] });
    expect(toolOptionsFor(dir, false, "guest").tools).not.toContain("Skill");
    // Claude Code opens a skill without asking, so the hook answers it.
    expect(guard().preToolUse("Skill", { skill: "brand" })).toContain("Buttons are round.");
    expect(guard().preToolUse("Skill", { skill: "dataviz" })).toContain("not allowed");
  });

  it("does not read the running Inspa's address and token", () => {
    for (const file_path of [".inspa/server.json", join(dir, ".inspa", "server.json"), "src/../.inspa/server.json"]) {
      expect(guard().preToolUse("Read", { file_path })).toContain("Inspa's own");
      expect(guard().permit("Read", { file_path }).behavior).toBe("deny");
    }
    expect(guard().preToolUse("Read", { file_path: ".inspa/rules.md" })).toBeUndefined();
  });
});
