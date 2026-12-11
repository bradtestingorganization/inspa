// DX-14 (#1601, C07): ×3 beside an HTML page or shared section makes HTML takes (`A.html`), each started from that
// file, seeded so Make it real can go back onto it; the check pass reads the CSS a take writes and sends off-token
// values back once, as for TSX takes.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type AgentAdapter, type EditTask, parentSeedOf, readExploreDraft } from "@inspa/core";
import { exploreFromPrompt, exploreHtmlPrompt } from "./explore-prompt.js";

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

let root: string;
const write = (f: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
  writeFileSync(path.join(root, f), text);
};

const HEADER = `<header class="site-header">\n  <b>Juniper Tea</b>\n</header>\n`;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-explore-html-prompt-"));
  execFileSync("git", ["init", "--quiet", "-b", "main", root]);
  sh(root, "config", "user.email", "designer@example.com");
  sh(root, "config", "user.name", "Dee Signer");
  sh(root, "config", "commit.gpgsign", "false");
  write("styles/tokens.css", ":root {\n  --paper: #f6f3ea;\n  --leaf: #2e4a2a;\n}\n");
  write("index.html", `<!doctype html>\n<html><body><html-include src="components/site-header.html"></html-include></body></html>\n`);
  write("components/site-header.html", HEADER);
  sh(root, "add", ".");
  sh(root, "commit", "--quiet", "-m", "init");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A stand-in agent: take A on tokens, take B with a raw colour it fixes when the check sends it back. */
function htmlAgent(tasks: EditTask[]): AgentAdapter {
  return {
    name: "stub",
    async run(task, { cwd }) {
      tasks.push(task);
      const file = path.join(cwd, task.context.target.file);
      const raw = (task.variant ?? 0) === 1 && !task.check;
      const colour = raw ? "#ff00aa" : `var(--${(task.variant ?? 0) === 0 ? "paper" : "leaf"})`;
      writeFileSync(
        file,
        readFileSync(file, "utf8").replace(/<header class="site-header"[^>]*>/, `<header class="site-header" style="background: ${colour}">`),
      );
      return { ok: true, summary: "changed", filesChanged: [task.context.target.file] } as never;
    },
  };
}

describe("×3 on a shared section (DX-14)", () => {
  it("makes three HTML takes from the partial, seeded for Make it real; nothing in the folder changes", async () => {
    const tasks: EditTask[] = [];
    const made = await exploreFromPrompt(
      root,
      "s1",
      { prompt: "a quieter header", name: "site-header", takes: 2, parent: { route: "/index.html", file: "components/site-header.html" } },
      htmlAgent(tasks),
    );
    expect(made.map((r) => [r.id, r.files])).toEqual([
      ["site-header-a", ["A.html"]],
      ["site-header-b", ["A.html"]],
    ]);
    expect(parentSeedOf(made[0]!.intent.references)?.file).toBe("components/site-header.html");
    expect(tasks[0]!.prompt).toBe(exploreHtmlPrompt("inspa/drafts/site-header-a/A.html", "components/site-header.html", "a quieter header"));
    const a = (await readExploreDraft(root, "s1", "site-header-a"))!.files.get("A.html")!.toString("utf8");
    expect(a).toContain('style="background: var(--paper)"');
    // Take B used a raw colour: the check sent it back once, naming the take, and it came back on a token.
    const retry = tasks.find((t) => t.check);
    expect(retry?.check?.findings.map((f) => [f.file, f.value, f.line])).toEqual([["inspa/drafts/site-header-b/A.html", "#ff00aa", undefined]]);
    const b = (await readExploreDraft(root, "s1", "site-header-b"))!.files.get("A.html")!.toString("utf8");
    expect(b).toContain('style="background: var(--leaf)"');
    expect(readFileSync(path.join(root, "components/site-header.html"), "utf8")).toBe(HEADER);
    expect(sh(root, "status", "--porcelain")).toBe("");
  });
});
