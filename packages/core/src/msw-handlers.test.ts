import ts from "typescript";
import { describe, expect, it } from "vitest";
import type { Fixture } from "./fixtures.js";
import { toMswHandlers } from "./msw-handlers.js";
import { deriveStates } from "./states.js";

const rows = [1, 2, 3, 4, 5].map((n) => ({ id: `inv-${n}`, note: n === 3 ? "it's 'quoted'\n" : "ok" }));
const fixture = (over: Partial<Fixture> = {}): Fixture => ({
  method: "GET",
  urlPattern: "/api/invoices",
  status: 200,
  headers: { "content-type": "application/json" },
  body: rows,
  recordedAt: "2026-11-29T00:00:00.000Z",
  from: "http://localhost:5173",
  ...over,
});

function syntaxErrors(source: string): string[] {
  const out = ts.transpileModule(source, { reportDiagnostics: true, compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
  return (out.diagnostics ?? []).map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
}

describe("toMswHandlers", () => {
  const source = toMswHandlers(
    deriveStates([
      fixture(),
      fixture({ urlPattern: "/api/invoices?page=2", body: [] }),
      fixture({ method: "POST", urlPattern: "/api/invoices", status: 201, body: { id: "inv-6" } }),
      fixture({ urlPattern: "/api/health", headers: { "content-type": "text/plain" }, body: "ok" }),
      fixture({ method: "TRACE", urlPattern: "/api/trace" }),
    ]),
  );

  it("parses as TypeScript", () => {
    expect(syntaxErrors(source)).toEqual([]);
    const file = ts.createSourceFile("handlers.ts", source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
    const exported = file.statements
      .filter(ts.isVariableStatement)
      .filter((s) => s.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword))
      .flatMap((s) => s.declarationList.declarations.map((d) => d.name.getText(file)));
    expect(exported).toEqual(["handlers", "states"]);
  });

  it("names http.get('/api/invoices') and imports from msw", () => {
    expect(source).toContain("http.get('/api/invoices'");
    expect(source).toContain("http.post('/api/invoices'");
    expect(source).toContain("from 'msw'");
  });

  it("keeps the first query of a path, skips methods MSW has no helper for", () => {
    expect(source.split("\n").filter((l) => l.trim().startsWith("http.get('/api/invoices'"))).toHaveLength(5); // handlers + 4 states
    expect(source).not.toContain("/api/trace");
  });

  it("writes each state: empty [], error 500, loading delays forever, text stays text", () => {
    expect(source).toContain("'empty': [");
    expect(source).toContain("http.get('/api/invoices', () => HttpResponse.json([])),");
    expect(source).toContain("new HttpResponse('Internal Server Error', { status: 500, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })");
    expect(source).toContain("await delay('infinite');");
    expect(source).toContain("import { delay, http, HttpResponse } from 'msw';");
    expect(source).toContain("new HttpResponse('ok', { headers: { 'Content-Type': 'text/plain' } })");
    expect(source).toContain("HttpResponse.json({\"id\":\"inv-6\"}, { status: 201 })");
  });

  it("evaluates to the recorded bodies", () => {
    const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
    const made: { method: string; path: string; respond: () => unknown }[] = [];
    const http = new Proxy({}, { get: (_t, method: string) => (path: string, respond: () => unknown) => made.push({ method, path, respond }) });
    const HttpResponse = { json: (body: unknown, init?: { status?: number }) => ({ body, status: init?.status ?? 200 }) };
    const mod = { exports: {} as Record<string, unknown> };
    new Function("require", "module", "exports", js)(() => ({ http, HttpResponse, delay: () => undefined }), mod, mod.exports);
    const first = made.find((m) => m.method === "get" && m.path === "/api/invoices");
    expect(first?.respond()).toEqual({ body: rows, status: 200 });
  });

  it("a state list with no fixtures is still valid", () => {
    expect(syntaxErrors(toMswHandlers(deriveStates([])))).toEqual([]);
  });
});
