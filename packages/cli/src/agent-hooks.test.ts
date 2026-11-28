/**
 * The agent hooks `inspa init --agent` installs (#1380): `inspa hook <event> --agent <name>`.
 * The answers pinned here follow the vendors' hook documentation as known when this was built;
 * they are not verified against the current docs (see https://inspa.app/docs/agents.html, "Not yet trialled").
 */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  checkEdited,
  decideHook,
  denyAnswer,
  detectFormatter,
  feedbackAnswer,
  findingsMessage,
  formatFile,
  guardCommand,
  guardPaths,
  patchFiles,
  readHookInput,
  runHook,
  splitCommand,
  undoEdits,
} from "./agent-hooks.js";
import { run } from "./index.js";

let dir: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString();
const write = (rel: string, text: string) => {
  mkdirSync(join(dir, rel, ".."), { recursive: true });
  writeFileSync(join(dir, rel), text);
};
const read = (rel: string) => readFileSync(join(dir, rel), "utf8");

const CARD = `export function Card() {
  return (
    <div className="card" style={{ padding: "var(--space-2)" }}>
      <h2>Total</h2>
    </div>
  );
}
`;

beforeEach(() => {
  // realpath: on macOS tmpdir is a symlink, and the hooks compare real paths.
  dir = realpathSync(mkdtempSync(join(tmpdir(), "inspa-hooks-")));
  write("src/tokens.css", ":root {\n  --color-accent: #4f46e5;\n  --color-danger: #dc2626;\n  --space-2: 8px;\n  --space-4: 16px;\n}\n");
  write("src/Card.tsx", CARD);
});
/** Commit the fixture, for the tests that compare with the last commit. */
const commit = () => {
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
};
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("readHookInput", () => {
  it("reads a Claude Code Edit call", () => {
    const input = readHookInput(
      { cwd: join(dir, "src"), tool_name: "Edit", tool_input: { file_path: "Card.tsx", old_string: "a", new_string: "b" } },
      dir,
      { CLAUDE_PROJECT_DIR: dir },
    );
    expect(input).toEqual({ root: dir, files: [join(dir, "src/Card.tsx")], edits: [{ old: "a", new: "b" }] });
  });

  it("reads a MultiEdit's edits and a Bash command", () => {
    const multi = readHookInput({ tool_input: { file_path: join(dir, "a.tsx"), edits: [{ old_string: "1", new_string: "2" }, { old_string: "3", new_string: "4" }] } }, dir);
    expect(multi.edits).toEqual([{ old: "1", new: "2" }, { old: "3", new: "4" }]);
    expect(readHookInput({ tool_name: "Bash", tool_input: { command: "npm test" } }, dir)).toEqual({ root: dir, files: [], edits: [], command: "npm test" });
  });

  it("reads a Codex apply_patch: the files come from the patch, and it is not a shell command", () => {
    const patch = "*** Begin Patch\n*** Update File: src/Card.tsx\n@@\n-a\n+b\n*** Add File: src/New.tsx\n+x\n*** Delete File: ../outside.txt\n*** End Patch";
    expect(patchFiles(patch)).toEqual(["src/Card.tsx", "src/New.tsx", "../outside.txt"]);
    const input = readHookInput({ cwd: dir, tool_name: "apply_patch", tool_input: { command: patch } }, dir);
    expect(input.files).toEqual([join(dir, "src/Card.tsx"), join(dir, "src/New.tsx"), join(dir, "../outside.txt")]);
    expect(input.command).toBeUndefined();
  });

  it("reads Cursor's shapes: workspace_roots, a top-level command, file_path and edits", () => {
    expect(readHookInput({ workspace_roots: [dir], command: "pnpm add zod", cwd: dir }, "/elsewhere")).toMatchObject({ root: dir, command: "pnpm add zod" });
    const edit = readHookInput({ workspace_roots: [dir], file_path: join(dir, "src/Card.tsx"), edits: [{ old_string: "a", new_string: "b" }] }, "/elsewhere");
    expect(edit).toEqual({ root: dir, files: [join(dir, "src/Card.tsx")], edits: [{ old: "a", new: "b" }] });
  });

  it("survives anything", () => {
    for (const junk of [null, 3, "x", [], { tool_input: 7, workspace_roots: "no" }]) expect(readHookInput(junk, dir)).toEqual({ root: dir, files: [], edits: [] });
  });
});

describe("pre-edit: edits stay inside the project", () => {
  it("allows files inside and denies files outside, naming them", () => {
    expect(guardPaths(dir, [join(dir, "src/Card.tsx"), join(dir, "new/deep/File.tsx")])).toBeUndefined();
    expect(guardPaths(dir, [join(dir, "src/Card.tsx"), "/etc/hosts"])).toBe(`/etc/hosts is outside the project (${dir}). Edit files inside it only.`);
    expect(guardPaths(dir, [`${dir}-sibling/x.ts`])).toContain("outside the project");
  });

  it("claude and codex: exit 2 with the reason on stderr; allowed edits are silent", () => {
    for (const agent of ["claude", "codex"] as const) {
      const deny = decideHook("pre-edit", agent, { cwd: dir, tool_input: { file_path: "../secrets.env" } }, dir);
      expect(deny).toMatchObject({ code: 2, stdout: "" });
      expect(deny.stderr).toContain("outside the project");
      expect(decideHook("pre-edit", agent, { cwd: dir, tool_input: { file_path: "src/Card.tsx" } }, dir)).toEqual({ code: 0, stdout: "", stderr: "" });
    }
  });

  it("cursor: exit 0 with a JSON deny (or allow) on stdout", () => {
    const deny = decideHook("pre-edit", "cursor", { workspace_roots: [dir], tool_input: { file_path: "/etc/hosts" } }, dir);
    expect(deny.code).toBe(0);
    const reason = `/etc/hosts is outside the project (${dir}). Edit files inside it only.`;
    expect(JSON.parse(deny.stdout)).toEqual({ permission: "deny", decision: "deny", reason, user_message: reason, agent_message: reason });
    const allow = decideHook("pre-edit", "cursor", { workspace_roots: [dir], tool_input: { file_path: join(dir, "src/Card.tsx") } }, dir);
    expect(JSON.parse(allow.stdout)).toEqual({ permission: "allow", decision: "allow" });
  });

  it("a Codex patch that touches one file outside is denied as a whole", () => {
    const patch = "*** Begin Patch\n*** Update File: src/Card.tsx\n*** Add File: ../../evil.sh\n*** End Patch";
    expect(decideHook("pre-edit", "codex", { cwd: dir, tool_input: { command: patch } }, dir).code).toBe(2);
  });
});

describe("pre-shell: no installs, no dev-server restarts", () => {
  it.each([
    "npm install",
    "npm i -D prettier",
    "npm ci",
    "npm --prefix web install",
    "pnpm add zod",
    "yarn",
    "yarn add react",
    "bun add hono",
    "npm uninstall lodash",
    "pip install requests",
    "uv pip install requests",
    "brew install jq",
    "cd web && npm install",
    "npm test; npm i left-pad",
    "CI=1 npm install",
    "sudo npm install -g x",
    'bash -c "npm install"',
    "echo $(npm install)",
  ])("denies the install: %s", (command) => {
    expect(guardCommand(command)).toMatchObject({ deny: true, kind: "install" });
  });

  it.each([
    "npm run dev",
    "npm start",
    "pnpm dev",
    "yarn run dev",
    "bun dev",
    "npm run dev:web",
    "vite",
    "vite --port 3000",
    "npx vite",
    "npx --yes vite preview",
    "pnpm exec vite",
    "next dev",
    "npx next dev -p 4000",
    "kill 1234",
    "pkill -f vite",
    "lsof -ti :5173 | xargs kill -9",
    "kill $(lsof -ti :5173) && npm run dev",
    "PORT=4000 npm run dev &",
    "webpack serve",
  ])("denies the dev-server start, stop or restart: %s", (command) => {
    expect(guardCommand(command)).toMatchObject({ deny: true, kind: "dev-server" });
  });

  it.each([
    "npm test",
    "npm run build",
    "npm run lint -- --fix",
    "npm ls react",
    "npx tsc --noEmit",
    "npx inspa check --base HEAD",
    "npx vitest run src",
    "vite build",
    "vite --version",
    "next build",
    "git status",
    'git commit -m "npm install was missing; fixed the dev server start"',
    "grep -r 'npm install' docs",
    "echo kill",
    "cat package.json | jq .scripts.dev",
    "npm test 2>&1 | tail -5",
    "ls",
    "",
  ])("allows: %s", (command) => {
    expect(guardCommand(command)).toEqual({ deny: false });
  });

  it("splits a command on operators outside quotes", () => {
    expect(splitCommand(`a b && c "d && e" | f; g 2>&1`)).toEqual([["a", "b"], ["c", "d && e"], ["f"], ["g", "2>&1"]]);
  });

  it("answers in each agent's protocol, with a reason the agent can act on", () => {
    const claude = decideHook("pre-shell", "claude", { tool_name: "Bash", tool_input: { command: "npm install zod" } }, dir);
    expect(claude.code).toBe(2);
    expect(claude.stderr).toContain("do not let an agent install or remove packages");
    const cursor = decideHook("pre-shell", "cursor", { workspace_roots: [dir], command: "npm run dev" }, dir);
    expect(cursor.code).toBe(0);
    expect(JSON.parse(cursor.stdout)).toMatchObject({ permission: "deny" });
    expect(JSON.parse(cursor.stdout).agent_message).toContain("hot-reloads your edits");
    expect(decideHook("pre-shell", "codex", { tool_input: { command: "npm test" } }, dir)).toEqual({ code: 0, stdout: "", stderr: "" });
    expect(JSON.parse(decideHook("pre-shell", "cursor", { command: "npm test" }, dir).stdout)).toEqual({ permission: "allow", decision: "allow" });
  });
});

describe("format: the project's own formatter", () => {
  /** A stand-in formatter: appends a marker line to the file it is given. */
  const fakeBin = (name: string) => {
    write(`node_modules/.bin/${name}`, `#!/usr/bin/env node\nconst fs = require("node:fs");\nconst f = process.argv.at(-1);\nfs.writeFileSync(f, fs.readFileSync(f, "utf8") + "// formatted by ${name}\\n");\n`);
    chmodSync(join(dir, `node_modules/.bin/${name}`), 0o755);
  };

  it("finds nothing when the project does not say it uses one, even if a binary is around", () => {
    fakeBin("prettier");
    expect(detectFormatter(dir)).toBeUndefined();
    expect(formatFile(dir, join(dir, "src/Card.tsx"))).toBeUndefined();
    expect(read("src/Card.tsx")).toBe(CARD);
  });

  it("finds nothing when it is configured but not installed (never downloads one)", () => {
    write(".prettierrc", "{}");
    expect(detectFormatter(dir)).toBeUndefined();
  });

  it("uses Prettier when package.json lists it and it is installed", () => {
    fakeBin("prettier");
    write("package.json", JSON.stringify({ devDependencies: { prettier: "^3.0.0" } }));
    const f = detectFormatter(dir)!;
    expect(f.name).toBe("prettier");
    expect(f.args("x.tsx")).toEqual(["--write", "--ignore-unknown", "--log-level", "warn", "x.tsx"]);
  });

  it("prefers Biome when the project has a biome.json", () => {
    fakeBin("prettier");
    fakeBin("biome");
    write(".prettierrc", "{}");
    write("biome.json", "{}");
    const f = detectFormatter(dir)!;
    expect(f.name).toBe("biome");
    expect(f.args("x.tsx")).toEqual(["format", "--write", "x.tsx"]);
  });

  it("finds a monorepo's formatter from an app folder below it", () => {
    fakeBin("prettier");
    write(".prettierrc", "{}");
    mkdirSync(join(dir, "apps/web"), { recursive: true });
    expect(detectFormatter(join(dir, "apps/web"))?.bin).toBe(join(dir, "node_modules/.bin/prettier"));
  });

  it.skipIf(process.platform === "win32")("the format hook runs it on the edited file and says nothing", () => {
    fakeBin("prettier");
    write(".prettierrc", "{}");
    const answer = decideHook("format", "cursor", { workspace_roots: [dir], file_path: join(dir, "src/Card.tsx") }, dir);
    expect(answer).toEqual({ code: 0, stdout: "", stderr: "" });
    expect(read("src/Card.tsx")).toBe(`${CARD}// formatted by prettier\n`);
  });

  it("never formats a file outside the project", () => {
    const calls: string[] = [];
    decideHook("format", "claude", { cwd: dir, tool_input: { file_path: "/etc/hosts" } }, dir, { format: (_r, f) => (calls.push(f), "prettier") });
    expect(calls).toEqual([]);
  });
});

describe("check: the Design Check on the lines just changed", () => {
  const OFF = CARD.replace('<h2>Total</h2>', '<h2 style={{ color: "#ff0000", margin: "13px" }}>Total</h2>');
  const edit = { old_string: "<h2>Total</h2>", new_string: '<h2 style={{ color: "#ff0000", margin: "13px" }}>Total</h2>' };
  beforeEach(commit);

  it("finds the off-system values an edit added, with the tokens to use", () => {
    write("src/Card.tsx", OFF);
    const check = checkEdited(dir, [join(dir, "src/Card.tsx")]);
    expect(check.findings).toEqual([
      { file: "src/Card.tsx", line: 4, kind: "color", severity: "error", value: "#ff0000", suggestion: "--color-danger" },
      // Spacing suggests a token only on an exact match; 13px has none.
      { file: "src/Card.tsx", line: 4, kind: "spacing", severity: "warn", value: "13px", suggestion: null },
    ]);
  });

  it("claude: exit 2 and the findings on stderr, so the agent fixes them before it finishes", () => {
    write("src/Card.tsx", OFF);
    const answer = decideHook("post-edit", "claude", { cwd: dir, tool_name: "Edit", tool_input: { file_path: "src/Card.tsx", ...edit } }, dir);
    expect(answer.code).toBe(2);
    expect(answer.stdout).toBe("");
    expect(answer.stderr).toBe(
      [
        "Inspa Design Check: 2 findings on the lines you just changed. Fix them before you finish:",
        "- src/Card.tsx:4  error  off-palette colour #ff0000  → use var(--color-danger)",
        "- src/Card.tsx:4  warn   off-scale spacing 13px",
        "Use the project's design tokens and shared components. If a value is right as written, leave it and say why in your summary" +
          ' (the team can allow it with a line like "- Allow `1px`" in .inspa/rules.md).',
        "",
      ].join("\n"),
    );
  });

  it("cursor: exit 0 and additional_context on stdout; codex answers like claude", () => {
    write("src/Card.tsx", OFF);
    const cursor = decideHook("check", "cursor", { workspace_roots: [dir], tool_name: "Write", tool_input: { file_path: join(dir, "src/Card.tsx") } }, dir);
    expect(cursor.code).toBe(0);
    expect(JSON.parse(cursor.stdout).additional_context).toContain("off-palette colour #ff0000");
    const patch = "*** Begin Patch\n*** Update File: src/Card.tsx\n*** End Patch";
    const codex = decideHook("post-edit", "codex", { cwd: dir, tool_name: "apply_patch", tool_input: { command: patch } }, dir);
    expect(codex.code).toBe(2);
    expect(codex.stderr).toContain("off-scale spacing 13px");
  });

  it("says nothing when the edit is on system, or the file is not one it checks", () => {
    write("src/Card.tsx", CARD.replace("<h2>Total</h2>", '<h2 style={{ color: "var(--color-danger)" }}>Total</h2>'));
    expect(decideHook("post-edit", "claude", { cwd: dir, tool_input: { file_path: "src/Card.tsx" } }, dir)).toEqual({ code: 0, stdout: "", stderr: "" });
    write("notes.md", "color: #ff0000");
    expect(decideHook("post-edit", "claude", { cwd: dir, tool_input: { file_path: "notes.md" } }, dir)).toEqual({ code: 0, stdout: "", stderr: "" });
  });

  it("only this edit's lines count when the agent says what it replaced", () => {
    // An earlier, uncommitted off-system value is already in the file; this edit adds a clean line.
    const earlier = OFF.replace('className="card"', 'className="card" data-x="1"');
    write("src/Card.tsx", earlier);
    const now = { old_string: 'className="card"', new_string: 'className="card" data-x="1"' };
    expect(undoEdits(earlier, [{ old: now.old_string, new: now.new_string }])).toBe(OFF);
    expect(decideHook("post-edit", "claude", { cwd: dir, tool_input: { file_path: "src/Card.tsx", ...now } }, dir).code).toBe(0);
    // Without that (a whole-file Write), everything added since the last commit counts.
    expect(decideHook("post-edit", "claude", { cwd: dir, tool_input: { file_path: "src/Card.tsx" } }, dir).code).toBe(2);
  });

  it("undoEdits gives up when a replacement can't be found, so the last commit is the baseline", () => {
    expect(undoEdits("abc", [{ old: "x", new: "zzz" }])).toBeUndefined();
    expect(undoEdits("abc", [])).toBeUndefined();
    expect(undoEdits("a2c4", [{ old: "1", new: "2" }, { old: "3", new: "4" }])).toBe("a1c3");
  });

  it("a new file is checked whole", () => {
    write("src/New.css", ".x { color: #ff0000; }\n");
    expect(checkEdited(dir, [join(dir, "src/New.css")]).findings.map((f) => f.value)).toEqual(["#ff0000"]);
  });

  it("house rules: allowed values are not reported, and the rules go to the agent with the findings", () => {
    write(".inspa/rules.md", "- Allow `13px` for the total row.\n- Totals are never red.\n");
    write("src/Card.tsx", OFF);
    const check = checkEdited(dir, [join(dir, "src/Card.tsx")]);
    expect(check.findings.map((f) => f.value)).toEqual(["#ff0000"]);
    const message = findingsMessage(check);
    expect(message).toContain("1 finding on the lines you just changed. Fix it before you finish:");
    expect(message).toContain("House rules (.inspa/rules.md):\n- Allow `13px` for the total row.\n- Totals are never red.");
  });

  it("post-edit formats first, then reports the line numbers the agent will see", () => {
    write("src/Card.tsx", OFF);
    const answer = decideHook("post-edit", "claude", { cwd: dir, tool_input: { file_path: "src/Card.tsx", ...edit } }, dir, {
      // A formatter that pushes everything down two lines.
      format: (_root, file) => (writeFileSync(file, `// a\n// b\n${readFileSync(file, "utf8")}`), "prettier"),
    });
    expect(answer.stderr).toContain("src/Card.tsx:6  error  off-palette colour #ff0000");
  });

  it("a formatter that reflows untouched lines does not turn their old values into findings", () => {
    // The committed file already has an off-system value on a line this edit does not touch.
    const old = CARD.replace('className="card"', 'className="card" data-pad="13px"').replace("var(--space-2)", "13px");
    write("src/Card.tsx", old);
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qam", "old value");
    const clean = { old_string: "<h2>Total</h2>", new_string: "<h2>Sum</h2>" };
    write("src/Card.tsx", old.replace(clean.old_string, clean.new_string));
    const answer = decideHook("post-edit", "claude", { cwd: dir, tool_input: { file_path: "src/Card.tsx", ...clean } }, dir, {
      format: (_root, file) => (writeFileSync(file, readFileSync(file, "utf8").replace('style={{ padding: "13px" }}', 'style={{\n      padding: "13px",\n    }}')), "prettier"),
    });
    expect(read("src/Card.tsx")).toContain('      padding: "13px",');
    expect(answer).toEqual({ code: 0, stdout: "", stderr: "" });
  });

  it("fails open: no git, no tokens or a broken config never block the agent", () => {
    rmSync(join(dir, ".git"), { recursive: true, force: true });
    write("src/Card.tsx", OFF);
    // Without git the file has no baseline, so it is checked whole; that still works.
    expect(decideHook("post-edit", "claude", { cwd: dir, tool_input: { file_path: "src/Card.tsx" } }, dir).code).toBe(2);
    write("inspa.config.json", "{ broken");
    const broken = decideHook("post-edit", "claude", { cwd: dir, tool_input: { file_path: "src/Card.tsx" } }, dir);
    expect(broken.code).toBe(0);
    rmSync(join(dir, "inspa.config.json"));
    rmSync(join(dir, "src/tokens.css"));
    expect(decideHook("post-edit", "claude", { cwd: dir, tool_input: { file_path: "src/Card.tsx" } }, dir)).toEqual({ code: 0, stdout: "", stderr: "" });
  });
});

describe("the answers, by agent", () => {
  it("deny and feedback", () => {
    expect(denyAnswer("claude", "no")).toEqual({ code: 2, stdout: "", stderr: "no\n" });
    expect(denyAnswer("codex", "no")).toEqual({ code: 2, stdout: "", stderr: "no\n" });
    expect(feedbackAnswer("claude", "fix")).toEqual({ code: 2, stdout: "", stderr: "fix\n" });
    expect(feedbackAnswer("cursor", "fix")).toEqual({ code: 0, stdout: '{"additional_context":"fix"}\n', stderr: "" });
  });
});

describe("inspa hook (the command)", () => {
  const io = () => {
    const o = { out: "", err: "" };
    return { o, io: { out: (t: string) => (o.out += t), err: (t: string) => (o.err += t) } };
  };

  it("reads the agent's JSON from stdin and exits with the answer's code", async () => {
    const a = io();
    const stdin = JSON.stringify({ cwd: dir, tool_name: "Bash", tool_input: { command: "npm install zod" } });
    expect(await runHook(["pre-shell", "--agent", "claude"], a.io, dir, { stdin, env: {} })).toBe(2);
    expect(a.o.err).toContain("install or remove packages");
    const b = io();
    expect(await runHook(["pre-shell", "--agent=cursor"], b.io, dir, { stdin: JSON.stringify({ command: "ls" }), env: {} })).toBe(0);
    expect(JSON.parse(b.o.out)).toMatchObject({ permission: "allow" });
  });

  it("needs a known event and agent", async () => {
    for (const argv of [[], ["nope", "--agent", "claude"], ["pre-edit"], ["pre-edit", "--agent", "vim"], ["pre-edit", "--agent", "claude", "extra"]]) {
      const { o, io: cli } = io();
      expect(await runHook(argv, cli, dir, { stdin: "{}" }), argv.join(" ")).toBe(1);
      expect(o.err).toContain("Usage: inspa hook");
    }
  });

  it("input that is not JSON, or empty, never blocks the agent", async () => {
    const { o, io: cli } = io();
    expect(await runHook(["pre-edit", "--agent", "claude"], cli, dir, { stdin: "not json", env: {} })).toBe(0);
    expect(o.err).toContain("skipped");
    expect(await runHook(["post-edit", "--agent", "claude"], io().io, dir, { stdin: "", env: {} })).toBe(0);
  });

  it("is reachable as `inspa hook`, with --help", async () => {
    const { o, io: cli } = io();
    expect(await run(["hook", "--help"], cli, dir)).toBe(0);
    expect(o.out).toContain("Usage: inspa hook <event> --agent claude|cursor|codex");
  });
});
