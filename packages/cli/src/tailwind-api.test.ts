import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EditHistory } from "@inspa/core";
import { createTailwindApi } from "./tailwind-api.js";
import { readTokens } from "./server.js";
import { createSessionState, type SessionState } from "./session-state.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let server: Server;
let base: string;
let session: SessionState;
let history: EditHistory;

const TSX = `export function Card() {\n  return (\n    <div className="flex p-4 rounded-md">\n      <p className={\`text-sm \${tone}\`}>Hi</p>\n    </div>\n  );\n}\n`;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-tailwind-api-"));
  await mkdir(path.join(dir, "src"), { recursive: true });
  await writeFile(path.join(dir, "src/Card.tsx"), TSX);
  await writeFile(path.join(dir, "src/index.css"), `@import "tailwindcss";\n@theme { --color-brand: #ff3366; }\n`);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "T");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  session = createSessionState(dir);
  history = new EditHistory();
  const api = createTailwindApi({ root: dir, session, history });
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

const post = (body: unknown) => fetch(base + "/api/tailwind-edit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("/api/tailwind (#732)", () => {
  it("reports the detected version", async () => {
    const res = await fetch(base + "/api/tailwind");
    expect(await res.json()).toMatchObject({ tailwind: { version: 4, file: "src/index.css" } });
  });

  it("writes the classes as one session step; one undo restores the file", async () => {
    const res = await post({ items: [{ src: "src/Card.tsx:3:5", changes: [{ prop: "padding", value: "var(--spacing-6, 24px)", token: "--spacing-6" }, { prop: "background-color", value: "#ff3366" }] }], route: "/" });
    const body = (await res.json()) as { ok: boolean; files: string[]; step: number; message: string; offSystem: string[] };
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true, files: ["src/Card.tsx"], step: 1, offSystem: [] });
    expect(body.message).toBe("<div> p-4 → p-6 bg-brand (Tailwind classes)");
    expect(await readFile(path.join(dir, "src/Card.tsx"), "utf8")).toBe(TSX.replace('"flex p-4 rounded-md"', '"flex p-6 rounded-md bg-brand"'));
    expect(session.current()!.checkpoints[1]).toMatchObject({ kind: "inspector", prompt: body.message, route: "/" });
    expect(history.last()).toMatchObject({ prompt: body.message });

    const undo = await fetch(base + "/api/session/undo", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(undo.status).toBe(200);
    expect(await readFile(path.join(dir, "src/Card.tsx"), "utf8")).toBe(TSX);
  });

  it("a direct write (#1373) keeps the typed request as the step's headline and marks the step direct", async () => {
    const res = await post({ items: [{ src: "src/Card.tsx:3:5", changes: [{ prop: "padding", value: "var(--spacing-6, 24px)", token: "--spacing-6" }] }], direct: "  more   padding " });
    const body = (await res.json()) as { message: string };
    expect(res.status).toBe(200);
    expect(body.message).toBe("<div> p-4 → p-6 (Tailwind classes)");
    expect(session.current()!.checkpoints[1]).toMatchObject({ kind: "inspector", prompt: "more padding", summary: body.message, direct: true });
    expect(history.last()).toMatchObject({ prompt: "more padding", summary: body.message });
    const info = (await (await fetch(base + "/api/session")).json()) as { session: { steps: Array<{ direct?: boolean; prompt?: string }> } };
    expect(info.session.steps[1]).toMatchObject({ prompt: "more padding", direct: true });
    expect(info.session.steps[0]!.direct).toBeUndefined();
  });

  it("an off-scale value is an arbitrary class, flagged off-system", async () => {
    const res = await post({ items: [{ src: "src/Card.tsx:3:5", changes: [{ prop: "padding", value: "13px" }] }] });
    expect(await res.json()).toMatchObject({ ok: true, offSystem: ["p-[13px]"] });
  });

  it("a non-literal className is refused for the agent (422 agent: true); bad bodies 400; GET 405", async () => {
    const res = await post({ items: [{ src: "src/Card.tsx:4:7", changes: [{ prop: "color", value: "#ff3366" }] }] });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ ok: false, reason: "expression", agent: true });
    expect(await readFile(path.join(dir, "src/Card.tsx"), "utf8")).toBe(TSX);
    expect((await post({ items: [] })).status).toBe(400);
    expect((await fetch(base + "/api/tailwind-edit")).status).toBe(405);
  });

  it("GET /api/tokens lists the Tailwind scale after the project's tokens", () => {
    const { tokens } = readTokens(dir);
    expect(tokens).toContainEqual({ name: "--spacing-4", value: "16px", file: "tailwind" });
    // v4 `@theme` tokens are the project's own (discoverTokens finds them, #855), so they keep
    // their CSS file and are not listed a second time as Tailwind scale tokens.
    expect(tokens).toContainEqual({ name: "--color-brand", value: "#ff3366", file: "src/index.css" });
    expect(tokens.filter((t) => t.name === "--color-brand")).toHaveLength(1);
    expect(new Set(tokens.map((t) => t.name)).size).toBe(tokens.length);
  });
});
