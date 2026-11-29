import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EditHistory } from "@inspa/core";
import { createSessionState, type SessionState } from "./session-state.js";
import { createStyleEditApi } from "./style-edit-api.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let server: Server;
let base: string;
let session: SessionState;
let history: EditHistory;

const TSX = `import "./Card.css";\n\nexport function Card() {\n  return (\n    <div className="card">\n      <h2 className="card-title">Hi</h2>\n      <p className="note">One</p>\n      <p className="note">Two</p>\n    </div>\n  );\n}\n`;
const CSS = `.card {\n  padding: var(--space-2);\n}\n\n.card-title {\n  padding: var(--space-2);\n  color: var(--color-ink);\n}\n\n.note {\n  padding: var(--space-2);\n}\n`;
const TOKENS = `:root {\n  --space-2: 8px;\n  --space-3: 12px;\n  --color-ink: #0e0f12;\n  --color-danger: #b42318;\n}\n`;
const TITLE = "src/Card.tsx:6:7";

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-style-edit-api-"));
  await mkdir(path.join(dir, "src"), { recursive: true });
  await writeFile(path.join(dir, "src/Card.tsx"), TSX);
  await writeFile(path.join(dir, "src/Card.css"), CSS);
  await writeFile(path.join(dir, "src/tokens.css"), TOKENS);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "T");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  session = createSessionState(dir);
  history = new EditHistory();
  const api = createStyleEditApi({ root: dir, session, history });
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

const post = (body: unknown) =>
  fetch(base + "/api/style-edit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const css = () => readFile(path.join(dir, "src/Card.css"), "utf8");

describe("POST /api/style-edit (#1373)", () => {
  it("writes the token into the element's own rule as one direct step; one undo restores the file", async () => {
    const res = await post({
      src: TITLE,
      changes: [{ prop: "padding", value: "var(--space-3)", token: "--space-3", from: "8px" }],
      direct: "more padding",
      route: "/",
    });
    const body = (await res.json()) as { ok: boolean; files: string[]; step: number; message: string };
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true, files: ["src/Card.css"], step: 1 });
    expect(body.message).toBe(".card-title padding: var(--space-2) → var(--space-3) (Card.css)");
    expect(await css()).toBe(CSS.replace(".card-title {\n  padding: var(--space-2);", ".card-title {\n  padding: var(--space-3);"));
    expect(session.current()!.checkpoints[1]).toMatchObject({
      kind: "inspector",
      prompt: "more padding",
      summary: body.message,
      src: TITLE,
      route: "/",
      direct: true,
    });
    expect(history.last()).toMatchObject({ prompt: "more padding", summary: body.message, files: ["src/Card.css"] });

    const info = (await (await fetch(base + "/api/session")).json()) as { session: { steps: Array<Record<string, unknown>> } };
    expect(info.session.steps[1]).toMatchObject({ kind: "inspector", prompt: "more padding", direct: true });

    const undo = await fetch(base + "/api/session/undo", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(undo.status).toBe(200);
    expect(await css()).toBe(CSS);
  });

  it("resolves the project's tokens to check the rule against the page (a colour, by value)", async () => {
    const res = await post({ src: TITLE, changes: [{ prop: "color", value: "var(--color-danger)", from: "rgb(14, 15, 18)" }] });
    expect(res.status).toBe(200);
    expect(await css()).toContain("  color: var(--color-danger);");
    // Without `direct` it is an ordinary style step.
    expect(session.current()!.checkpoints[1]!.direct).toBeUndefined();
  });

  it("refusals leave the files alone and are for the agent (422 agent: true)", async () => {
    const shared = await post({ src: "src/Card.tsx:7:7", changes: [{ prop: "padding", value: "var(--space-3)", from: "8px" }], direct: "more padding" });
    expect(shared.status).toBe(422);
    expect(await shared.json()).toMatchObject({ ok: false, reason: "shared", agent: true });
    const mismatch = await post({ src: TITLE, changes: [{ prop: "padding", value: "var(--space-3)", from: "24px" }] });
    expect(await mismatch.json()).toMatchObject({ ok: false, reason: "mismatch", agent: true });
    expect(await css()).toBe(CSS);
    expect(session.current()?.checkpoints.length ?? 1).toBe(1);
  });

  it("the scope chip's size goes into an @media block as one step; one undo restores the file (IN-3, #703)", async () => {
    const res = await post({
      src: TITLE,
      changes: [{ prop: "padding", value: "var(--space-3)", from: "8px" }],
      media: "(min-width: 768px)",
      themes: ["light"],
      route: "/",
    });
    const body = (await res.json()) as { ok: boolean; files: string[]; step: number; message: string; changes: unknown[] };
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true, files: ["src/Card.css"], step: 1 });
    expect(body.changes).toEqual([
      { prop: "padding", file: "src/Card.css", selector: ".card-title", media: "(min-width: 768px)", before: null, after: "var(--space-3)" },
    ]);
    expect(body.message).toBe("@media (min-width: 768px) .card-title padding: var(--space-3) (Card.css)");
    expect(await css()).toBe(
      CSS.replace(
        "  color: var(--color-ink);\n}\n",
        "  color: var(--color-ink);\n}\n\n@media (min-width: 768px) {\n  .card-title {\n    padding: var(--space-3);\n  }\n}\n",
      ),
    );
    expect(session.current()!.checkpoints[1]).toMatchObject({ kind: "inspector", summary: body.message, src: TITLE });

    const undo = await fetch(base + "/api/session/undo", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(undo.status).toBe(200);
    expect(await css()).toBe(CSS);
  });

  it("dark only on a dark frame: the rule's token is checked with its dark value, and a .dark rule is added", async () => {
    await writeFile(path.join(dir, "src/tokens.css"), TOKENS + ".dark {\n  --color-ink: #f4f4f5;\n}\n");
    const res = await post({ src: TITLE, changes: [{ prop: "color", value: "var(--color-danger)", from: "rgb(244, 244, 245)" }], themes: ["dark"] });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { changes: unknown[] }).changes).toEqual([
      { prop: "color", file: "src/Card.css", selector: ".dark .card-title", before: null, after: "var(--color-danger)" },
    ]);
    expect(await css()).toContain("  color: var(--color-ink);\n}\n\n.dark .card-title {\n  color: var(--color-danger);\n}\n\n.note");
  });

  it("dark only in a project without a dark rule is 422 no-dark for the agent; a bad media condition is 400", async () => {
    const dark = await post({ src: TITLE, changes: [{ prop: "color", value: "var(--color-danger)", from: "rgb(14, 15, 18)" }], themes: ["dark"] });
    expect(dark.status).toBe(422);
    expect(await dark.json()).toMatchObject({ ok: false, reason: "no-dark", agent: true });
    const bad = await post({ src: TITLE, changes: [{ prop: "padding", value: "var(--space-3)", from: "8px" }], media: "(min-width: 1px) { } * {" });
    expect(bad.status).toBe(400);
    expect(await css()).toBe(CSS);
  });

  it("an unchanged value is 422 without agent; bad bodies 400; GET 405", async () => {
    const same = await post({ src: TITLE, changes: [{ prop: "padding", value: "var(--space-2)", from: "8px" }] });
    expect(same.status).toBe(422);
    const body = (await same.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: false, reason: "unchanged" });
    expect(body.agent).toBeUndefined();
    expect((await post({ src: TITLE, changes: [] })).status).toBe(400);
    expect((await post({ src: TITLE, changes: [{ prop: "padding", value: "8px; } * { display: none", from: "8px" }] })).status).toBe(400);
    expect((await fetch(base + "/api/style-edit")).status).toBe(405);
  });
});
