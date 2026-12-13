// #1894: a prompt with nothing selected on a project without the build plugin (a runtime session, where every location
// must come as a token) lands in the focused screen's page, never refused 409 no-token and never in the shell or a
// component. The editor's anchor is the frame's first element (often the shell, an island, or the page's bare
// `file:1`); the server anchors the screen run on the page route discovery names, with a token it makes itself.
// Small copies of the real apps' layouts: React Router 7 framework mode (forge42-base-stack), TanStack file routes
// (shadcn-admin), Astro pages with a React island (astro-framework-react) and the Next App Router (tailwind-nextjs-blog).
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FakeAgent, noteRuntimeSession } from "@inspa/core";
import { createEditApi } from "./edit-api.js";
import { createSessionState } from "./session-state.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir = "";
let server: Server | undefined;
let endSession: (() => void) | undefined;

afterEach(async () => {
  endSession?.();
  endSession = undefined;
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
  if (dir) await rm(dir, { recursive: true, force: true });
});

async function project(files: Record<string, string>): Promise<{ repo: string; base: string }> {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-screen-anchor-"));
  const repo = path.join(dir, "repo");
  for (const [rel, text] of Object.entries({ ".gitignore": ".inspa/\nnode_modules/\n", ...files })) {
    await mkdir(path.dirname(path.join(repo, rel)), { recursive: true });
    await writeFile(path.join(repo, rel), text);
  }
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  // Opened through the proxy with no Inspa plugin in its config: a plain location is refused no-token.
  endSession = noteRuntimeSession(repo);
  const state = createSessionState(repo, { resume: false });
  const agent = new FakeAgent();
  const handle = createEditApi({ root: repo, agent: () => agent, session: state });
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (!handle(req, res, url.pathname) && !state.handle(req, res)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return { repo, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

/** The editor's nothing-selected prompt on the screen `route`, anchored where the frame said (`src`). */
async function screenPrompt(base: string, route: string, src: string) {
  const res = await fetch(`${base}/api/edit`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/x-ndjson" },
    body: JSON.stringify({
      prompt: "make the main heading say Hello",
      selection: { src, label: "Screen", rect: { x: 0, y: 0, width: 1280, height: 800 } },
      route,
      screen: { route, page: src.split(":")[0] },
    }),
  });
  const text = await res.text();
  const lines = text
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as { type: string; [k: string]: unknown });
  return { status: res.status, lines, text };
}

/** The files of `repo` that a run changed (git's view), sorted. */
const changed = (repo: string) =>
  execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: repo, encoding: "utf8" })
    .split("\n")
    .map((l) => l.slice(3).trim())
    .filter((f) => f && !f.startsWith(".inspa/") && f !== ".gitignore")
    .sort();

async function expectLandsIn(repo: string, base: string, route: string, src: string, page: string) {
  const { status, lines, text } = await screenPrompt(base, route, src);
  expect(status, text).toBe(200);
  expect(
    lines.find((l) => l.type === "error" || l.type === "stale-source"),
    text,
  ).toBeUndefined();
  expect(lines.at(-1), text).toMatchObject({ type: "done" });
  expect(changed(repo)).toEqual([page]);
  expect(await readFile(path.join(repo, page), "utf8")).toContain("data-inspa-edit");
}

const ROOT_TSX = `import { Outlet } from "react-router";
export default function App() {
  return (
    <html lang="en">
      <body className="shell">
        <Outlet />
      </body>
    </html>
  );
}
`;

describe("a screen run without the build plugin lands in the screen's page (#1894)", () => {
  it("React Router 7 framework mode: the frame's first element is app/root.tsx (the shell); app/routes/_index.tsx takes the edit", async () => {
    const { repo, base } = await project({
      "package.json": JSON.stringify({ name: "rr7", dependencies: { "react-router": "7.0.0" } }),
      "app/routes.ts": `import { flatRoutes } from "@react-router/fs-routes";\nexport default flatRoutes();\n`,
      "app/root.tsx": ROOT_TSX,
      "app/routes/_index.tsx": `export default function Index() {\n  return (\n    <main className="home">\n      <h1>Starter</h1>\n    </main>\n  );\n}\n`,
      // A test's router stub is not the app's router: it must not hide the file routes.
      "tests/setup.browser.tsx": `import { createRoutesStub } from "react-router";\nexport const Stub = createRoutesStub([{ path: "/", Component: () => <div /> }]);\n`,
    });
    await expectLandsIn(repo, base, "/", "app/root.tsx:5:7", "app/routes/_index.tsx");
  });

  it("TanStack file routes: a pathless `_authenticated/` index whose component lives in a feature folder (an `@/` alias)", async () => {
    const { repo, base } = await project({
      "package.json": JSON.stringify({ name: "tan", dependencies: { "@tanstack/react-router": "1.0.0" } }),
      "tsconfig.json": JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@/*": ["./src/*"] } } }),
      "src/routes/__root.tsx": `import { createRootRoute, Outlet } from "@tanstack/react-router";\nexport const Route = createRootRoute({ component: () => <Outlet /> });\n`,
      "src/routes/_authenticated/route.tsx": `import { createFileRoute } from "@tanstack/react-router";\nimport { Shell } from "@/components/shell";\nexport const Route = createFileRoute("/_authenticated")({ component: Shell });\n`,
      "src/routes/_authenticated/index.tsx": `import { createFileRoute } from "@tanstack/react-router";\nimport { Dashboard } from "@/features/dashboard";\n\nexport const Route = createFileRoute("/_authenticated/")({\n  component: Dashboard,\n});\n`,
      "src/components/shell.tsx": `import { Outlet } from "@tanstack/react-router";\nexport function Shell() {\n  return (\n    <div className="sidebar">\n      <Outlet />\n    </div>\n  );\n}\n`,
      "src/features/dashboard/index.tsx": `export function Dashboard() {\n  return (\n    <>\n      <h1>Overview</h1>\n    </>\n  );\n}\n`,
    });
    await expectLandsIn(repo, base, "/", "src/components/shell.tsx:4:5", "src/features/dashboard/index.tsx");
  });

  it("Astro: the frame only stamps the React island (src/components/Counter.tsx); src/pages/index.astro takes the edit", async () => {
    const { repo, base } = await project({
      "package.json": JSON.stringify({ name: "astro-react", dependencies: { astro: "5.0.0", react: "19.0.0" } }),
      "src/pages/index.astro": `---\nimport Counter from "../components/Counter";\nconst rows: Array<string> = [];\n---\n\n<html lang="en">\n  <body>\n    <main>\n      <Counter client:visible />\n    </main>\n  </body>\n</html>\n`,
      "src/components/Counter.tsx": `export default function Counter() {\n  return (\n    <div className="counter">\n      <button>Add one</button>\n    </div>\n  );\n}\n`,
    });
    await expectLandsIn(repo, base, "/", "src/components/Counter.tsx:3:5", "src/pages/index.astro");
    // Its markup, past the frontmatter (where `Array<string>` is no element).
    expect(await readFile(path.join(repo, "src/pages/index.astro"), "utf8")).toMatch(/<html data-inspa-edit="a"/);
  });

  it("Next App Router: the editor's anchor is the page's bare `file:1` (the frame drew nothing of it yet)", async () => {
    const { repo, base } = await project({
      "package.json": JSON.stringify({ name: "next-app", dependencies: { next: "15.0.0" } }),
      "app/layout.tsx": `export default function RootLayout({ children }: { children: React.ReactNode }) {\n  return (\n    <html lang="en">\n      <body>{children}</body>\n    </html>\n  );\n}\n`,
      "app/blog/page.tsx": `import type { Metadata } from "next";\nexport const metadata: Metadata = { title: "Blog" };\n\nexport default function BlogPage() {\n  return (\n    <section className="blog">\n      <h1>All posts</h1>\n    </section>\n  );\n}\n`,
    });
    await expectLandsIn(repo, base, "/blog", "app/blog/page.tsx:1", "app/blog/page.tsx");
  });
});
