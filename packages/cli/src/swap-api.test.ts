import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EditHistory } from "@inspa/core";
import { createSwapApi } from "./swap-api.js";
import { createSessionState, type SessionState } from "./session-state.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let server: Server;
let base: string;
let session: SessionState;
let history: EditHistory;

const APP = `import { Button } from "./components/Button.js";\n\nexport function App() {\n  return <main><Button variant="secondary">Go</Button></main>;\n}\n`;
const TARGET = "src/App.tsx:4:16";
const CARD = { name: "Card", file: "src/components/Card.tsx" };

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-swap-api-"));
  await mkdir(path.join(dir, "src/components"), { recursive: true });
  await writeFile(
    path.join(dir, "src/components/Button.tsx"),
    `import type { ButtonHTMLAttributes } from "react";\nexport function Button({ variant, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" }) { return <button className={variant} {...rest} />; }\n`,
  );
  await writeFile(path.join(dir, "src/components/Card.tsx"), `import type { HTMLAttributes } from "react";\nexport function Card(props: HTMLAttributes<HTMLElement>) { return <section {...props} />; }\n`);
  await writeFile(path.join(dir, "src/App.tsx"), APP);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "T");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  session = createSessionState(dir);
  history = new EditHistory();
  const api = createSwapApi({ root: dir, session, history });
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

const post = (body: unknown) => fetch(base + "/api/swap", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("/api/swap (#405)", () => {
  it("previews the dropped props, swaps as one session step, and undo restores the element and imports", async () => {
    const q = new URLSearchParams({ target: TARGET, name: CARD.name, file: CARD.file });
    const plan = (await (await fetch(`${base}/api/swap?${q.toString()}`)).json()) as Record<string, unknown>;
    expect(plan).toMatchObject({ fromTag: "Button", toTag: "Card", dropped: ["variant"], importRemoved: "Button" });
    expect(await readFile(path.join(dir, "src/App.tsx"), "utf8")).toBe(APP);

    const res = await post({ target: TARGET, component: CARD, route: "/" });
    const body = (await res.json()) as { ok: boolean; files: string[]; step: number; message: string; src: string };
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true, files: ["src/App.tsx"], step: 1, message: "Swapped <Button> → <Card> (dropped variant)", src: TARGET });
    expect(await readFile(path.join(dir, "src/App.tsx"), "utf8")).toBe(`import { Card } from "./components/Card.js";\n\nexport function App() {\n  return <main><Card>Go</Card></main>;\n}\n`);
    const s = session.current()!;
    expect(s.checkpoints[1]).toMatchObject({ kind: "swap", prompt: body.message, route: "/" });
    expect(history.last()).toMatchObject({ prompt: body.message, files: ["src/App.tsx"] });

    const undo = await fetch(base + "/api/session/undo", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(undo.status).toBe(200);
    expect(await readFile(path.join(dir, "src/App.tsx"), "utf8")).toBe(APP);
  });

  it("refuses the same component, a shared definition and a bad body", async () => {
    const same = await post({ target: TARGET, component: { name: "Button", file: "src/components/Button.tsx" } });
    expect(same.status).toBe(422);
    expect(((await same.json()) as { reason: string }).reason).toBe("same");
    const def = await post({ target: "src/components/Button.tsx:2:150", component: CARD });
    expect(((await def.json()) as { reason: string }).reason).toBe("definition");
    expect((await post({ target: TARGET })).status).toBe(400);
    expect((await fetch(`${base}/api/swap?target=${TARGET}`)).status).toBe(400);
    expect(await readFile(path.join(dir, "src/App.tsx"), "utf8")).toBe(APP);
  });
});
