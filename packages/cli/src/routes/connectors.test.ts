/**
 * `GET /api/connectors` (`project.connectors`, #314 FR-12): the links and redirects in the app's code, answered in the
 * `@inspa/protocol` schema and recomputed on every call (an edit to the source shows in the next answer).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { findCommand, projectConnectorsCommand } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startInspaServer, type InspaServer } from "../server.js";

const fakeUi = fileURLToPath(new URL("../../test/fixtures/fake-ui/", import.meta.url));

let dir: string;
let server: InspaServer;

const write = (rel: string, text: string) => {
  mkdirSync(join(dir, rel, ".."), { recursive: true });
  writeFileSync(join(dir, rel), text);
};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "inspa-connectors-"));
  write("package.json", JSON.stringify({ name: "app", dependencies: { "react-router-dom": "6.0.0" } }));
  write(
    "src/App.tsx",
    [
      'import { Route, Routes } from "react-router-dom";',
      "export function App() {",
      '  return <Routes><Route path="/invoices" element={<Invoices />} /><Route path="/invoices/:id" element={<Detail />} /></Routes>;',
      "}",
    ].join("\n"),
  );
  write("src/InvoiceTable.tsx", "export const Row = ({ id }: { id: string }) => <Link to={`/invoices/${id}`}>Globex row</Link>;\n");
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://localhost:5999/", port: 0, projectRoot: dir });
});

afterEach(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

const get = async (method = "GET") => {
  const res = await fetch(new URL("/api/connectors", server.url), { method });
  return { status: res.status, body: (method === "HEAD" ? null : await res.json()) as { connectors: Array<Record<string, unknown>> } | null };
};

describe("GET /api/connectors (#314 FR-12)", () => {
  it("is the project.connectors command", () => {
    expect(findCommand("GET", "/api/connectors")).toBe(projectConnectorsCommand);
  });

  it("answers the schema: a link with its text, source line and the route it lands on", async () => {
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(projectConnectorsCommand.response.safeParse(body).success).toBe(true);
    expect(body?.connectors).toEqual([
      {
        id: "src/InvoiceTable.tsx:link:/invoices/:param#1",
        kind: "link",
        from: [],
        to: "/invoices/:id",
        href: "/invoices/:param",
        text: "Globex row",
        source: { file: "src/InvoiceTable.tsx", line: 1 },
        found: "code",
      },
    ]);
  });

  it("recomputes on the next call after the code changes (nothing stored)", async () => {
    write("src/NewInvoice.tsx", 'export function NewInvoice() {\n  const handleCreate = () => navigate("/invoices");\n  return null;\n}\n');
    const kinds = (await get()).body?.connectors.map((c) => [c.kind, c.to, c.text]);
    expect(kinds).toEqual([
      ["link", "/invoices/:id", "Globex row"],
      ["redirect", "/invoices", "after Create"],
    ]);
  });

  it("answers HEAD and refuses a write", async () => {
    expect((await get("HEAD")).status).toBe(200);
    const post = await fetch(new URL("/api/connectors", server.url), { method: "POST" });
    expect(post.status).not.toBe(200);
  });
});
