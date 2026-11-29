/**
 * Blank-canvas drafts, part 3 (#227): `POST /api/drafts/blank` and `GET`/`PUT /api/drafts/<name>/arrangement`
 * on the real Inspa server with a design session, on a temp git copy of examples/ledgerly. A blank draft is made,
 * 6 library components are placed, the same arrangement comes back, `A.tsx` imports all 6, each write is one
 * session step (Undo takes the last one back), and every refusal is a plain sentence that never quotes the body.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent, type DraftPlacement } from "@inspa/core";
import { findCommand } from "@inspa/protocol";
import { createSessionState, startInspaServer, type InspaServer } from "./index.js";
import { blankDraftLibrary, isLibraryComponent, MAX_BLANK_PLACEMENTS, parseBlankPlacements } from "./prototypes.js";
import { useLedgerlyRepo } from "../test/fixtures/ledgerly-repo.js";
import { fakeSecret } from "../test-secrets.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));

let dir: string;
let server: InspaServer | undefined;

const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "pipe" }).toString();
const read = (f: string) => readFileSync(join(dir, f), "utf8");

const ledgerly = useLedgerlyRepo("inspa-drafts-blank-api-");

beforeEach(async () => {
  dir = ledgerly();
  execFileSync("sh", ["-c", "mkdir -p .inspa && printf '*\\n' > .inspa/.gitignore"], { cwd: dir });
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
const call = (method: string, path: string, body?: unknown) =>
  fetch(new URL(path, server!.url), {
    method,
    headers: headers(),
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
const json = async (r: Response) => (await r.json()) as Record<string, unknown>;

/** Six placements, one per library component, laid out as two rows of three. */
const SIX: DraftPlacement[] = [
  { id: "a", component: "Button", importPath: "src/components/Button.tsx", x: 0, y: 0, width: 120, height: 40, props: { children: "Save" } },
  { id: "b", component: "Card", importPath: "src/components/Card.tsx", x: 136, y: 0, width: 120, height: 40, props: { children: "Summary" } },
  { id: "c", component: "StatusPill", importPath: "src/components/StatusPill.tsx", x: 272, y: 0, width: 120, height: 40, props: { status: "Paid" } },
  {
    id: "d",
    component: "StateMessage",
    importPath: "src/components/StateMessage.tsx",
    x: 0,
    y: 56,
    width: 120,
    height: 40,
    props: { title: "No invoices yet" },
  },
  { id: "e", component: "InfoIcon", importPath: "src/components/icons/InfoIcon.tsx", x: 136, y: 56, width: 120, height: 40 },
  { id: "f", component: "DownloadIcon", importPath: "src/components/icons/DownloadIcon.tsx", x: 272, y: 56, width: 120, height: 40 },
];

describe("blank drafts API (#227)", () => {
  it("create → put 6 placements → get the same arrangement; A.tsx imports the 6; each write is a step; Undo takes the last back", async () => {
    const appBefore = git("status", "--porcelain", "--", "src");
    const created = await call("POST", "/api/drafts/blank", {});
    const c = await json(created);
    expect(created.status, JSON.stringify(c)).toBe(200);
    expect(c).toMatchObject({ ok: true, name: "blank", href: "/__inspa/proto/blank", file: "inspa/drafts/blank/A.tsx", step: 1 });
    expect(findCommand("POST", "/api/drafts/blank")!.response.safeParse(c).success).toBe(true);
    expect(existsSync(join(dir, "inspa/drafts/blank/A.tsx"))).toBe(true);
    // A second one without a name gets the next free name.
    expect(await json(await call("POST", "/api/drafts/blank"))).toMatchObject({ ok: true, name: "blank-2", href: "/__inspa/proto/blank-2", step: 2 });

    const put = await call("PUT", "/api/drafts/blank/arrangement", { placements: SIX });
    const p = await json(put);
    expect(put.status, JSON.stringify(p)).toBe(200);
    expect(p).toMatchObject({ ok: true, name: "blank", file: "inspa/drafts/blank/A.tsx", offToken: [], step: 3 });
    const arrange = findCommand("PUT", "/api/drafts/blank/arrangement")!;
    expect(arrange.request.safeParse({ placements: SIX }).success).toBe(true);
    expect(arrange.response.safeParse(p).error).toBeUndefined();
    expect((p.layout as { root: { kind: string } }).root.kind).toBeTruthy();
    expect(p.files).toEqual(expect.arrayContaining(["inspa/drafts/blank/A.tsx", "inspa/drafts/blank/arrangement.json"]));

    const got = await call("GET", "/api/drafts/blank/arrangement");
    expect(got.status).toBe(200);
    const stored = await got.json();
    expect(stored).toEqual({ name: "blank", placements: SIX });
    expect(findCommand("GET", "/api/drafts/blank/arrangement")!.response.safeParse(stored).success).toBe(true);

    const code = read("inspa/drafts/blank/A.tsx");
    for (const name of ["Button", "Card", "StatusPill", "StateMessage", "InfoIcon", "DownloadIcon"]) {
      expect(code).toMatch(new RegExp(`import \\{[^}]*\\b${name}\\b[^}]*\\} from "`));
      expect(code).toContain(`<${name}`);
    }
    expect(code).toContain('import { Button, Card, StateMessage, StatusPill } from "../../../src/components";');
    expect(code).not.toMatch(/style=|\d+px/);

    // The app's source never changed; the step is on the session.
    expect(git("status", "--porcelain", "--", "src")).toBe(appBefore);
    const s = (await (await call("GET", "/api/session")).json()) as { session: { cur: number; steps: Array<{ prompt?: string; files?: string[] }> } };
    expect(s.session.cur).toBe(3);
    expect(s.session.steps[3]).toMatchObject({ prompt: "Arranged 6 components in draft blank" });
    expect(s.session.steps[3]!.files).toEqual(expect.arrayContaining(["inspa/drafts/blank/A.tsx", "inspa/drafts/blank/arrangement.json"]));

    // It is a screen draft: listed with + New screen's drafts.
    const list = (await (await call("GET", "/api/prototypes")).json()) as { prototypes: Array<{ slug: string; route: string }> };
    expect(list.prototypes.map((x) => x.slug)).toEqual(expect.arrayContaining(["blank", "blank-2"]));
    expect(list.prototypes.find((x) => x.slug === "blank")).toMatchObject({ route: "/__inspa/proto/blank" });

    // Undo takes back the arrangement change: the empty draft again.
    const undo = await call("POST", "/api/undo");
    expect(undo.status).toBe(200);
    expect(await (await call("GET", "/api/drafts/blank/arrangement")).json()).toEqual({ name: "blank", placements: [] });
    expect(read("inspa/drafts/blank/A.tsx")).not.toContain("Button");
  });

  it("takes the editor's layout shape (`{ draft, items: [{ component, import, props, x, y, w, h }] }`)", async () => {
    await call("POST", "/api/drafts/blank", { name: "welcome" });
    const items = SIX.map(({ component, importPath, props, x, y, width, height }) => ({
      component,
      import: importPath,
      props: props ?? {},
      x,
      y,
      w: width,
      h: height,
    }));
    expect(findCommand("PUT", "/api/drafts/welcome/arrangement")!.request.safeParse({ draft: "welcome", items }).success).toBe(true);
    const r = await call("PUT", "/api/drafts/welcome/arrangement", { draft: "welcome", items });
    expect(r.status, JSON.stringify(await r.clone().json())).toBe(200);
    const got = (await (await call("GET", "/api/drafts/welcome/arrangement")).json()) as { placements: DraftPlacement[] };
    expect(got.placements.map((x) => x.id)).toEqual(["p1", "p2", "p3", "p4", "p5", "p6"]);
    expect(got.placements.map((x) => [x.component, x.width, x.height])).toEqual(SIX.map((x) => [x.component, x.width, x.height]));
    expect(read("inspa/drafts/welcome/A.tsx")).toContain("export default function WelcomeDraft()");
  });

  it("refuses bad input with 400, an unknown draft with 404, a taken name with 409, and never quotes the body", async () => {
    await call("POST", "/api/drafts/blank", { name: "welcome" });
    const secret = fakeSecret("stripe-live", "BLANKDRAFT_9f2");
    const cases: Array<[method: string, path: string, body: unknown, status: number, reason: string]> = [
      ["POST", "/api/drafts/blank", { name: "Not A Name" }, 400, "invalid-name"],
      ["POST", "/api/drafts/blank", { name: secret }, 400, "invalid-name"],
      ["POST", "/api/drafts/blank", { name: "welcome" }, 409, "exists"],
      ["POST", "/api/drafts/blank", `{"name":${secret}}`, 400, "invalid-request"],
      ["PUT", "/api/drafts/Bad_Name/arrangement", { placements: [] }, 400, "invalid-name"],
      ["GET", "/api/drafts/Bad_Name/arrangement", undefined, 400, "invalid-name"],
      ["GET", "/api/drafts/nope/arrangement", undefined, 404, "not-found"],
      ["PUT", "/api/drafts/nope/arrangement", { placements: [] }, 404, "not-found"],
      ["PUT", "/api/drafts/welcome/arrangement", `{"placements":[${secret}]}`, 400, "invalid-request"],
      ["PUT", "/api/drafts/welcome/arrangement", { placements: "x" }, 400, "invalid-request"],
      ["PUT", "/api/drafts/welcome/arrangement", { placements: [{ ...SIX[0], component: secret }] }, 400, "unknown-component"],
      ["PUT", "/api/drafts/welcome/arrangement", { placements: [{ ...SIX[0], importPath: "src/billing/InvoiceTable.tsx" }] }, 400, "unknown-component"],
      ["PUT", "/api/drafts/welcome/arrangement", { placements: [{ ...SIX[0], x: "1" }] }, 400, "invalid-placement"],
      ["PUT", "/api/drafts/welcome/arrangement", { placements: [{ ...SIX[0], width: -1 }] }, 400, "invalid-placement"],
      ["PUT", "/api/drafts/welcome/arrangement", { placements: [{ ...SIX[0], props: { [`${secret} x`]: 1 } }] }, 400, "invalid-placement"],
      ["PUT", "/api/drafts/welcome/arrangement", { placements: [{ ...SIX[0], props: { label: { secret } } }] }, 400, "invalid-placement"],
      ["PUT", "/api/drafts/welcome/arrangement", { placements: [SIX[0], SIX[0]] }, 400, "invalid-placement"],
      ["PUT", "/api/drafts/welcome/arrangement", { placements: Array.from({ length: MAX_BLANK_PLACEMENTS + 1 }, () => SIX[0]) }, 400, "too-many"],
    ];
    for (const [method, path, body, status, reason] of cases) {
      const r = await call(method, path, body);
      const text = await r.text();
      expect(r.status, `${method} ${path} ${text}`).toBe(status);
      expect(JSON.parse(text), `${method} ${path}`).toMatchObject({ ok: false, reason });
      expect((JSON.parse(text) as { error: string }).error).toMatch(/^[A-Z].+\.?$/);
      for (let i = 0; i + 6 <= secret.length; i++) expect(text, `${method} ${path} quotes the body`).not.toContain(secret.slice(i, i + 6));
    }
    // A screen draft made by + New screen (no arrangement.json) is not a blank draft: its code is never overwritten.
    execFileSync("sh", ["-c", "mkdir -p inspa/drafts/screen && printf 'export default function P() { return null; }\\n' > inspa/drafts/screen/A.tsx"], {
      cwd: dir,
    });
    expect((await call("PUT", "/api/drafts/screen/arrangement", { placements: [] })).status).toBe(404);
    // Nothing was written by the refusals.
    expect(await (await call("GET", "/api/drafts/welcome/arrangement")).json()).toEqual({ name: "welcome", placements: [] });
    expect((await call("DELETE", "/api/drafts/welcome/arrangement")).status).toBe(405);
  });

  it("answers malformed JSON with fixed words on the raw wire (#1572)", async () => {
    await call("POST", "/api/drafts/blank", { name: "welcome" });
    const marker = fakeSecret("stripe-live", "QAPASTED_227b");
    for (const [method, path] of [
      ["POST", "/api/drafts/blank"],
      ["PUT", "/api/drafts/welcome/arrangement"],
    ] as const) {
      const u = new URL(path, server!.url);
      const wire = await new Promise<string>((ok, fail) => {
        const req = request({ host: u.hostname, port: u.port, path: u.pathname, method, headers: headers() }, (res) => {
          const got: Buffer[] = [];
          res.on("data", (b: Buffer) => got.push(b));
          res.on("end", () => ok([`${res.statusCode}`, ...res.rawHeaders, Buffer.concat(got).toString("utf8")].join("\n")));
        });
        req.on("error", fail);
        req.end(`{"k":${marker}}`);
      });
      expect(wire.startsWith("400")).toBe(true);
      expect(wire).toContain("The request body is not valid JSON");
      for (let i = 0; i + 6 <= marker.length; i++) expect(wire).not.toContain(marker.slice(i, i + 6));
    }
  });
});

describe("parseBlankPlacements", () => {
  it("knows the library by name and file, with or without the extension", () => {
    const library = blankDraftLibrary(fileURLToPath(new URL("../../../examples/ledgerly/", import.meta.url)));
    expect(library.map((c) => c.name)).toEqual(expect.arrayContaining(["Button", "Card", "StatusPill", "StateMessage", "InfoIcon", "DownloadIcon"]));
    expect(isLibraryComponent(library, "Button", "src/components/Button.tsx")).toBe(true);
    expect(isLibraryComponent(library, "Button", "./src/components/Button")).toBe(true);
    expect(isLibraryComponent(library, "Button", "src/components/Card.tsx")).toBe(false);
    expect(parseBlankPlacements({ placements: SIX }, library)).toEqual(SIX);
    expect(() => parseBlankPlacements({ placements: [{ ...SIX[0], y: Number.NaN }] }, library)).toThrow(/Placement 1 needs a finite/);
  });
});
