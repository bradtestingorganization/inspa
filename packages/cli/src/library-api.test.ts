import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLibraryApi } from "./library-api.js";
import { createLibraryPreview, dependencyUrl } from "./library-preview.js";
import { createSessionState, type SessionState } from "./session-state.js";

const PAGE = `import { Card } from "./components/Card";

export function Page() {
  return (
    <main>
      <Card>One</Card>
      <p className="note"><b>First</b> thing to do</p>
      <p className="note"><b>Second</b> thing to do</p>
      <p className="note"><b>Third</b> thing to do</p>
    </main>
  );
}
`;
let dir: string;
let server: Server;
let base: string;
let session: SessionState;

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "inspa-library-api-"));
  mkdirSync(path.join(dir, "src/components"), { recursive: true });
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "app", dependencies: { react: "^19.0.0", antd: "^6.0.0" } }));
  writeFileSync(
    path.join(dir, "src/components/Card.tsx"),
    `export function Card({ children }: { children: React.ReactNode }) {\n  return <section>{children}</section>;\n}\n`,
  );
  writeFileSync(path.join(dir, "src/Page.tsx"), PAGE);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "T");
  git("config", "core.autocrlf", "false");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  session = createSessionState(dir);
  const api = createLibraryApi({ root: dir, session } as Parameters<typeof createLibraryApi>[0]);
  server = createServer((req, res) => {
    if (!api(req, res, new URL(req.url ?? "/", "http://x").pathname)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/library`;
});
afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const get = async (p = "") => (await fetch(base + p)).json();
const post = async (p: string, body: unknown) => {
  const res = await fetch(`${base}/${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};

describe("/api/library", () => {
  it("lists the project's parts, and the libraries it uses", async () => {
    expect((await get()).parts.map((p: { name: string; uses: number }) => [p.name, p.uses])).toContainEqual(["Card", 1]);
    const libs = (await get("/libraries")).libraries as Array<{ id: string; installed?: boolean }>;
    expect(libs).toHaveLength(8);
    expect(JSON.stringify(libs.find((l) => l.id === "antd"))).toContain("true");
  });

  it("turns what is repeated into one component as one step, and undo puts the page back", async () => {
    const [r] = (await get("/repeats")).repeats as Array<{ id: string; sites: Array<{ src: string }>; fields: Array<{ at: string }> }>;
    expect(r!.sites).toHaveLength(3);
    const made = await post("component", { sites: r!.sites.map((s) => s.src), name: "Note", fields: r!.fields.map((f) => f.at) });
    expect(made).toMatchObject({ status: 200, body: { message: "Made Note and used it in 3 places" } });
    expect(readFileSync(path.join(dir, "src/Page.tsx"), "utf8").match(/<Note /g)).toHaveLength(3);
    await session.act("undo");
    expect(readFileSync(path.join(dir, "src/Page.tsx"), "utf8")).toBe(PAGE);
  });

  it("forgets one that isn't a component, and keeps when to use a part", async () => {
    const [r] = (await get("/repeats")).repeats;
    await post("not-component", { id: r.id });
    expect((await get("/repeats")).repeats).toEqual([]);
    await post("note", { id: "src/components/Card.tsx#Card", text: "One idea each." });
    expect((await get()).parts.find((p: { name: string }) => p.name === "Card").note).toBe("One idea each.");
  });

  it("refuses a library it doesn't know", async () => {
    expect((await post("new-screens", { id: "nope" })).status).toBeGreaterThanOrEqual(400);
  });
});

describe("dependencyUrl", () => {
  it("is where the served file loads the package from", () => {
    const served = `import __vite__cjsImport0 from "/node_modules/.vite/deps/react.js?v=1a2b";\nimport { X } from "/node_modules/.vite/deps/@radix-ui_react-slot.js?v=3c";`;
    expect(dependencyUrl(served, "@radix-ui/react-slot")).toBe("/node_modules/.vite/deps/@radix-ui_react-slot.js?v=3c");
  });
});

describe("createLibraryPreview", () => {
  it("draws a component written just after the parts were last read", async () => {
    writeFileSync(path.join(dir, "vite.config.ts"), "export default {};\n");
    const preview = createLibraryPreview({ root: dir, devUrl: base });
    try {
      const part = async (id: string) => (await fetch(`${await preview.url()}part?id=${encodeURIComponent(id)}`)).json();
      expect(await part("src/components/Trend.tsx#Trend")).toBeNull();
      writeFileSync(path.join(dir, "src/components/Trend.tsx"), "export function Trend() {\n  return <strong>Up</strong>;\n}\n");
      expect(await part("src/components/Trend.tsx#Trend")).toMatchObject({ self: { local: "Trend" } });
    } finally {
      preview.close();
    }
  });

  it("draws a part imported by a package.json `#` name from its file, and never asks the dev server for a `#` address", async () => {
    writeFileSync(path.join(dir, "vite.config.ts"), "export default {};\n");
    writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "app", imports: { "#components/*": "./src/components/*.tsx", "#icon": "some-icons" } }),
    );
    writeFileSync(
      path.join(dir, "src/Page.tsx"),
      'import { Card } from "#components/Card";\nimport { Icon } from "#icon";\n\nexport const Page = () => (\n  <main>\n    <Card>One</Card>\n    <Icon />\n  </main>\n);\n',
    );
    const preview = createLibraryPreview({ root: dir, devUrl: base });
    try {
      const part = async (id: string) => (await fetch(`${await preview.url()}part?id=${encodeURIComponent(id)}`)).json();
      const card = await part("src/components/Card.tsx#Card");
      expect(card.imports.map((i: { url: string }) => new URL(i.url).pathname.endsWith("/src/components/Card.tsx"))).toEqual([true]);
      expect(await part("src/Page.tsx:7:5")).toBeNull();
    } finally {
      preview.close();
    }
  });
});
