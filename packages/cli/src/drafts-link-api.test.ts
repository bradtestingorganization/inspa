/**
 * `POST /api/drafts/<name>/link { to? }`: Make it real for a blank draft (#722, FR-19; master doc › Decisions › Words,
 * Context, Wireframe kit). The person picks the repo (Terms › Make it real: "link it to a repo and choose where it
 * lands"); the route writes only to this project or one this computer has opened (the launcher's recents).
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeAgent, readBlankArrangement, writeBlankDraft, type DraftPlacement } from "@inspa/core";
import { addDraftContext, listContext, listDraftContext } from "./context-store.js";
import { createSessionState, startInspaServer, type InspaServer } from "./index.js";
import { WIREFRAME_IMPORT } from "./prototypes.js";
import { useLedgerlyRepo } from "../test/fixtures/ledgerly-repo.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));
const ledgerly = useLedgerlyRepo("inspa-drafts-link-api-");

let dir: string;
let other: string;
let config: string;
let server: InspaServer | undefined;

const KIT: DraftPlacement[] = [
  { id: "nav", component: "WFNav", importPath: WIREFRAME_IMPORT, x: 0, y: 0, width: 640, height: 48 },
  { id: "save", component: "WFButton", importPath: WIREFRAME_IMPORT, x: 0, y: 136, width: 96, height: 32, props: { label: "Save" } },
];

beforeEach(async () => {
  dir = ledgerly();
  other = ledgerly();
  config = mkdtempSync(join(tmpdir(), "inspa-drafts-link-config-"));
  vi.stubEnv("INSPA_CONFIG_DIR", config);
  writeFileSync(
    join(config, "recents.json"),
    JSON.stringify({ version: 1, projects: [{ path: other, name: "ledgerly", lastOpened: new Date().toISOString(), framework: "vite" }] }),
  );
  execFileSync("sh", ["-c", "mkdir -p .inspa && printf '*\\n' > .inspa/.gitignore"], { cwd: dir });
  // A kit draft held here (a draft made before this computer linked it anywhere), with context of its own.
  await writeBlankDraft(dir, "welcome", KIT);
  addDraftContext(dir, "welcome", { kind: "doc", name: "brief", content: "draft brief" });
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
  vi.unstubAllEnvs();
  for (const d of [dir, other, config]) if (d) rmSync(d, { recursive: true, force: true });
});

const call = (method: string, path: string, body?: unknown) =>
  fetch(new URL(path, server!.url), {
    method,
    headers: { "content-type": "application/json", origin: new URL(server!.url).origin },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const json = async (r: Response) => (await r.json()) as Record<string, unknown>;

describe("POST /api/drafts/<name>/link (Make it real)", () => {
  it("links the draft to a project this computer opened: the repo's components, the context moved, a step", async () => {
    const r = await call("POST", "/api/drafts/welcome/link", { to: other });
    const b = await json(r);
    expect(r.status, JSON.stringify(b)).toBe(200);
    expect(b).toMatchObject({ ok: true, name: "welcome", file: "inspa/drafts/welcome/A.tsx", kept: ["nav"] });
    expect(typeof b.step).toBe("number");
    expect((b.swapped as Array<{ to: { name: string } }>).map((s) => s.to.name)).toEqual(["Button"]);
    expect(readBlankArrangement(other, "welcome")!.map((p) => p.component)).toEqual(["WFNav", "Button"]);
    expect(readFileSync(join(other, "inspa/drafts/welcome/A.tsx"), "utf8")).toContain("<Button");
    expect(listContext(other).map((e) => e.name)).toEqual(["brief.md"]);
    expect(listDraftContext(dir, "welcome")).toEqual([]);
  });

  it("with no `to`, links the draft to the project that holds it", async () => {
    const r = await call("POST", "/api/drafts/welcome/link", {});
    expect(r.status).toBe(200);
    expect(readBlankArrangement(dir, "welcome")!.map((p) => p.component)).toEqual(["WFNav", "Button"]);
    expect(listContext(dir).map((e) => e.name)).toEqual(["brief.md"]);
  });

  it("never writes to a folder inspa hasn't opened, and refuses bad input without quoting it", async () => {
    const stranger = mkdtempSync(join(tmpdir(), "inspa-drafts-link-stranger-"));
    const r = await call("POST", "/api/drafts/welcome/link", { to: stranger });
    expect(r.status).toBe(403);
    expect(await json(r)).toMatchObject({ ok: false, reason: "unknown-project" });
    expect(existsSync(join(stranger, "inspa"))).toBe(false);
    expect(listDraftContext(dir, "welcome").map((e) => e.name)).toEqual(["brief.md"]);
    rmSync(stranger, { recursive: true, force: true });

    const rel = await call("POST", "/api/drafts/welcome/link", { to: "relative/path" });
    expect(rel.status).toBe(400);
    const relBody = JSON.stringify(await rel.json());
    expect(relBody).not.toContain("relative/path");

    expect((await call("POST", "/api/drafts/nope/link", { to: other })).status).toBe(404);
    expect((await call("POST", "/api/drafts/Bad_Name/link", {})).status).toBe(400);
    expect((await call("PUT", "/api/drafts/welcome/link", {})).status).toBe(405);
  });

  it("GET lists the projects the person can pick: this one first, then the ones this computer opened", async () => {
    const r = await call("GET", "/api/drafts/welcome/link");
    expect(r.status).toBe(200);
    const b = (await r.json()) as { name: string; targets: Array<{ path: string; name: string; here: boolean }> };
    expect(b.name).toBe("welcome");
    expect(b.targets.map((t) => t.here)).toEqual([true, false]);
    expect(b.targets[1]!.path).toBe(realpathSync(other));
    expect((await call("GET", "/api/drafts/nope/link")).status).toBe(404);
  });

  it("refuses a project that already has a draft by that name (409), and nothing moves", async () => {
    await writeBlankDraft(other, "welcome", []);
    const r = await call("POST", "/api/drafts/welcome/link", { to: other });
    expect(r.status).toBe(409);
    expect(await json(r)).toMatchObject({ ok: false, reason: "exists" });
    expect(listDraftContext(dir, "welcome").map((e) => e.name)).toEqual(["brief.md"]);
  });
});
