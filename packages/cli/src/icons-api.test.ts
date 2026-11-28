import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EditHistory } from "@inspa/core";
import { createIconsApi } from "./icons-api.js";
import { createSessionState, type SessionState } from "./session-state.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let server: Server;
let base: string;
let session: SessionState;
let history: EditHistory;

const APP = `import { HelpIcon } from "./components/icons/HelpIcon";\n\nexport function App() {\n  return <button><HelpIcon className="i" /> Help</button>;\n}\n`;
const TARGET = "src/App.tsx:4:10";

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-icons-api-"));
  await mkdir(path.join(dir, "src/components/icons"), { recursive: true });
  await writeFile(path.join(dir, "package.json"), JSON.stringify({ name: "x", dependencies: { react: "^19" } }));
  await writeFile(path.join(dir, "src/components/icons/HelpIcon.tsx"), `export function HelpIcon() {\n  return <svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" /></svg>;\n}\n`);
  await writeFile(path.join(dir, "src/components/icons/InfoIcon.tsx"), `export function InfoIcon() {\n  return <svg viewBox="0 0 16 16"><path d="M8 7v4" /></svg>;\n}\n`);
  await writeFile(path.join(dir, "src/App.tsx"), APP);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "T");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  session = createSessionState(dir);
  history = new EditHistory();
  const api = createIconsApi({ root: dir, session, history });
  server = createServer((req, res) => {
    const p = new URL(req.url ?? "/", "http://x").pathname;
    if (!api(req, res, p) && !session.handle(req, res)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await rm(dir, { recursive: true, force: true });
});

const post = (body: unknown) => fetch(base + "/api/icons/swap", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const undo = () => fetch(base + "/api/session/undo", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
const INFO = { name: "InfoIcon", from: "src/components/icons/InfoIcon.tsx" };

describe("/api/icons (#473)", () => {
  it("lists the repo's icons, finds the wrapped icon and serves a preview", async () => {
    const list = (await (await fetch(`${base}/api/icons`)).json()) as { sources: unknown[]; icons: Array<{ name: string }> };
    expect(list.sources).toEqual([{ kind: "local", label: "src/components/icons", count: 2 }]);
    expect(list.icons.map((i) => i.name)).toEqual(["HelpIcon", "InfoIcon"]);
    const at = (await (await fetch(`${base}/api/icons/at?target=${TARGET}`)).json()) as Record<string, unknown>;
    expect(at).toMatchObject({ name: "HelpIcon", wrapped: true, src: "src/App.tsx:4:18" });
    const preview = await fetch(`${base}/api/icons/preview?name=InfoIcon&from=src/components/icons/InfoIcon.tsx`);
    expect(preview.headers.get("content-type")).toBe("image/svg+xml");
    expect(preview.headers.get("content-security-policy")).toContain("sandbox");
    expect(await preview.text()).toBe('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M8 7v4"/></svg>');
    expect((await fetch(`${base}/api/icons/preview?name=X&from=../etc/passwd`)).status).toBe(404);
  });

  it("swaps as one session step; undo restores the old icon", async () => {
    const res = await post({ target: TARGET, icon: INFO, route: "/" });
    const body = (await res.json()) as Record<string, unknown>;
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true, files: ["src/App.tsx"], step: 1, message: "Swapped icon HelpIcon → InfoIcon", src: TARGET });
    expect(await readFile(path.join(dir, "src/App.tsx"), "utf8")).toBe(APP.replace(/HelpIcon/g, "InfoIcon"));
    expect(session.current()!.checkpoints[1]).toMatchObject({ kind: "inspector", prompt: body.message, route: "/" });
    expect(history.last()).toMatchObject({ prompt: body.message, files: ["src/App.tsx"] });
    expect((await undo()).status).toBe(200);
    expect(await readFile(path.join(dir, "src/App.tsx"), "utf8")).toBe(APP);
  });

  it("refuses a non-icon selection, an unknown icon and a bad body; nothing changes", async () => {
    await writeFile(path.join(dir, "src/App.tsx"), `export function App() {\n  return <main><p>Hi</p></main>;\n}\n`);
    const notIcon = await post({ target: "src/App.tsx:2:10", icon: INFO });
    expect(notIcon.status).toBe(422);
    expect(((await notIcon.json()) as { reason: string }).reason).toBe("not-icon");
    expect((await fetch(`${base}/api/icons/at?target=src/App.tsx:2:10`)).status).toBe(422);
    await writeFile(path.join(dir, "src/App.tsx"), APP);
    const unknown = await post({ target: TARGET, icon: { name: "Nope", from: "lucide-react" } });
    expect(((await unknown.json()) as { reason: string }).reason).toBe("unknown-icon");
    expect((await post({ target: TARGET })).status).toBe(400);
    expect((await fetch(`${base}/api/icons/swap`)).status).toBe(405);
    expect(await readFile(path.join(dir, "src/App.tsx"), "utf8")).toBe(APP);
  });
});
