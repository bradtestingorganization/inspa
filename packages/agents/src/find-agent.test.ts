import { describe, expect, it } from "vitest";
import { fetchedAgentPath, findAgentExecutable, type FindAgentDeps } from "./find-agent.js";

function deps(files: string[], over: Partial<FindAgentDeps> = {}): FindAgentDeps {
  const set = new Set(files);
  return {
    env: { PATH: "/usr/bin:/bin" },
    platform: "linux",
    homeDir: "/home/d",
    dataDir: "/cfg/agents",
    isFile: (p) => set.has(p),
    readDir: (dir) => [...new Set(files.filter((f) => f.startsWith(`${dir}/`)).map((f) => f.slice(dir.length + 1).split("/")[0]!))],
    ...over,
  };
}

describe("findAgentExecutable (#1390)", () => {
  it("uses the user's own claude on PATH first", () => {
    const d = deps(["/opt/me/bin/claude", "/home/d/.local/bin/claude", "/cfg/agents/claude/2.1.0/claude"], { env: { PATH: "/opt/me/bin:/usr/bin" } });
    expect(findAgentExecutable("claude", d)).toEqual({ path: "/opt/me/bin/claude", source: "path" });
  });

  it("then the usual install folders a GUI app's PATH leaves out", () => {
    expect(findAgentExecutable("claude", deps(["/home/d/.local/bin/claude", "/cfg/agents/claude/2.1.0/claude"]))).toEqual({
      path: "/home/d/.local/bin/claude",
      source: "folder",
    });
    expect(findAgentExecutable("codex", deps(["/opt/homebrew/bin/codex"]))).toEqual({ path: "/opt/homebrew/bin/codex", source: "folder" });
  });

  it("then the newest copy inspa fetched; a .partial download never counts", () => {
    const d = deps(["/cfg/agents/claude/2.1.0/claude", "/cfg/agents/claude/2.10.1/claude", "/cfg/agents/claude/9.0.0/claude.partial"]);
    expect(findAgentExecutable("claude", d)).toEqual({ path: "/cfg/agents/claude/2.10.1/claude", source: "fetched" });
  });

  it("an explicit INSPA_CLAUDE_PATH wins", () => {
    const d = deps(["/opt/me/bin/claude"], { env: { PATH: "/opt/me/bin", INSPA_CLAUDE_PATH: "/x/claude" } });
    expect(findAgentExecutable("claude", d)).toEqual({ path: "/x/claude", source: "override" });
  });

  it("finds claude.exe on Windows PATH", () => {
    const d = deps(["C:\\Tools\\claude.exe"], { platform: "win32", env: { PATH: "C:\\Windows;C:\\Tools" }, homeDir: "C:\\Users\\d" });
    expect(findAgentExecutable("claude", d)).toEqual({ path: "C:\\Tools\\claude.exe", source: "path" });
  });

  it("npm's claude.cmd on Windows: the program it runs, never the .cmd, which Node cannot spawn", () => {
    const npm = "C:\\Users\\d\\AppData\\Roaming\\npm";
    const find = (files: string[]) =>
      findAgentExecutable(
        "claude",
        deps(
          files.map((f) => `${npm}\\${f}`),
          { platform: "win32", env: { PATH: npm }, homeDir: "C:\\Users\\d" },
        ),
      );
    const pkg = "node_modules\\@anthropic-ai\\claude-code";
    expect(find(["claude", "claude.cmd", `${pkg}\\bin\\claude.exe`])).toEqual({ path: `${npm}\\${pkg}\\bin\\claude.exe`, source: "path" });
    expect(find(["claude.cmd", `${pkg}\\cli.js`])).toEqual({ path: `${npm}\\${pkg}\\cli.js`, source: "path" });
    expect(find(["claude", "claude.cmd"])).toBeUndefined();
  });

  it("undefined when there is none", () => {
    expect(findAgentExecutable("claude", deps([]))).toBeUndefined();
    expect(fetchedAgentPath("claude", deps([], { dataDir: undefined }))).toBeUndefined();
  });
});
