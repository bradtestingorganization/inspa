import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { clearComponentCache } from "@inspa/core";
import { LibraryComponentSchema, listComponentsCommand } from "@inspa/protocol";
import { afterEach, describe, expect, it } from "vitest";
import type { CanvasShotRequest } from "./canvas-shot-api.js";
import { startInspaServer, type InspaServer } from "./server.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));
const LEDGERLY = fileURLToPath(new URL("../../../examples/ledgerly/", import.meta.url));

let server: InspaServer | undefined;
const dirs: string[] = [];
afterEach(async () => {
  await server?.close();
  server = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A copy of Ledgerly's source (no node_modules), so the shot cache under .inspa/ stays in a temp folder. */
function ledgerly(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "inspa-stills-"));
  dirs.push(dir);
  cpSync(LEDGERLY, dir, { recursive: true, filter: (src) => !/node_modules|[\\/]\.inspa|[\\/]dist/.test(src) });
  clearComponentCache(dir);
  return dir;
}

async function start(root: string) {
  const calls: CanvasShotRequest[] = [];
  const shoot = async (r: CanvasShotRequest) => {
    calls.push(r);
    return Buffer.from([0x89, 0x50, 0x4e, 0x47, calls.length]);
  };
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://127.0.0.1:5173/", port: 0, projectRoot: root, canvasShooter: shoot, fileWatch: false });
  return { s: server, calls };
}

const harnessProps = (r: CanvasShotRequest) => {
  const u = new URL(r.url);
  return { path: u.pathname, name: u.searchParams.get("name"), single: u.searchParams.get("single"), props: JSON.parse(u.searchParams.get("props") ?? "null") };
};

describe("GET /api/components: the catalogue (#1607)", () => {
  it("lists every Ledgerly component with props (required), variants, Used on and a still URL", async () => {
    const { s } = await start(ledgerly());
    const res = await fetch(`${s.url}api/components`);
    expect(res.status).toBe(200);
    const body = listComponentsCommand.response.parse(await res.json());
    const shared = body.components.filter((c) => c.file.startsWith("src/components/"));
    expect(shared.length).toBeGreaterThanOrEqual(4);
    for (const c of shared) {
      LibraryComponentSchema.parse(c);
      expect(c.exportName, c.name).toBe(c.name);
      expect(c.variants?.length, c.name).toBeGreaterThan(0);
      expect(c.stillUrl, c.name).toMatch(/^\/api\/components\/[^/]+\/still\?variant=/);
      for (const p of c.props) expect(typeof p.required, `${c.name}.${p.name}`).toBe("boolean");
    }
    const button = body.components.find((c) => c.name === "Button")!;
    expect(button.variants?.map((v) => v.label)).toEqual(["primary", "secondary"]);
    expect(button.usedOn).toEqual([{ route: "/invoices", count: 4 }]);
  });
});

describe("GET /api/components/:id/still (#1607)", () => {
  it("shoots each Button variant alone in the harness, once per file hash", async () => {
    const root = ledgerly();
    const { s, calls } = await start(root);
    const primary = await fetch(`${s.url}api/components/Button/still?variant=primary`);
    expect(primary.status).toBe(200);
    expect(primary.headers.get("content-type")).toBe("image/png");
    const secondary = await fetch(`${s.url}api/components/Button/still?variant=secondary`);
    expect(secondary.status).toBe(200);
    expect(calls.map(harnessProps)).toEqual([
      { path: "/__inspa/component", name: "Button", single: "1", props: { children: "Button", variant: "primary" } },
      { path: "/__inspa/component", name: "Button", single: "1", props: { children: "Button", variant: "secondary" } },
    ]);
    // Cached: the same variant of an untouched file is not shot again.
    expect((await fetch(`${s.url}api/components/Button/still?variant=primary`)).status).toBe(200);
    expect(calls).toHaveLength(2);
    // The file changes: a new hash, a new shot.
    writeFileSync(
      path.join(root, "src/components/Button.tsx"),
      `${"// touched\n"}${await (await import("node:fs/promises")).readFile(path.join(root, "src/components/Button.tsx"), "utf8")}`,
    );
    clearComponentCache(root);
    expect((await fetch(`${s.url}api/components/Button/still?variant=primary`)).status).toBe(200);
    expect(calls).toHaveLength(3);
  });

  it("gives every component at least one still, from fixture props only (no real data)", async () => {
    const { s, calls } = await start(ledgerly());
    const list = listComponentsCommand.response.parse(await (await fetch(`${s.url}api/components`)).json());
    // Strings the app really renders from its data (src/data/invoices.ts): none may reach a still.
    const { readFileSync } = await import("node:fs");
    const data = readFileSync(path.join(LEDGERLY, "src/data/invoices.ts"), "utf8");
    const realStrings = [...data.matchAll(/"([^"]{4,})"/g)].map((m) => m[1]!).filter((v) => !/^(Paid|Pending|Overdue)$/.test(v));
    expect(realStrings.length).toBeGreaterThan(0);
    for (const c of list.components.filter((x) => x.file.startsWith("src/components/"))) {
      const res = await fetch(`${s.url}${c.stillUrl!.slice(1)}`);
      expect(res.status, c.name).toBe(200);
    }
    for (const call of calls) {
      const u = new URL(call.url);
      expect(u.pathname).toBe("/__inspa/component");
      for (const real of realStrings) expect(u.searchParams.get("props"), real).not.toContain(real);
    }
  });

  it("is 404 for an unknown component or variant", async () => {
    const { s } = await start(ledgerly());
    expect((await fetch(`${s.url}api/components/Nope/still`)).status).toBe(404);
    const v = await fetch(`${s.url}api/components/Button/still?variant=huge`);
    expect(v.status).toBe(404);
    expect(await v.json()).toMatchObject({ reason: "no-variant" });
  });
});
