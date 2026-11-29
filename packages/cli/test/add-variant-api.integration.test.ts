/**
 * Integration test for Add variant (#455): `GET /api/add-variant` writes the structured prompt,
 * `POST /api/edit` runs it with the FakeAgent on a temp git copy of examples/ledgerly, and the
 * result is one session step that a single undo takes back.
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { componentDetail, FakeAgent } from "@inspa/core";
import { createSessionState, startInspaServer, type InspaServer } from "../src/index.js";

const fakeUi = fileURLToPath(new URL("./fixtures/fake-ui/", import.meta.url));
const invoices = fileURLToPath(new URL("../../../examples/ledgerly/", import.meta.url));

let dir: string;
let server: InspaServer | undefined;
const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "pipe" }).toString();

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "inspa-add-variant-"));
  cpSync(invoices, dir, { recursive: true, filter: (src) => !/[\\/](node_modules|dist)([\\/]|$)/.test(src.slice(invoices.length - 1)) });
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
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
  rmSync(dir, { recursive: true, force: true });
});

const origin = () => new URL(server!.url).origin;
const get = (q: Record<string, string>) => fetch(new URL(`/api/add-variant?${new URLSearchParams(q).toString()}`, server!.url), { headers: { origin: origin() } });
const post = (path: string, body: unknown = {}) =>
  fetch(new URL(path, server!.url), { method: "POST", headers: { "content-type": "application/json", origin: origin() }, body: JSON.stringify(body) });

const GHOST = { component: "Button", prop: "variant", value: "ghost", base: "secondary", description: "Transparent, accent text" };

describe("GET /api/add-variant + POST /api/edit (#455)", () => {
  it("adds ghost to <Button> as one undoable session step", async () => {
    const res = await get(GHOST);
    expect(res.status).toBe(200);
    const plan = (await res.json()) as { prompt: string; src: string; component: string; file: string; stylesheets: string[] };
    expect(plan).toMatchObject({ component: "Button", file: "src/components/Button.tsx", stylesheets: ["src/components/Button.css"] });
    expect(plan.src).toMatch(/^src\/components\/Button\.tsx:\d+:1$/);
    expect(plan.prompt).toContain("- add-variant value: ghost");
    expect(plan.prompt).toContain("--color-accent");

    const tsxBefore = readFileSync(join(dir, plan.file), "utf8");
    const done = await post("/api/edit", { selection: { src: plan.src, component: "Button", scope: "component" }, prompt: plan.prompt });
    expect(done.status).toBe(200);
    const body = (await done.json()) as { ok: boolean; files: string[]; message: string };
    expect(body.ok).toBe(true);
    expect(body.files.sort()).toEqual(["src/components/Button.css", "src/components/Button.tsx"]);
    expect(body.message).toContain('added variant="ghost" to <Button>');
    expect(componentDetail(dir, "Button")!.props.find((p) => p.name === "variant")!.values).toEqual(["primary", "secondary", "ghost"]);
    expect(readFileSync(join(dir, "src/components/Button.css"), "utf8")).toContain(".btn--ghost {");

    const session = (await (await fetch(new URL("/api/session", server!.url), { headers: { origin: origin() } })).json()) as {
      session: { cur: number; steps: Array<{ files: string[] }> };
    };
    expect(session.session.cur).toBe(1);
    expect(session.session.steps.at(-1)!.files.sort()).toEqual(["src/components/Button.css", "src/components/Button.tsx"]);

    expect((await post("/api/undo")).status).toBe(200);
    expect(readFileSync(join(dir, plan.file), "utf8")).toBe(tsxBefore);
    expect(readFileSync(join(dir, "src/components/Button.css"), "utf8")).not.toContain("ghost");
  });

  it("refuses an existing value, a bad name and a prop without a union (422), and missing params (400)", async () => {
    const reason = async (q: Record<string, string>) => {
      const r = await get(q);
      return [r.status, ((await r.json()) as { reason: string }).reason];
    };
    expect(await reason({ ...GHOST, value: "secondary" })).toEqual([422, "exists"]);
    expect(await reason({ ...GHOST, value: "two words" })).toEqual([422, "invalid"]);
    expect(await reason({ ...GHOST, description: "  " })).toEqual([422, "invalid"]);
    expect(await reason({ ...GHOST, prop: "className" })).toEqual([422, "no-prop"]);
    expect(await reason({ ...GHOST, base: "tertiary" })).toEqual([422, "no-base"]);
    expect(await reason({ ...GHOST, component: "Nope" })).toEqual([422, "not-found"]);
    expect(await reason({ component: "Button" } as Record<string, string>)).toEqual([400, "invalid-request"]);
  });
});
