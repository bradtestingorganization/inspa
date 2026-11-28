/**
 * Integration tests for Make token (#409): `GET /api/make-token` (dry run) and `POST /api/edit`
 * with `token`, on the real Inspa server with a design session and the FakeAgent, on a temp
 * git copy of examples/invoices. The tokens file and the component change in one step.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent, firstJsxLine } from "@inspa/core";
import { createSessionState, startInspaServer, type InspaServer } from "../src/index.js";
import { useInvoicesRepo } from "./fixtures/invoices-repo.js";

const fakeUi = fileURLToPath(new URL("./fixtures/fake-ui/", import.meta.url));
const FILE = "src/billing/InvoiceTable.tsx";
const TOKENS = "src/tokens.css";

let dir: string;
let server: InspaServer | undefined;

const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "pipe" }).toString();
const read = (f: string) => readFileSync(join(dir, f), "utf8");

// examples/invoices committed once per file, copied per test (#432).
const invoicesRepo = useInvoicesRepo("inspa-make-token-");

beforeEach(async () => {
  dir = invoicesRepo();
  const session = createSessionState(dir);
  server = await startInspaServer({
    uiDir: fakeUi,
    appUrl: "http://localhost:5999/",
    port: 0,
    edit: { root: dir, agent: new FakeAgent(), session },
    api: async (req, res) => session.handle(req, res),
  });
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const headers = () => ({ "content-type": "application/json", origin: new URL(server!.url).origin });
const post = (path: string, body: unknown = {}) =>
  fetch(new URL(path, server!.url), { method: "POST", headers: headers(), body: JSON.stringify(body) });
const get = (path: string) => fetch(new URL(path, server!.url), { headers: headers() });

describe("Make token API (#409)", () => {
  it("the dry run names the tokens file, or refuses a name in use, writing nothing", async () => {
    expect(await (await get("/api/make-token")).json()).toEqual({ ok: true, tokensFile: TOKENS });
    expect(await (await get("/api/make-token?name=--color-brand-2&value=%23ff3366&kind=color")).json()).toEqual({ ok: true, tokensFile: TOKENS });
    const dup = await get("/api/make-token?name=--color-accent&value=%23000");
    expect(dup.status).toBe(422);
    expect(await dup.json()).toMatchObject({ ok: false, reason: "exists", error: "The design system already has --color-accent" });
    expect((await get("/api/make-token?name=color&value=%23000")).status).toBe(400);
    expect(git("status", "--porcelain")).toBe("");
  });

  it("an edit with a token changes the tokens file and the component in one step; one undo reverts both", async () => {
    const before = { tokens: read(TOKENS), file: read(FILE) };
    const line = firstJsxLine(before.file);
    const res = await post("/api/edit", {
      selection: { src: `${FILE}:${line}:5`, component: "InvoiceTable" },
      prompt: "- color: var(--color-brand-2)",
      token: { name: "--color-brand-2", value: "#ff3366", kind: "color" },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { files: string[] };
    expect([...body.files].sort()).toEqual([FILE, TOKENS].sort());
    expect(read(TOKENS)).toContain("  --color-danger-bg: #fdeceb;\n  --color-brand-2: #ff3366;\n");
    expect(read(FILE)).not.toBe(before.file);
    const tokens = (await (await get("/api/tokens")).json()) as { tokens: Array<{ name: string }> };
    expect(tokens.tokens.map((t) => t.name)).toContain("--color-brand-2");

    const s = (await (await get("/api/session")).json()) as { session: { cur: number; steps: Array<{ kind: string; files?: string[] }> } };
    expect(s.session.cur).toBe(1);
    expect([...(s.session.steps[1]!.files ?? [])].sort()).toEqual([FILE, TOKENS].sort());

    expect((await post("/api/undo")).status).toBe(200);
    expect(read(TOKENS)).toBe(before.tokens);
    expect(read(FILE)).toBe(before.file);
    expect(git("status", "--porcelain")).toBe("");
  });

  it("refuses a duplicate token before any job starts", async () => {
    const res = await post("/api/edit", {
      selection: { src: `${FILE}:${firstJsxLine(read(FILE))}:5` },
      prompt: "- color: var(--space-1)",
      token: { name: "--space-1", value: "5px" },
    });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ ok: false, reason: "token-refused" });
    const bad = await post("/api/edit", { selection: { src: `${FILE}:1:1` }, prompt: "x", token: { name: "--x", value: "red; }" } });
    expect(bad.status).toBe(400);
    expect(git("status", "--porcelain")).toBe("");
  });
});
