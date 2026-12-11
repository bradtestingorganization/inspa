// Open runs through the product (#1133): `POST /api/edit` with nothing selected (`target: { kind: "open" }`) on a copy
// of the demo app (ledgerly) and on a router-less app, with the fake agent. The stream's first step after the context
// is the plan, and the edit changes only the planned files.
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { FakeAgent } from "@inspa/core";
import { createEditApi } from "./edit-api.js";
import { createSessionState } from "./session-state.js";

const LEDGERLY = fileURLToPath(new URL("../../../examples/ledgerly", import.meta.url));
const OPEN_LINE = "// FakeAgent open run: ";
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let server: Server | undefined;

async function serve(repo: string): Promise<string> {
  await writeFile(path.join(repo, ".gitignore"), ".inspa/\nnode_modules/\n");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  const state = createSessionState(repo, { resume: false });
  const agent = new FakeAgent();
  const handle = createEditApi({ root: repo, agent: () => agent, session: state });
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (!handle(req, res, url.pathname) && !state.handle(req, res)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** Post an open run and read its NDJSON stream. */
async function openRun(base: string, prompt: string, target: object = { kind: "open" }) {
  const res = await fetch(`${base}/api/edit`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/x-ndjson" },
    body: JSON.stringify({ prompt, target }),
  });
  const lines = (await res.text())
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as { type: string; [k: string]: unknown });
  return { status: res.status, lines };
}

afterEach(async () => {
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
  await rm(dir, { recursive: true, force: true });
});

describe("POST /api/edit with nothing selected (#1133)", () => {
  async function ledgerly() {
    dir = await mkdtemp(path.join(tmpdir(), "inspa-open-run-"));
    const repo = path.join(dir, "repo");
    await cp(LEDGERLY, repo, { recursive: true, filter: (src) => !src.includes("node_modules") && !src.includes(`${path.sep}.inspa`) });
    return { repo, base: await serve(repo) };
  }

  it("AC1: 'make the invoices table header bold' plans and edits the invoices page file only", async () => {
    const { repo, base } = await ledgerly();
    const { status, lines } = await openRun(base, "make the invoices table header bold", { kind: "open", visible: ["/invoices"], focus: "/invoices" });
    expect(status).toBe(200);
    const types = lines.map((l) => l.type);
    const plan = lines.find((l) => l.type === "plan");
    expect(plan, JSON.stringify(lines.at(-1))).toMatchObject({
      screens: ["/invoices"],
      items: [{ file: "src/billing/InvoicesPage.tsx", screen: "/invoices" }],
    });
    // The run's first step: right after it started and built its context, before the agent says anything.
    expect(types.slice(0, 4)).toEqual(["thread", "started", "context", "plan"]);
    const done = lines.at(-1)!;
    expect(done).toMatchObject({ type: "done", files: ["src/billing/InvoicesPage.tsx"] });
    expect(await readFile(path.join(repo, "src/billing/InvoicesPage.tsx"), "utf8")).toContain(`${OPEN_LINE}make the invoices table header bold`);
    expect(git(repo, "status", "--porcelain", "--", "src")).toBe("M src/billing/InvoicesPage.tsx");
    // The thread shows the plan as a progress line.
    const thread = (await (await fetch(`${base}/api/session/thread`)).json()) as { entries: Array<{ progress: string[] }> };
    expect(thread.entries.at(-1)?.progress).toContain("Plan: InvoicesPage.tsx (/invoices)");
  });

  it("AC2: 'add a footer to every screen' edits the shared shell, and the plan says so", async () => {
    const { repo, base } = await ledgerly();
    const { lines } = await openRun(base, "add a footer to every screen");
    expect(lines.find((l) => l.type === "plan")).toMatchObject({ screens: ["*"], items: [{ file: "src/App.tsx", screen: "*" }] });
    expect(lines.at(-1)).toMatchObject({ type: "done", files: ["src/App.tsx"] });
    expect(git(repo, "status", "--porcelain", "--", "src")).toBe("M src/App.tsx");
  });

  it("AC3: an app with no router still runs and edits the entry's components", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "inspa-open-run-"));
    const repo = path.join(dir, "repo");
    await mkdir(path.join(repo, "src"), { recursive: true });
    await writeFile(path.join(repo, "package.json"), '{ "name": "plain", "private": true }\n');
    await writeFile(
      path.join(repo, "src/main.tsx"),
      'import { createRoot } from "react-dom/client";\nimport { App } from "./App";\ncreateRoot(document.body).render(<App />);\n',
    );
    await writeFile(path.join(repo, "src/App.tsx"), 'import { Counter } from "./Counter";\nexport function App() {\n  return <main><Counter /></main>;\n}\n');
    await writeFile(path.join(repo, "src/Counter.tsx"), "export function Counter() {\n  return <button>0</button>;\n}\n");
    const base = await serve(repo);
    const { lines } = await openRun(base, "make the counter bigger");
    expect(lines.find((l) => l.type === "plan")).toMatchObject({ screens: [], items: [{ file: "src/Counter.tsx" }] });
    expect(lines.at(-1)).toMatchObject({ type: "done", files: ["src/Counter.tsx"] });
  });

  it("refuses a request with no selection and no open target", async () => {
    const { base } = await ledgerly();
    const res = await fetch(`${base}/api/edit`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt: "x" }) });
    expect(res.status).toBe(400);
    const bad = await fetch(`${base}/api/edit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "x", target: { kind: "screen" } }),
    });
    expect(bad.status).toBe(400);
  });
});
