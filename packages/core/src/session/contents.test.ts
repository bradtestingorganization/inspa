import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { designContents } from "./contents.js";
import { checkpoint, createSession, revertSteps, type Session } from "./session.js";

let root: string;
let s: Session;
const sh = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const write = (files: Record<string, string>) => {
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    writeFileSync(path.join(root, f), text);
  }
};
const step = async (files: Record<string, string>) => {
  write(files);
  await checkpoint(s, { kind: "text", summary: "Text" });
};
const TSCONFIG = { compilerOptions: { jsx: "preserve", paths: { "@/*": ["./*"] } }, include: ["**/*.ts"] };
const NEXT_BLOCK = "<!-- BEGIN:nextjs-agent-rules -->\nRead the docs.\n<!-- END:nextjs-agent-rules -->\n";

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-contents-"));
  sh("init", "-q", "-b", "main");
  sh("config", "user.email", "d@example.com");
  sh("config", "user.name", "D");
  sh("config", "commit.gpgsign", "false");
  write({ ".gitignore": ".inspa/\n", "app/page.tsx": "one\n", "app/b.tsx": "b\n", "next.config.js": "", "tsconfig.json": JSON.stringify(TSCONFIG) });
  sh("add", ".");
  sh("commit", "-qm", "init");
  s = await createSession(root, { name: "D" });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("leaves out prototypes, undone changes, Inspa's folder and what next dev writes", async () => {
  await step({
    "app/page.tsx": "two\n",
    "AGENTS.md": NEXT_BLOCK,
    "CLAUDE.md": "@AGENTS.md\n",
    "next-env.d.ts": "// types\n",
    "tsconfig.json": JSON.stringify({ ...TSCONFIG, compilerOptions: { ...TSCONFIG.compilerOptions, jsx: "react-jsx" }, include: ["**/*.ts", ".next/types"] }),
  });
  await step({ "inspa/README.md": "# inspa\n", "inspa/drafts/x/A.tsx": "proto\n" });
  await step({ "app/b.tsx": "bb\n" });
  await revertSteps(s, [3], { kind: "revert", summary: "Undid it", reverts: [3] });
  const { steps, files, base, tree } = await designContents(s);
  expect(steps).toEqual([1]);
  expect(files).toEqual([{ file: "app/page.tsx", status: "changed" }]);
  expect(sh("diff", "--name-only", base, tree)).toBe("app/page.tsx");
});

it("leaves out a file the app's own build wrote while a prototype was made, not one a change was made in", async () => {
  write({ "app/tags.json": "{}\n" });
  await step({ "app/page.tsx": "two\n" });
  write({ "app/tags.json": '{ "a": 1 }\n', "app/new-tags.json": "[]\n", "app/page.tsx": "three\n", "inspa/drafts/x/A.tsx": "proto\n" });
  await checkpoint(s, { kind: "prompt", prompt: "The whole prompt", component: "Prototype" });
  const { steps, files, base, tree } = await designContents(s);
  expect(steps).toEqual([1]);
  expect(files.map((f) => f.file)).toEqual(["app/page.tsx", "app/tags.json"]);
  expect(sh("diff", "--name-only", base, tree).split("\n")).toEqual(["app/page.tsx", "app/tags.json"]);
});

it("keeps someone's own words in AGENTS.md, and their own tsconfig settings", async () => {
  await step({ "AGENTS.md": `Use tabs.\n${NEXT_BLOCK}`, "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "~/*": ["./*"] } } }) });
  expect((await designContents(s)).files.map((f) => f.file)).toEqual(["AGENTS.md", "tsconfig.json"]);
});

it("holds nothing when a change was made and then made back by hand", async () => {
  await step({ "app/page.tsx": "two\n" });
  await step({ "app/page.tsx": "one\n" });
  const { steps, files, base, tree } = await designContents(s);
  expect([steps, files, tree]).toEqual([[], [], base]);
});
