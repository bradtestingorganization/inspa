/**
 * The wireframe kit in a blank draft with no repo (#639, master doc › Decisions › Wireframe kit; PANEL-Actions P0-7):
 * on the real Inspa server, in an empty folder that is not a git repository and has no components of its own, a blank
 * draft is made, 3 WF-* components go in through `PUT /api/drafts/<name>/arrangement`, and `A.tsx` imports them from
 * `@inspa/kit/wireframe` and its stylesheet once, with no import warning and 0 off-token values: the layout snaps to the
 * kit's spacing scale (#649). In a project with its own library they are refused.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { FakeAgent } from "@inspa/core";
import { startInspaServer, type InspaServer } from "./index.js";
import { useLedgerlyRepo } from "../test/fixtures/ledgerly-repo.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));

const ledgerly = useLedgerlyRepo("inspa-wf-ledgerly-");
let dir: string | undefined;
let server: InspaServer | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

async function start(root: string): Promise<void> {
  dir = root;
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://localhost:5999/", port: 0, edit: { root, agent: new FakeAgent() } });
}

const call = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(new URL(path, server!.url), {
    method,
    headers: { "content-type": "application/json", origin: new URL(server!.url).origin },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
};

const KIT = "@inspa/kit/wireframe";
const THREE = [
  { id: "nav", component: "WFNav", importPath: KIT, x: 0, y: 0, width: 640, height: 48 },
  { id: "email", component: "WFInput", importPath: KIT, x: 0, y: 64, width: 280, height: 56, props: { label: "Email" } },
  { id: "save", component: "WFButton", importPath: KIT, x: 0, y: 136, width: 96, height: 32, props: { label: "Save" } },
];

describe("blank drafts with no repo take the wireframe kit (#639)", () => {
  it("3 WF-* components through PUT .../arrangement: A.tsx imports them from the kit, 0 off-token values", async () => {
    const root = mkdtempSync(join(tmpdir(), "inspa-wf-draft-"));
    await start(root);
    expect(existsSync(join(root, ".git"))).toBe(false);

    const created = await call("POST", "/api/drafts/blank", { name: "signup" });
    expect(created.status).toBe(200);

    const put = await call("PUT", "/api/drafts/signup/arrangement", { placements: THREE });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    // 0 off-token (#649): an empty folder has no spacing tokens, so the layout's gaps snap to the kit's scale.
    expect(put.body.offToken).toEqual([]);
    expect(put.body.draftImports).toBeUndefined();

    const code = readFileSync(join(root, "inspa/drafts/signup/A.tsx"), "utf8");
    expect(code).toMatch(/import \{ WFButton, WFInput, WFNav \} from "@inspa\/kit\/wireframe";/);
    for (const c of ["<WFNav", '<WFInput label="Email"', '<WFButton label="Save"']) expect(code).toContain(c);
    expect(code).not.toMatch(/style=\{|\d+px|#[0-9a-f]{3,6}\b/i);
    // The kit's look, imported once (#649), before the draft's own stylesheet.
    expect(code.match(/import "@inspa\/kit\/wireframe\.css";/g)).toHaveLength(1);
    expect(code.indexOf('import "@inspa/kit/wireframe.css";')).toBeLessThan(code.indexOf('import "./A.css";'));
    const css = readFileSync(join(root, "inspa/drafts/signup/A.css"), "utf8");
    expect(css).toContain("gap: var(--wf-space-");
    expect(css).not.toMatch(/\d+px/);

    const got = await call("GET", "/api/drafts/signup/arrangement");
    expect(got.body.placements).toEqual(THREE);
  });

  it("a project with its own library refuses a WF-* placement with a plain sentence", async () => {
    await start(ledgerly());
    expect((await call("POST", "/api/drafts/blank", { name: "kit" })).status).toBe(200);
    const put = await call("PUT", "/api/drafts/kit/arrangement", { placements: [THREE[2]] });
    expect(put.status).toBe(400);
    expect(put.body).toMatchObject({ ok: false, reason: "unknown-component", error: "Placement 1 is not a component in this project's library." });
  });
});
