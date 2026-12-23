// Screen runs (#1138, SR-2): a run aimed at a screen is told its page and which files other screens share.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { EditTask } from "./adapter.js";
import { scopedFiles } from "./mode.js";
import { buildEditPrompt } from "./prompt.js";
import type { ScreenScope } from "./screen.js";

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
  it("never limits a run on a screen to files: the request can need new ones", () => {
    expect(scopedFiles(task(), cwd)).toBeUndefined();
  });

  it("tells the agent which screen it is about, naming the shared files and their use counts", () => {
    const prompt = buildEditPrompt(task());
    expect(prompt).toContain(
      "Scope: the designer selected the SCREEN /projects, drawn by ProjectsPage (src/screens/ProjectsPage.tsx). The request is about this screen; it may need new files.",
    );
    expect(prompt).toContain(
      "src/App.tsx (4 screens), src/layout/Layout.tsx (4 screens), src/screens/projects.ts (2 screens) are shared with other screens: a change there shows on all of them, so make it there only when the request needs it.",
    );
  });

  it("warns an element in a shared file that every screen sharing it changes, without forbidding its own file", () => {
    const prompt = buildEditPrompt(task({}, "src/layout/Layout.tsx"));
    expect(prompt).toContain(
      "Scope: the designer is on the SCREEN /projects, but selected an element in src/layout/Layout.tsx, which 4 screens share: a change here shows on all of them.",
    );
  });
});
