/** Make component as a proposal (proposals-api.ts): the draft import check after create and rename (#392). */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EditHistory, parseIntent } from "@inspa/core";
import { createProposalsApi, recordProposalAsk } from "./proposals-api.js";
import { DRAFT_IMPORT_SENTENCE } from "./prototypes.js";
import { createSessionState, type SessionState } from "./session-state.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let server: Server;
let base: string;
let session: SessionState;

const APP = `import { Badge } from "./components/Badge";

export function App() {
  return (
    <main>
      <section className="card">
        <Badge />
      </section>
    </main>
  );
}
`;
/** The `<section>`: what Make component proposes. */
const SECTION = "src/App.tsx:6:7";

async function write(rel: string, text: string): Promise<void> {
  await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
  await writeFile(path.join(dir, rel), text);
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-proposals-api-"));
  await write("package.json", JSON.stringify({ name: "app", dependencies: { react: "^19.0.0" } }));
  await write("src/components/Badge.tsx", "export function Badge() { return <b>New</b>; }\n");
  await write("src/App.tsx", APP);
  await write("inspa/README.md", "Design workspace.\n");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "T");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  session = createSessionState(dir);
  const api = createProposalsApi({ root: dir, session, history: new EditHistory() });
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

const send = async (p: string, body: unknown) => {
  const res = await fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};
const lastSummary = async () => {
  const got = (await (await fetch(base + "/api/session")).json()) as { session: { steps: Array<Record<string, unknown>> } };
  return got.session.steps.at(-1)?.summary;
};

describe("POST /api/proposals: the draft import check (#392)", () => {
  it("a clean proposal answers no draftImports and its step summary is unchanged", async () => {
    const r = await send("/api/proposals", { src: SECTION, name: "InfoCard" });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(r.body).not.toHaveProperty("draftImports");
    expect(await lastSummary()).toBe("Proposal InfoCard in inspa/drafts; the app's source is unchanged");
  });

  it("an app file importing the proposal's draft folder gives a warning: Pro lines, Simple's sentence on the step", async () => {
    // An app file that already reaches into the draft folder the proposal will be written to.
    await write("src/Uses.tsx", 'import Card from "../inspa/drafts/info-card/InfoCard";\nexport default Card;\n');
    const r = await send("/api/proposals", { src: SECTION, name: "InfoCard" });
    expect(r.status).toBe(200);
    const w = r.body.draftImports as { findings: unknown[]; lines: string[]; sentence: string };
    expect(w.findings).toEqual([{ file: "src/Uses.tsx", line: 1, specifier: "../inspa/drafts/info-card/InfoCard", rule: "app-imports-draft" }]);
    expect(w.lines).toEqual(["src/Uses.tsx:1 ../inspa/drafts/info-card/InfoCard (app-imports-draft: the app never imports a draft)"]);
    expect(w.sentence).toBe(DRAFT_IMPORT_SENTENCE.appImports);
    expect(w.sentence).not.toMatch(/\/|\.tsx|Uses/);
    expect(await lastSummary()).toBe(`Proposal InfoCard in inspa/drafts; the app's source is unchanged. ${DRAFT_IMPORT_SENTENCE.appImports}`);
  });

  it("an app import of another draft is not this proposal's warning", async () => {
    await write("src/Uses.tsx", 'import W from "../inspa/drafts/welcome/A";\nexport default W;\n');
    await write("inspa/drafts/welcome/A.tsx", "export default function A() { return null; }\n");
    const r = await send("/api/proposals", { src: SECTION, name: "InfoCard" });
    expect(r.status).toBe(200);
    expect(r.body).not.toHaveProperty("draftImports");
  });

  it("rename checks the renamed draft", async () => {
    expect((await send("/api/proposals", { src: SECTION, name: "InfoCard" })).body).not.toHaveProperty("draftImports");
    await write("src/Uses.tsx", 'import Card from "../inspa/drafts/promo-card/PromoCard";\nexport default Card;\n');
    const r = await send("/api/proposals/rename", { name: "InfoCard", to: "PromoCard" });
    expect(r.status).toBe(200);
    expect((r.body.draftImports as { findings: { file: string }[] }).findings.map((f) => f.file)).toEqual(["src/Uses.tsx"]);
    expect(await lastSummary()).toBe(`Drafts only. ${DRAFT_IMPORT_SENTENCE.appImports}`);
  });
});

describe("GET /api/proposals: draftImports on the list (#392)", () => {
  const list = async () => ((await (await fetch(base + "/api/proposals")).json()) as { proposals: Array<Record<string, unknown>> }).proposals;

  it("a clean proposal is listed without draftImports", async () => {
    await send("/api/proposals", { src: SECTION, name: "InfoCard" });
    const got = await list();
    expect(got.map((p) => p.name)).toEqual(["InfoCard"]);
    expect(got[0]).not.toHaveProperty("draftImports");
  });

  it("a proposal whose draft imports an undeclared package carries the warning; a clean one beside it does not", async () => {
    expect((await send("/api/proposals", { src: SECTION, name: "InfoCard" })).status).toBe(200);
    expect((await send("/api/proposals", { src: "src/App.tsx:5:5", name: "PageShell" })).status).toBe(200);
    // The proposal's draft now imports a package the app doesn't declare.
    await write("inspa/drafts/info-card/Extra.tsx", 'import pad from "left-pad";\nexport const x = pad;\n');
    const got = await list();
    const w = got.find((p) => p.name === "InfoCard")?.draftImports as { lines: string[]; sentence: string };
    expect(w.sentence).toBe(DRAFT_IMPORT_SENTENCE.outside);
    expect(w.lines).toEqual([expect.stringMatching(/^inspa\/drafts\/info-card\/Extra\.tsx:1 left-pad \(draft-imports-outside/)]);
    expect(got.find((p) => p.name === "PageShell")).not.toHaveProperty("draftImports");
  });

  it("an app file importing the proposal's draft shows on the list too", async () => {
    await send("/api/proposals", { src: SECTION, name: "InfoCard" });
    await write("src/Uses.tsx", 'import Card from "../inspa/drafts/info-card/InfoCard";\nexport default Card;\n');
    const [info] = await list();
    expect((info?.draftImports as { sentence: string }).sentence).toBe(DRAFT_IMPORT_SENTENCE.appImports);
  });
});

describe("Make component and Promote write the draft's intent.md (#564)", () => {
  const intent = () => readFileSync(path.join(dir, "inspa/drafts/info-card/intent.md"), "utf8");

  it("Make component writes status draft, ## Asked and by; Promote moves it to proposal and keeps the record", async () => {
    const r = await send("/api/proposals", { src: SECTION, name: "InfoCard" });
    expect(r.status).toBe(200);
    expect(intent()).toMatch(/^status: draft$/m);
    expect(intent()).toMatch(/^by: T$/m);
    expect(parseIntent(intent()).asked).toBe(`Make component InfoCard from ${SECTION}`);

    const p = await send("/api/proposals/promote", { name: "InfoCard" });
    expect(p.status).toBe(200);
    expect(p.body.ok).toBe(true);
    expect(intent()).toMatch(/^status: proposal$/m);
    // The proposal's files are gone; the folder is kept, marked, with only its record.
    expect(readdirSync(path.join(dir, "inspa/drafts/info-card"))).toEqual(["intent.md"]);
  });

  it("Rename takes the record to the new folder; Discard removes it, so the name is free again", async () => {
    await send("/api/proposals", { src: SECTION, name: "InfoCard" });
    expect((await send("/api/proposals/rename", { name: "InfoCard", to: "InfoPanel" })).status).toBe(200);
    expect(existsSync(path.join(dir, "inspa/drafts/info-card"))).toBe(false);
    const moved = parseIntent(readFileSync(path.join(dir, "inspa/drafts/info-panel/intent.md"), "utf8"));
    expect(moved).toMatchObject({ draft: "info-panel", status: "draft", asked: `Make component InfoCard from ${SECTION}` });
    expect((await send("/api/proposals/discard", { name: "InfoPanel" })).status).toBe(200);
    expect(existsSync(path.join(dir, "inspa/drafts/info-panel"))).toBe(false);
    expect((await send("/api/proposals", { src: SECTION, name: "InfoPanel" })).status).toBe(200);
  });

  it("an intent.md that can't be written is logged and never throws (the create's answer is the clean one above)", async () => {
    await mkdir(path.join(dir, "inspa/drafts/info-card/intent.md"), { recursive: true });
    expect(() => recordProposalAsk(dir, "InfoCard", SECTION)).not.toThrow();
    expect(() => recordProposalAsk(dir, "lowercase", SECTION)).not.toThrow();
  });
});
