/**
 * The Figma on-ramp over the local API (#557, FR-20, P1-1): styles come in as token proposals when the plan has no
 * variables endpoint, accepting one writes only it, and a pasted frame maps through the repo's Code Connect files.
 * Figma is a fake; every request it sees is a GET.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSession, type Session } from "@inspa/core";
import { createFigmaApi } from "./figma-api.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const TOKEN = ["test", "figma", "token"].join("-");
const FILE_LINK = "https://www.figma.com/design/AbC123xyz/Invoices";
const FRAME_LINK = `${FILE_LINK}?node-id=1-2`;
const rgb = (hex: string) => ({ r: parseInt(hex.slice(1, 3), 16) / 255, g: parseInt(hex.slice(3, 5), 16) / 255, b: parseInt(hex.slice(5, 7), 16) / 255, a: 1 });

const FIGMA: Record<string, unknown> = {
  "/v1/files/AbC123xyz/styles": {
    meta: {
      styles: [
        { node_id: "3:1", name: "color/ink", style_type: "FILL" },
        { node_id: "3:2", name: "color/warning", style_type: "FILL" },
      ],
    },
  },
  [`/v1/files/AbC123xyz/nodes?ids=${encodeURIComponent("3:1,3:2")}`]: {
    nodes: {
      "3:1": { document: { name: "color/ink", fills: [{ type: "SOLID", color: rgb("#111111") }] } },
      "3:2": { document: { name: "color/warning", fills: [{ type: "SOLID", color: rgb("#ff9900") }] } },
    },
  },
  [`/v1/files/AbC123xyz/nodes?ids=${encodeURIComponent("1:2")}`]: {
    nodes: {
      "1:2": {
        document: {
          id: "1:2",
          name: "Invoice list",
          type: "FRAME",
          children: [
            { id: "5:1", name: "Tag", type: "INSTANCE", componentId: "70:2" },
            { id: "5:2", name: "Divider", type: "RECTANGLE" },
          ],
        },
        components: { "70:2": { key: "kv", name: "Size=Small", componentSetId: "70:1" } },
        componentSets: { "70:1": { key: "ks", name: "Tag" } },
      },
    },
  },
  [`/v1/images/AbC123xyz?ids=${encodeURIComponent("1:2")}&format=png&scale=1`]: { images: {} },
  // A frame built from a published library's components, plus a layer only a nearest match can name.
  [`/v1/files/AbC123xyz/nodes?ids=${encodeURIComponent("1:3")}`]: {
    nodes: {
      "1:3": {
        document: {
          id: "1:3",
          name: "Invoice header",
          type: "FRAME",
          children: [
            { id: "6:1", name: "Overdue", type: "INSTANCE", componentId: "80:2" },
            {
              id: "6:2",
              name: "Pay CTA",
              type: "INSTANCE",
              componentId: "90:1",
              absoluteBoundingBox: { width: 120, height: 40 },
              children: [{ id: "6:3", name: "Label", type: "TEXT", characters: "Pay" }],
            },
            { id: "6:4", name: "Sparkline", type: "VECTOR" },
          ],
        },
        components: {
          "80:2": { key: "lib-tag-red", name: "Tone=Red", componentSetId: "80:1", remote: true },
          "90:1": { key: "local-cta", name: "CTA" },
        },
        componentSets: { "80:1": { key: "lib-tag-set", name: "Tone", remote: true } },
      },
    },
  },
  [`/v1/images/AbC123xyz?ids=${encodeURIComponent("1:3")}&format=png&scale=1`]: { images: {} },
  "/v1/component_sets/lib-tag-set": { meta: { file_key: "LibKit42", node_id: "10:1" } },
  "/v1/components/lib-tag-red": { meta: { file_key: "LibKit42", node_id: "10:3" } },
};

let dir: string;
let root: string;
let server: Server;
let base: string;
let calls: Array<{ url: string; method: string; token?: string }>;
/** What the variables endpoint answers; null is a plan without it (403). */
let variables: unknown = null;

async function call(method: string, p: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${base}${p}`, {
    method,
    ...(body !== undefined ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "inspa-figma-api-"));
  root = path.join(dir, "work");
  const write = (f: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    writeFileSync(path.join(root, f), text);
  };
  execFileSync("git", ["init", "--quiet", "-b", "main", root]);
  git(root, "config", "user.email", "designer@example.com");
  git(root, "config", "user.name", "Dee Signer");
  git(root, "config", "commit.gpgsign", "false");
  write(".gitignore", ".inspa/\n");
  write("src/tokens.css", ":root {\n  --color-ink: #1c1b18;\n}\n");
  write("src/components/Chip.tsx", "export function Chip() {\n  return <span />;\n}\n");
  write("src/components/Chip.figma.tsx", `figma.connect(Chip, "https://www.figma.com/design/AbC123xyz/Kit?node-id=70-1");\n`);
  git(root, "add", ".");
  git(root, "commit", "--quiet", "-m", "init");
  let s: Session | null = null;
  calls = [];
  variables = null;
  const api = createFigmaApi({
    root,
    configDir: path.join(dir, "config"),
    session: { ensure: async () => (s ??= await createSession(root, { name: "Figma" })) },
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url, method: init?.method ?? "GET", token: headers["X-Figma-Token"] });
      const p = url.replace("https://api.figma.com", "");
      // No Enterprise plan: the variables endpoint is refused; everything else is answered from the fixture.
      if (p.endsWith("/variables/local")) return variables ? Response.json(variables) : new Response("{}", { status: 403 });
      return p in FIGMA ? Response.json(FIGMA[p]) : new Response("{}", { status: 404 });
    }) as typeof fetch,
  });
  server = createServer((req, res) => {
    void api(req, res).then((handled) => {
      if (!handled) res.writeHead(404).end("{}");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(dir, { recursive: true, force: true });
});

describe("Figma on-ramp routes (#557)", () => {
  it("asks for the token first, then proposes styles as tokens and accepts one", async () => {
    expect((await call("GET", "/api/figma")).body).toEqual({ connected: false });
    expect(await call("POST", "/api/figma/tokens", { link: FILE_LINK })).toMatchObject({ status: 422, body: { reason: "no-token" } });
    expect((await call("POST", "/api/figma/token", { token: TOKEN })).body).toEqual({ ok: true, connected: true });

    const got = await call("POST", "/api/figma/tokens", { link: FILE_LINK });
    expect(got.status).toBe(200);
    const proposals = got.body.proposals as Array<{ name: string; status: string; value: string; current?: string }>;
    expect(proposals).toEqual([
      expect.objectContaining({ name: "--color-ink", status: "changed", value: "#111111", current: "#1c1b18" }),
      expect.objectContaining({ name: "--color-warning", status: "new", value: "#ff9900" }),
    ]);

    const done = await call("POST", "/api/figma/tokens/accept", { link: FILE_LINK, names: ["--color-warning"] });
    expect(done).toMatchObject({ status: 200, body: { ok: true, files: ["src/tokens.css"] } });
    expect(readFileSync(path.join(root, "src/tokens.css"), "utf8")).toBe(":root {\n  --color-ink: #1c1b18;\n  --color-warning: #ff9900;\n}\n");

    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.method === "GET" && c.token === TOKEN)).toBe(true);
  });

  it("proposes a variable's Dark mode for the repo's dark theme and accepts it into the dark block", async () => {
    writeFileSync(path.join(root, "src/tokens.css"), ':root {\n  --color-ink: #1c1b18;\n}\n\n[data-theme="dark"] {\n  --color-ink: #eeeeee;\n}\n');
    git(root, "commit", "--quiet", "-am", "dark tokens");
    variables = {
      meta: {
        variables: {
          "v:1": {
            id: "v:1",
            name: "color/ink",
            resolvedType: "COLOR",
            variableCollectionId: "c:1",
            valuesByMode: { "m:l": rgb("#1c1b18"), "m:d": rgb("#dddddd") },
          },
        },
        variableCollections: {
          "c:1": {
            id: "c:1",
            name: "Theme",
            defaultModeId: "m:l",
            modes: [
              { modeId: "m:l", name: "Light" },
              { modeId: "m:d", name: "Dark" },
            ],
          },
        },
      },
    };
    await call("POST", "/api/figma/token", { token: TOKEN });
    const got = await call("POST", "/api/figma/tokens", { link: FILE_LINK });
    const ink = (got.body.proposals as Array<Record<string, unknown>>).find((p) => p.name === "--color-ink");
    expect(ink).toMatchObject({ status: "changed", value: "#1c1b18", current: "#1c1b18", modes: { dark: { value: "#dddddd", current: "#eeeeee" } } });

    const done = await call("POST", "/api/figma/tokens/accept", { link: FILE_LINK, names: ["--color-ink"] });
    expect(done).toMatchObject({ status: 200, body: { ok: true, files: ["src/tokens.css"], skippedModes: [] } });
    expect(readFileSync(path.join(root, "src/tokens.css"), "utf8")).toBe(
      ':root {\n  --color-ink: #1c1b18;\n}\n\n[data-theme="dark"] {\n  --color-ink: #dddddd;\n}\n',
    );
    expect(calls.every((c) => c.method === "GET" && c.token === TOKEN)).toBe(true);
  });

  it("maps a pasted frame through the repo's Code Connect file and lists what is left", async () => {
    await call("POST", "/api/figma/token", { token: TOKEN });
    const got = await call("POST", "/api/figma/frame", { link: FRAME_LINK });
    expect(got.status).toBe(200);
    const mapping = got.body.mapping as { mapped: Array<{ id: string; component: string; via: string }>; unmapped: Array<{ id: string }>; score: number };
    expect(mapping.mapped).toEqual([expect.objectContaining({ id: "5:1", component: "Chip", via: "code-connect" })]);
    expect(mapping.unmapped.map((l) => l.id)).toEqual(["5:2"]);
    expect(mapping.score).toBe(0.5);
    expect(got.body.draft).toMatchObject({ fidelity: "lo-fi" });
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    // Nothing reached the working tree.
    expect(git(root, "status", "--porcelain")).toBe("");
  });

  it("maps library components through Code Connect links into the library, and names the rest by name and structure", async () => {
    const write = (f: string, text: string) => {
      mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      writeFileSync(path.join(root, f), text);
    };
    write("src/components/Tag.tsx", "export function Tag() {\n  return <span />;\n}\n");
    write("src/components/Tag.figma.tsx", `figma.connect(Tag, "https://www.figma.com/design/LibKit42/Kit?node-id=10-1");\n`);
    write("src/components/PayButton.tsx", "export function PayButton() {\n  return <button />;\n}\n");
    git(root, "add", ".");
    git(root, "commit", "--quiet", "-m", "library code connect");
    await call("POST", "/api/figma/token", { token: TOKEN });
    const got = await call("POST", "/api/figma/frame", { link: `${FILE_LINK}?node-id=1-3` });
    expect(got.status).toBe(200);
    const mapping = got.body.mapping as { mapped: Array<{ id: string; component: string; via: string; nearest?: boolean }>; unmapped: Array<{ id: string }> };
    expect(mapping.mapped).toEqual([
      expect.objectContaining({ id: "6:1", component: "Tag", via: "code-connect" }),
      expect.objectContaining({ id: "6:2", component: "PayButton", via: "layer-name", nearest: true }),
    ]);
    expect(mapping.unmapped.map((l) => l.id)).toEqual(["6:4"]);
    // Only reads, with the token; the library set is looked up before its variant.
    expect(calls.every((c) => c.method === "GET" && c.token === TOKEN)).toBe(true);
    expect(calls.filter((c) => /\/v1\/(components|component_sets)\//.test(c.url)).map((c) => c.url)).toEqual([
      "https://api.figma.com/v1/component_sets/lib-tag-set",
      "https://api.figma.com/v1/components/lib-tag-red",
    ]);
    expect(git(root, "status", "--porcelain")).toBe("");
  });
});
