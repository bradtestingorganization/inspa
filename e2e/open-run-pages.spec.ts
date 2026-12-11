// Open runs plan from the real pages and shell, OP-4 (#1387): a prompt with nothing selected on the react-router fixture
// (SR-7), with the fake agent, against the real server:
// - "make the projects title bold" plans and changes src/screens/ProjectsPage.tsx, the page SR-1 resolves for /projects
//   (the old name guess picked ProjectPage.tsx, the detail page), and nothing else (git status);
// - "add a footer to every screen" plans the layout, src/layout/Layout.tsx, once for every screen, and changes only it.
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, product, removeDir, startInspa } from "./helpers";

const fixture = join(product, "e2e", "fixtures", "react-router-app");

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-open-run-pages-", fixture);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

const git = (...args: string[]) => execFileSync("git", args, { cwd: app, stdio: "pipe" }).toString();
/** The files the run changed since the baseline, from git. */
const changed = () =>
  git("status", "--porcelain", "--untracked-files=all", "--", "src")
    .split("\n")
    .filter(Boolean)
    .map((l) => l.slice(3))
    .sort();

/** The app's own files a run reports (the dev server's dependency cache under node_modules/.vite can churn meanwhile). */
const srcFiles = (r: Reply) => r.files.filter((f) => f.startsWith("src/"));

interface Reply {
  files: string[];
  message?: string;
}

test("nothing selected: the plan names the page discovery resolves, and the layout once for every screen", async ({ request }) => {
  test.setTimeout(120_000);
  const headers = { origin: new URL(baseUrl).origin };
  const edit = async (prompt: string): Promise<Reply> => {
    const res = await request.post(new URL("/api/edit", baseUrl).toString(), {
      headers,
      data: { prompt, target: { kind: "open", visible: ["/", "/projects"] } },
      timeout: 90_000,
    });
    expect(res.status(), await res.text()).toBe(200);
    return (await res.json()) as Reply;
  };

  const page = await edit("make the projects title bold");
  expect(srcFiles(page)).toEqual(["src/screens/ProjectsPage.tsx"]);
  expect(changed()).toEqual(["src/screens/ProjectsPage.tsx"]);
  expect(git("diff", "--", "src/screens/ProjectsPage.tsx")).toContain("+// FakeAgent open run: make the projects title bold");
  git("checkout", "--", "src");

  const footer = await edit("add a footer to every screen");
  expect(srcFiles(footer)).toEqual(["src/layout/Layout.tsx"]);
  expect(changed()).toEqual(["src/layout/Layout.tsx"]);
  expect(footer.message ?? "").toContain("every screen");
  git("checkout", "--", "src");
});
