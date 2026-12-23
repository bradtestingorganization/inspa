import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { checkFixture, shapeHash, type Shape } from "../index.js";
import { checkFixtureDir, fixturesDirOf, findShapes, recordShapes, writeFixtureDir } from "../node.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function repo(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), "inspa-shapes-"));
  dirs.push(root);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  }
  return root;
}
const shapeOf = (root: string, key: string) => findShapes(root).shapes.find((s) => s.key === key);

describe("TypeScript at the call site", () => {
  const types = `export interface Invoice { id: string; amount: number; note?: string; status: "Paid" | "Due"; paidAt: string | null }\n`;
  it("reads a generic, a cast, a Promise return type and the endpoint name", () => {
    const root = repo({
      "src/types.ts": types,
      "src/a.ts": `import type { Invoice } from "./types"; export const a = () => fetch("/api/invoices").then((r) => r.json() as Promise<Invoice[]>);`,
      "src/b.ts": `import type { Invoice } from "./types"; declare const api: { get<T>(u: string): Promise<T> }; export const b = (id: string) => api.get<Invoice>(\`/api/invoices/\${id}\`);`,
      "src/c.ts": `import type { Invoice } from "./types"; export async function c() { const res = await fetch("/api/other", { method: "POST" }); return (await res.json()) as { items: Invoice[] }; }`,
      "src/d.ts": `export const d = () => fetch("/api/invoice");`,
      "src/e.ts": `declare function useQuery<T>(o: { queryKey: string[]; queryFn: () => Promise<unknown> }): T; import type { Invoice } from "./types"; export const e = () => useQuery<Invoice[]>({ queryKey: ["x"], queryFn: () => fetch("/api/wrapped").then((r) => r.json()) });`,
    });
    const a = shapeOf(root, "GET api.invoices")!;
    expect(a.source).toEqual({ kind: "typescript", ref: "src/types.ts#Invoice" });
    expect(a.hash).toBe(shapeHash(a.shape));
    expect(a.shape).toMatchObject({ type: "array", items: { type: "object", required: ["amount", "id", "paidAt", "status"] } });
    expect(shapeOf(root, "GET api.invoices.[id]")!.shape).toMatchObject({ type: "object" });
    expect(shapeOf(root, "POST api.other")!.shape).toMatchObject({ type: "object", props: { items: { type: "array" } } });
    expect(shapeOf(root, "GET api.invoice")!.shape.type).toBe("object"); // by name: /api/invoice -> Invoice
    expect(shapeOf(root, "GET api.wrapped")!.shape.type).toBe("array");
  });
  it("reads calls through a base address, a path alias, a project's own client and a state's type, and not a mock's", () => {
    const root = repo({
      "tsconfig.json": `{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }`,
      "src/types.ts": types,
      "src/lib/http.ts": `const API = import.meta.env.VITE_API ?? "http://localhost:4000/v1"; export async function http<T>(path: string): Promise<T> { const r = await fetch(\`\${API}\${path}\`); return r.json(); }`,
      "src/a.tsx": `import { http } from "@/lib/http"; import type { Invoice } from "@/types"; export const a = () => http<Invoice[]>("/invoices");`,
      "src/b.tsx": `import type { Invoice } from "@/types"; declare function useState<T>(v: T | null): [T, (v: T) => void]; const API = "http://localhost:4000/v1";
        export function B({ id }: { id: string }) { const [one, setOne] = useState<Invoice>(null); fetch(\`\${API}/bills/\${id}\`).then((r) => r.json()).then(setOne); return one; }`,
      "src/mocks.ts": `import { http, HttpResponse } from "msw"; export const h = [http.get("/v1/ghosts", () => HttpResponse.json([]))];`,
    });
    const report = findShapes(root);
    const find = (end: string) => report.shapes.find((s) => s.key.endsWith(end));
    expect(find("invoices")?.shape).toMatchObject({ type: "array", items: { type: "object" } });
    expect(find("bills.[id]")?.shape).toMatchObject({ type: "object" });
    expect([...report.unresolved, ...report.shapes.map((s) => s.key)].some((k) => k.includes("ghosts"))).toBe(false);
  });
  it("lists a call with no type anywhere as unresolved", () => {
    const root = repo({ "src/a.ts": `export const a = () => fetch("/api/mystery");` });
    const r = findShapes(root);
    expect(r.shapes).toEqual([]);
    expect(r.unresolved).toEqual(["GET api.mystery"]);
  });
});

describe("zod and valibot", () => {
  it("reads the schema the response is parsed with", () => {
    const root = repo({
      "src/a.ts": `import { z } from "zod";
        const Customer = z.object({ id: z.string(), name: z.string().min(1), tier: z.enum(["free", "pro"]), email: z.string().optional(), deleted: z.boolean().nullable() });
        export const load = async () => Customer.array().parse(await (await fetch("/api/customers")).json());`,
      "src/b.ts": `import * as v from "valibot";
        const Row = v.object({ id: v.number(), tags: v.array(v.string()) });
        export const load = async () => v.parse(Row, await (await fetch("/api/rows")).json());`,
    });
    const c = shapeOf(root, "GET api.customers")!;
    expect(c.source.kind).toBe("zod");
    expect(checkFixture(c.shape, [{ id: "1", name: "A", tier: "pro", deleted: null }]).ok).toBe(true);
    expect(checkFixture(c.shape, [{ id: "1", name: "A", tier: "gold", deleted: null }]).errors[0]).toContain('body[0].tier: expected "free" | "pro"');
    const r = shapeOf(root, "GET api.rows")!;
    expect(r.source.kind).toBe("zod");
    expect(checkFixture(r.shape, { id: 1, tags: ["a"] }).ok).toBe(true);
  });
});

describe("OpenAPI", () => {
  const spec = {
    openapi: "3.0.0",
    servers: [{ url: "https://x.test/api" }],
    paths: {
      "/orders/{id}": { get: { responses: { 200: { content: { "application/json": { schema: { $ref: "#/components/schemas/Order" } } } } } } },
    },
    components: {
      schemas: {
        Order: {
          type: "object",
          required: ["id", "total"],
          properties: { id: { type: "string" }, total: { type: "integer" }, note: { type: "string", nullable: true } },
        },
      },
    },
  };
  it("outranks the types in the code and follows $ref and the server path", () => {
    const root = repo({
      "openapi.json": JSON.stringify(spec),
      "src/types.ts": `export interface Order { id: number }`,
      "src/a.ts": `import type { Order } from "./types"; export const a = (id: string) => fetch(\`/api/orders/\${id}\`).then((r) => r.json() as Promise<Order>);`,
    });
    const o = shapeOf(root, "GET api.orders.[id]")!;
    expect(o.source).toEqual({ kind: "openapi", ref: "openapi.json" });
    expect(checkFixture(o.shape, { id: "o1", total: 5, note: null }).ok).toBe(true);
    expect(checkFixture(o.shape, { id: "o1" }).errors).toEqual(['body: missing "total"']);
  });
});

describe("GraphQL", () => {
  it("shapes an operation's data from schema files and gql documents", () => {
    const root = repo({
      "schema.graphql": `enum Plan { FREE PRO }\ntype Customer { id: ID! name: String! plan: Plan! seats: Int }\ntype Query { customers: [Customer!]! }`,
      "src/q.ts": "export const Q = gql`query GetCustomers { customers { id name plan seats } }`;",
    });
    const g = shapeOf(root, "gql.GetCustomers")!;
    expect(g.source).toEqual({ kind: "graphql", ref: "src/q.ts#GetCustomers" });
    expect(checkFixture(g.shape, { customers: [{ id: "1", name: "A", plan: "PRO", seats: null }] }).ok).toBe(true);
    expect(checkFixture(g.shape, { customers: [{ id: "1", name: "A", plan: "GOLD", seats: 1 }] }).ok).toBe(false);
  });
});

describe("Usage", () => {
  it("falls back to the fields the components read, checked loosely", () => {
    const root = repo({
      "src/a.tsx": `export const a = () => fetch("/api/clients"); export const Row = ({ client }: any) => client.name + client.address.city;`,
    });
    const u = shapeOf(root, "GET api.clients")!;
    expect(u.source.kind).toBe("usage");
    expect(checkFixture(u.shape, [{ name: 1, address: { city: "x" }, extra: true }]).ok).toBe(true); // loose: types are not checked
    expect(checkFixture(u.shape, [{ name: "x", address: {} }]).errors).toEqual(['body[0].address: missing "city"']);
  });
});

describe("checkFixture", () => {
  const s: Shape = { type: "object", props: { id: { type: "string" }, n: { type: "number" } }, required: ["id"] };
  it("is strict about types, lenient about extras and optional fields", () => {
    expect(checkFixture(s, { id: "a", extra: 1 }).ok).toBe(true);
    expect(checkFixture(s, { id: 5, n: "x" }).errors).toEqual(["body.id: expected string, got number", "body.n: expected number, got string"]);
    expect(checkFixture(s, [])).toEqual({ ok: false, errors: ["body: expected object, got array"] });
  });
});

describe("examples/ledgerly (read only: its code is not changed)", () => {
  it("GET /api/invoices gets a typescript shape from Invoice; the seeded data passes and a broken fixture fails readably", async () => {
    const root = fileURLToPath(new URL("../../../../examples/ledgerly", import.meta.url));
    // eslint-disable-next-line inspa/package-boundaries -- reads the example's seed data, never changes it
    const { invoices } = await import("../../../../examples/ledgerly/src/data/invoices.js");
    const report = findShapes(root);
    const s = report.shapes.find((x) => x.key === "GET api.invoices")!;
    expect(s.source).toEqual({ kind: "typescript", ref: "src/data/invoices.ts#Invoice" });
    expect(s.hash).toMatch(/^s1:/);
    expect(report.unresolved).toEqual([]);
    expect(checkFixture(s.shape, invoices).ok).toBe(true);
    const [first, second] = invoices;
    const broken = [
      { id: first!.id, customer: first!.customer, amountCents: "12", status: "Paid" },
      { ...second!, status: "Late" },
    ];
    expect(checkFixture(s.shape, broken).errors).toEqual([
      'body[0]: missing "due"',
      "body[0].amountCents: expected number, got string",
      'body[1].status: expected "Paid" | "Pending" | "Overdue", got "Late"',
    ]);
  });
});

describe("hash and the manifest", () => {
  it("is stable under key order and a changed shape marks the fixture out of date", () => {
    expect(shapeHash({ a: 1, b: { c: 2, d: 3 } })).toBe(shapeHash({ b: { d: 3, c: 2 }, a: 1 }));
    const files = (extra: string) => ({
      "src/a.ts": `interface Item { id: string${extra} } export const a = () => fetch("/api/items").then((r) => r.json() as Promise<Item[]>);`,
    });
    const root = repo(files(""));
    const dir = fixturesDirOf(root);
    const first = recordShapes(dir, findShapes(root));
    expect(first).toMatchObject({ added: ["GET api.items"], outOfDate: [], written: true });
    writeFixtureDir(dir, [{ state: "data", name: "GET api.items", content: [{ id: "1" }] }]);
    expect(recordShapes(dir, findShapes(root)).outOfDate).toEqual([]); // unchanged: nothing out of date
    const manifest = JSON.parse(readFileSync(path.join(dir, "_manifest.json"), "utf8"));
    expect(manifest.endpoints["GET api.items"]).toMatchObject({
      from: "synthetic",
      shape: { kind: "typescript", ref: "src/a.ts#Item" },
      hash: expect.stringMatching(/^s1:/),
    });
    writeFileSync(path.join(root, "src/a.ts"), files("; price: number")["src/a.ts"]!);
    const report = findShapes(root);
    expect(checkFixtureDir(dir, report)).toEqual([{ key: "GET api.items", state: "data", errors: ['body[0]: missing "price"'] }]);
    const second = recordShapes(dir, report);
    expect(second.outOfDate).toEqual([{ key: "GET api.items", was: manifest.endpoints["GET api.items"].hash, now: report.shapes[0]!.hash }]);
  });
});
