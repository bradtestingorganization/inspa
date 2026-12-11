// Screen runs (#1138, SR-2): a run aimed at a screen is scoped to its page and exclusive imports, the prompt names the
// shared files read-only, and NEEDS_WIDER_SEARCH still escalates with the shared files named in the retry prompt.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { EditResult, EditTask } from "./adapter.js";
import { type ModeAttempt, runWithModes, scopedFiles, WIDER_MARKER } from "./mode.js";
import { buildEditPrompt } from "./prompt.js";
import { describeScreen, type ScreenScope } from "./screen.js";

const screen: ScreenScope = {
  route: "/projects",
  page: { file: "src/screens/ProjectsPage.tsx", line: 5, component: "ProjectsPage" },
  own: ["src/screens/ProjectsPage.tsx", "src/screens/ProjectsTable.tsx"],
  shared: [
    { file: "src/App.tsx", uses: 4 },
    { file: "src/layout/Layout.tsx", uses: 4 },
    { file: "src/screens/projects.ts", uses: 2 },
  ],
  screens: 4,
  declaredAt: "src/App.tsx:18",
};
const task = (over: Partial<EditTask> = {}, target = "src/screens/ProjectsPage.tsx"): EditTask => ({
  prompt: "Overdue rows louder",
  context: { target: { file: target, line: 5 }, screen },
  ...over,
});

let cwd = "";
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "inspa-screen-"));
  mkdirSync(join(cwd, "src/screens"), { recursive: true });
  writeFileSync(join(cwd, "src/screens/ProjectsPage.tsx"), 'import "./ProjectsPage.css";\nexport const ProjectsPage = () => null;\n');
  writeFileSync(join(cwd, "src/screens/ProjectsPage.css"), "h1 { color: red; }\n");
  writeFileSync(join(cwd, "src/screens/ProjectsTable.tsx"), "export const ProjectsTable = () => null;\n");
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

describe("screen runs (#1138)", () => {
  it("scopes a run on the page to its own files and their stylesheets, never the router or a layout", () => {
    const files = scopedFiles(task(), cwd)!;
    expect(files).toEqual(["src/screens/ProjectsPage.tsx", "src/screens/ProjectsTable.tsx", "src/screens/ProjectsPage.css"]);
    expect(files).not.toContain("src/App.tsx");
    expect(files).not.toContain("src/layout/Layout.tsx");
  });

  it("keeps the element path for an element in a shared file", () => {
    expect(scopedFiles(task({}, "src/layout/Layout.tsx"), cwd)).toEqual(["src/layout/Layout.tsx"]);
  });

  it("tells the agent to change this screen only, naming the shared files and their use counts", () => {
    const prompt = buildEditPrompt(task());
    expect(prompt).toContain(
      "Scope: the designer selected the SCREEN /projects, drawn by ProjectsPage (src/screens/ProjectsPage.tsx). Change this screen only.",
    );
    expect(prompt).toContain(
      "src/App.tsx (4 screens), src/layout/Layout.tsx (4 screens), src/screens/projects.ts (2 screens) are shared with other screens: don't edit them.",
    );
    expect(prompt).toContain(`If the change truly needs them, change nothing and reply ${WIDER_MARKER}.`);
    expect(describeScreen({ ...screen, shared: screen.shared.slice(0, 2) }, screen.page.file)[1]).toBe(
      "src/App.tsx (4 screens), src/layout/Layout.tsx (4 screens) are shared by all 4 screens: don't edit them.",
    );
  });

  it("warns an element in a shared file that every screen sharing it changes, without forbidding its own file", () => {
    const prompt = buildEditPrompt(task({}, "src/layout/Layout.tsx"));
    expect(prompt).toContain(
      "Scope: the designer is on the SCREEN /projects, but selected an element in src/layout/Layout.tsx, which 4 screens share: a change here shows on all of them.",
    );
    expect(prompt).not.toContain("don't edit them");
  });

  it("escalates on NEEDS_WIDER_SEARCH, and the open retry prompt names the shared files", async () => {
    const attempts: ModeAttempt[] = [];
    const t = task();
    const result = await runWithModes(t, { cwd }, async (a): Promise<EditResult> => {
      attempts.push(a);
      if (a.mode === "scoped") return { changedFiles: [], summary: `${WIDER_MARKER}: src/layout/Layout.tsx` };
      return { changedFiles: ["src/layout/Layout.tsx"], summary: "done" };
    });
    expect(attempts.map((a) => a.mode)).toEqual(["scoped", "open"]);
    expect(result).toMatchObject({ mode: "open", widened: true });
    const retry = attempts[1]!.retry!;
    expect(retry.shared?.map((s) => s.file)).toEqual(["src/App.tsx", "src/layout/Layout.tsx", "src/screens/projects.ts"]);
    expect(buildEditPrompt(t, { retry })).toContain(
      "These files are shared with other screens: src/App.tsx (4 screens), src/layout/Layout.tsx (4 screens), src/screens/projects.ts (2 screens).",
    );
  });
});
