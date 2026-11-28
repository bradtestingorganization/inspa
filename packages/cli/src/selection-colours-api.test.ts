import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EditHistory } from "@inspa/core";
import { createSelectionColoursApi } from "./selection-colours-api.js";
import { createSessionState, type SessionState } from "./session-state.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let server: Server;
let base: string;
let session: SessionState;
let history: EditHistory;

const CSS = `.card {\n  color: var(--color-ink-muted);\n  border: 1px solid #e3e5ea;\n}\n\n.card__meta {\n  color: var(--color-ink-muted);\n}\n`;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-colours-api-"));
  await mkdir(path.join(dir, "src"), { recursive: true });
  await writeFile(path.join(dir, "src/Card.css"), CSS);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "T");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  session = createSessionState(dir);
  history = new EditHistory();
  const api = createSelectionColoursApi({ root: dir, session, history });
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

const post = (body: unknown) => fetch(base + "/api/selection-colours", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("/api/selection-colours (#515)", () => {
  it("rewrites every named rule as one session step, and one undo restores it", async () => {
    const res = await post({
      from: "--color-ink-muted",
      to: "--color-ink",
      rules: [
        { file: "src/Card.css", selector: ".card" },
        { file: path.join(dir, "src/Card.css"), selector: ".card__meta" },
      ],
      route: "/",
    });
    const body = (await res.json()) as { ok: boolean; files: string[]; step: number; count: number; message: string };
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true, files: ["src/Card.css"], step: 1, count: 2 });
    expect(await readFile(path.join(dir, "src/Card.css"), "utf8")).toBe(CSS.replaceAll("--color-ink-muted", "--color-ink"));
    expect(session.current()!.checkpoints).toHaveLength(2);
    expect(session.current()!.checkpoints[1]).toMatchObject({ kind: "inspector", prompt: body.message, route: "/" });
    expect(history.last()).toMatchObject({ prompt: body.message, files: ["src/Card.css"] });

    const undo = await fetch(base + "/api/session/undo", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(undo.status).toBe(200);
    expect(await readFile(path.join(dir, "src/Card.css"), "utf8")).toBe(CSS);
  });

  it("raw → token; refuses a stale rule (422), a bad body (400) and GET (405)", async () => {
    const ok = await post({ from: "rgb(227, 229, 234)", to: "--color-border", rules: [{ file: "src/Card.css", selector: ".card" }] });
    expect(ok.status).toBe(200);
    expect(await readFile(path.join(dir, "src/Card.css"), "utf8")).toContain("border: 1px solid var(--color-border);");
    const stale = await post({ from: "--color-danger", to: "--color-ink", rules: [{ file: "src/Card.css", selector: ".card" }] });
    expect(stale.status).toBe(422);
    expect(((await stale.json()) as { reason: string }).reason).toBe("not-found");
    expect((await post({ from: "--a", to: "red", rules: [] })).status).toBe(400);
    expect((await fetch(base + "/api/selection-colours")).status).toBe(405);
  });
});
