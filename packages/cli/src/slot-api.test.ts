import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearComponentCache, EditHistory } from "@inspa/core";
import { createSlotApi } from "./slot-api.js";
import { createSessionState, type SessionState } from "./session-state.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let server: Server;
let base: string;
let session: SessionState;
let history: EditHistory;

const APP = `import { Card } from "./components/Card.js";\n\nexport function App() {\n  return (\n    <Card title="Invoices">\n      Paid\n      <b>now</b>\n    </Card>\n  );\n}\n`;
const SRC = "src/App.tsx:5:5";
const BADGE = { name: "Badge", file: "src/components/Badge.tsx" };

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-slot-api-"));
  await mkdir(path.join(dir, "src/components"), { recursive: true });
  await writeFile(
    path.join(dir, "src/components/Card.tsx"),
    `import type { ReactNode } from "react";\nexport function Card({ title, footer, children }: { title: ReactNode; footer?: ReactNode; children?: ReactNode }) {\n  return <section>{title}{children}{footer}</section>;\n}\n`,
  );
  await writeFile(path.join(dir, "src/components/Badge.tsx"), `export function Badge({ tone }: { tone: "info" | "warn" }) {\n  return <span className={tone} />;\n}\n`);
  await writeFile(path.join(dir, "src/App.tsx"), APP);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "T");
  git(dir, "config", "core.autocrlf", "false");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  session = createSessionState(dir);
  history = new EditHistory();
  const api = createSlotApi({ root: dir, session, history });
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
  clearComponentCache();
});

const post = (body: unknown) => fetch(base + "/api/slot-edit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("/api/slots and /api/slot-edit", () => {
  it("reads the slots, writes an edit as one session step with a diff, and undo restores it", async () => {
    const info = (await (await fetch(`${base}/api/slots?src=${encodeURIComponent(SRC)}`)).json()) as { slots: Array<{ name: string; items: unknown[]; required: boolean }>; component: unknown };
    expect(info.component).toEqual({ name: "Card", file: "src/components/Card.tsx" });
    expect(info.slots.map((s) => [s.name, s.items.length, s.required])).toEqual([["children", 2, false], ["title", 1, true], ["footer", 0, false]]);

    const res = await post({ src: SRC, op: { op: "insert", slot: "children", component: BADGE }, route: "/" });
    const body = (await res.json()) as { ok: boolean; files: string[]; step: number; message: string; src: string; diffs: Array<{ diff: string }>; importAdded: string };
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true, files: ["src/App.tsx"], step: 1, message: "<Card> children: added <Badge>", src: "src/App.tsx:6:5" });
    expect(body.diffs[0]!.diff).toContain('+      <Badge tone="info" />');
    expect(await readFile(path.join(dir, "src/App.tsx"), "utf8")).toBe(
      `import { Card } from "./components/Card.js";\nimport { Badge } from "./components/Badge.js";\n\nexport function App() {\n  return (\n    <Card title="Invoices">\n      Paid\n      <b>now</b>\n      <Badge tone="info" />\n    </Card>\n  );\n}\n`,
    );
    expect(session.current()!.checkpoints[1]).toMatchObject({ kind: "inspector", prompt: body.message, route: "/" });
    expect(history.last()).toMatchObject({ prompt: body.message, files: ["src/App.tsx"] });

    const undo = await fetch(base + "/api/session/undo", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(undo.status).toBe(200);
    expect(await readFile(path.join(dir, "src/App.tsx"), "utf8")).toBe(APP);
  });

  it("refuses with a reason and writes nothing", async () => {
    const required = await post({ src: SRC, op: { op: "clear", slot: "title" } });
    expect(required.status).toBe(422);
    expect(((await required.json()) as { reason: string }).reason).toBe("required");
    const notText = await post({ src: SRC, op: { op: "text", slot: "children", index: 1, text: "x" } });
    expect(((await notText.json()) as { reason: string }).reason).toBe("not-text");
    expect((await post({ src: SRC, op: { op: "fill", slot: "children", jsx: "<x />" } })).status).toBe(400);
    expect((await fetch(`${base}/api/slots`)).status).toBe(400);
    expect(await readFile(path.join(dir, "src/App.tsx"), "utf8")).toBe(APP);
  });
});
