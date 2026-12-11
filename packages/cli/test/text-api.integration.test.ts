/**
 * Integration tests for inline text editing (#236): `GET /api/text` and `POST /api/text-edit` on the
 * real Inspa server with a design session, on a temp git copy of examples/ledgerly. No agent runs.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentAdapter } from "@inspa/core";
import { createSessionState, startInspaServer, type InspaServer } from "../src/index.js";
import { useLedgerlyRepo } from "./fixtures/ledgerly-repo.js";

const fakeUi = fileURLToPath(new URL("./fixtures/fake-ui/", import.meta.url));
const TABLE = "src/billing/InvoiceTable.tsx";
const HEADER = "src/layout/PageHeader.tsx";

let dir: string;
let server: InspaServer | undefined;
let agentRuns = 0;
const agent: AgentAdapter = {
  name: "never",
  run: async () => {
    agentRuns++;
    throw new Error("the agent must not run for a text edit");
  },
};

const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "pipe" }).toString();
const read = (f: string) => readFileSync(join(dir, f), "utf8");
/** `file:line:col` of the first `needle` in `file`. */
function loc(file: string, needle: string): string {
  const lines = read(file).split(/\r?\n/);
  const i = lines.findIndex((l) => l.includes(needle));
  return `${file}:${i + 1}:${lines[i]!.indexOf(needle) + 1}`;
}

// examples/ledgerly committed once per file, copied per test (#432).
const invoicesRepo = useLedgerlyRepo("inspa-text-api-");

beforeEach(async () => {
  dir = invoicesRepo();
  agentRuns = 0;
  const session = createSessionState(dir);
  server = await startInspaServer({
    uiDir: fakeUi,
    appUrl: "http://localhost:5999/",
    port: 0,
    edit: { root: dir, agent, session },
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

describe("inline text editing API (#236)", () => {
  it("records the app route the step was made on (#264), and drops a route that isn't a path", async () => {
    const src = loc(TABLE, '<th scope="col">Customer</th>');
    expect((await post("/api/text-edit", { src, text: "Client", route: "/invoices?state=empty" })).status).toBe(200);
    const src2 = loc(TABLE, '<th scope="col">Client</th>');
    expect((await post("/api/text-edit", { src: src2, text: "Buyer", route: "https://evil.example/" })).status).toBe(200);
    const { session } = (await (await get("/api/session")).json()) as { session: { steps: Array<{ n: number; route?: string }> } };
    expect(session.steps[1]).toMatchObject({ n: 1, route: "/invoices?state=empty" });
    expect(session.steps[2]!.route).toBeUndefined();
  });

  it("rewrites static JSX text as a `text` session step that undo reverts", async () => {
    const src = loc(TABLE, '<th scope="col">Customer</th>');
    const original = read(TABLE);
    expect(await (await get(`/api/text?src=${encodeURIComponent(src)}`)).json()).toMatchObject({ editable: true, text: "Customer", src });

    const res = await post("/api/text-edit", { src, text: "Client", expect: "Customer" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { files: string[]; diffs: Array<{ diff: string }>; message: string; step: number };
    expect(body).toMatchObject({ ok: true, file: TABLE, files: [TABLE], message: 'Text: "Customer" → "Client"', step: 1 });
    expect(body.diffs[0]!.diff).toContain('+          <th scope="col">Client</th>');
    expect(read(TABLE)).toBe(original.replace(">Customer<", ">Client<"));
    expect(agentRuns).toBe(0);

    const s = (await (await get("/api/session")).json()) as { session: { cur: number; steps: Array<{ kind: string; prompt?: string; files?: string[] }> } };
    expect(s.session.cur).toBe(1);
    expect(s.session.steps[1]).toMatchObject({ kind: "text", prompt: 'Text: "Customer" → "Client"', files: [TABLE] });

    expect((await post("/api/undo")).status).toBe(200);
    expect(read(TABLE)).toBe(original);
    expect(git("status", "--porcelain")).toBe("");
  });

  it("refuses text from a prop, a stale page, and bad requests, changing nothing", async () => {
    const title = loc(HEADER, "<h1");
    expect(await (await get(`/api/text?src=${encodeURIComponent(title)}`)).json()).toMatchObject({
      editable: false,
      reason: "expression",
      expr: "title",
      message: "This text comes from code ({title}); use the prompt.",
    });
    const refused = await post("/api/text-edit", { src: title, text: "Bills" });
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({ ok: false, reason: "expression", expr: "title" });

    const src = loc(TABLE, '<th scope="col">Customer</th>');
    const stale = await post("/api/text-edit", { src, text: "Client", expect: "Buyer" });
    expect(stale.status).toBe(422);
    expect(await stale.json()).toMatchObject({ reason: "stale" });

    expect((await post("/api/text-edit", { text: "x" })).status).toBe(400);
    expect((await get("/api/text")).status).toBe(400);
    expect(git("status", "--porcelain")).toBe("");
    expect(agentRuns).toBe(0);
  });

  it("edits translated text in its locale file (#1005) as a `text` step that undo reverts", async () => {
    const HELLO = "src/Hello.tsx";
    const EN = "src/locales/en.json";
    const en = `{\n  "hello": {\n    "title": "Invoices"\n  }\n}\n`;
    writeFileSync(join(dir, HELLO), `const t = (key: string) => key;\nexport function Hello() {\n  return <h1>{t("hello.title")}</h1>;\n}\n`);
    mkdirSync(join(dir, "src/locales"), { recursive: true });
    writeFileSync(join(dir, EN), en);
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "i18n fixture");

    const h1 = loc(HELLO, "<h1");
    const info = (await (await get(`/api/text?src=${encodeURIComponent(h1)}&text=Invoices`)).json()) as Record<string, unknown>;
    expect(info).toMatchObject({ editable: true, kind: "locale", file: EN, via: "hello.title", at: `${EN}:3:14` });

    // The value no longer what the designer saw: refused, nothing written.
    let res = await post("/api/text-edit", { src: h1, text: "Bills", expect: "Receipts" });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ ok: false, reason: "untraced" });

    res = await post("/api/text-edit", { src: h1, text: "Bills", expect: "Invoices", at: info.at });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, file: EN, files: [EN], message: 'Text: "Invoices" → "Bills"' });
    expect(read(EN)).toBe(en.replace('"Invoices"', '"Bills"'));
    const s = (await (await get("/api/session")).json()) as { session: { steps: Array<{ kind: string; files?: string[] }> } };
    expect(s.session.steps.at(-1)).toMatchObject({ kind: "text", files: [EN] });

    expect((await post("/api/undo")).status).toBe(200);
    expect(read(EN)).toBe(en);
    expect(git("status", "--porcelain")).toBe("");
    expect(agentRuns).toBe(0);
  });

  it("traces text from a prop, a label map and seed data to its literal (#337), each a `text` step", async () => {
    const PAGE = "src/billing/InvoicesPage.tsx";
    const PILL = "src/components/StatusPill.tsx";
    const DATA = "src/data/invoices.ts";
    const inspect = async (src: string, text: string) =>
      (await (await get(`/api/text?src=${encodeURIComponent(src)}&text=${encodeURIComponent(text)}`)).json()) as Record<string, unknown>;

    const title = loc(HEADER, "<h1");
    const t = await inspect(title, "Invoices");
    expect(t).toMatchObject({ editable: true, kind: "prop", file: PAGE, at: loc(PAGE, '"Invoices"'), via: "<PageHeader title>" });
    let res = await post("/api/text-edit", { src: title, text: "Billing", expect: "Invoices", at: t.at });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ files: [PAGE], message: 'Text: "Invoices" → "Billing"' });
    expect(read(PAGE)).toContain('title="Billing"');

    const pill = loc(PILL, "<span");
    const p = await inspect(pill, "Overdue");
    expect(p).toMatchObject({ editable: true, kind: "constant", file: PILL, via: "STATUS_LABEL", at: loc(PILL, '"Overdue"') });
    res = await post("/api/text-edit", { src: pill, text: "Late", expect: "Overdue", at: p.at });
    expect(res.status).toBe(200);
    expect(read(PILL)).toContain('Overdue: "Late"');
    expect(read(DATA)).toContain('status: "Overdue"'); // the data key is untouched

    const customer = loc(TABLE, '<div className="invoice-table__customer"');
    const c = await inspect(customer, "Globex Corporation");
    expect(c).toMatchObject({ editable: true, kind: "data", file: DATA, via: "customer" });
    res = await post("/api/text-edit", { src: customer, text: "Globex Inc", expect: "Globex Corporation", at: c.at });
    expect(res.status).toBe(200);
    expect(read(DATA)).toContain('customer: "Globex Inc"');

    // A computed string has no literal: the UI hands it to the agent.
    const subtitle = loc(HEADER, "<p");
    expect(await inspect(subtitle, "12 invoices · $1.00 outstanding")).toMatchObject({ editable: false, reason: "untraced", agent: true });

    const s = (await (await get("/api/session")).json()) as { session: { steps: Array<{ kind: string; files?: string[] }> } };
    expect(s.session.steps.slice(1).map((x) => [x.kind, x.files])).toEqual([
      ["text", [PAGE]],
      ["text", [PILL]],
      ["text", [DATA]],
    ]);
    expect((await post("/api/undo")).status).toBe(200);
    expect(read(DATA)).toContain('customer: "Globex Corporation"');
    expect(agentRuns).toBe(0);
  });
});
