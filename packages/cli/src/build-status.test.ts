import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ProjectBuildStatusSchema } from "@inspa/protocol";
import { afterAll, describe, expect, it } from "vitest";
import { buildStatusOf, projectFile } from "./build-status.js";

const root = mkdtempSync(path.join(tmpdir(), "inspa-build-status-"));
mkdirSync(path.join(root, "src", "billing"), { recursive: true });
writeFileSync(path.join(root, "src", "billing", "InvoiceTable.tsx"), "export {};\n");
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** Vite's error payload, as its server's `prepareError` sends it over `vite-hmr`. */
const viteError = (err: Record<string, unknown>) => ({ type: "error", err: { stack: "", frame: "", ...err } });

describe("build status from the dev server's hot-reload messages (FR-8, #442)", () => {
  it("reads Vite's error payload: the message, and the file and line from loc (column 0-based → 1-based)", () => {
    const status = buildStatusOf(
      "vite",
      viteError({
        message: '\u001b[31mTransform failed with 1 error:\u001b[39m\nExpected ";" but found "items"',
        id: path.join(root, "src/billing/InvoiceTable.tsx"),
        plugin: "vite:esbuild",
        loc: { file: path.join(root, "src/billing/InvoiceTable.tsx"), line: 42, column: 12 },
      }),
      root,
    );
    expect(ProjectBuildStatusSchema.parse(status)).toEqual({
      ok: false,
      message: 'Transform failed with 1 error:\nExpected ";" but found "items"',
      source: { file: "src/billing/InvoiceTable.tsx", line: 42, column: 13 },
    });
  });

  it("finds the place in the message when Vite's error has no loc, and leaves a dependency's out", () => {
    const inText = buildStatusOf(
      "vite",
      viteError({ message: `Failed to resolve import "./nope" from "src/billing/InvoiceTable.tsx:3:20". Does the file exist?` }),
      root,
    );
    expect(inText).toMatchObject({ ok: false, source: { file: "src/billing/InvoiceTable.tsx", line: 3, column: 20 } });
    const dep = buildStatusOf("vite", viteError({ message: "boom", loc: { file: path.join(root, "node_modules/lib/index.js"), line: 1, column: 0 } }), root);
    expect(dep).toEqual({ ok: false, message: "boom" });
    const outside = buildStatusOf("vite", viteError({ message: "boom", loc: { file: "/somewhere/else/x.ts", line: 1, column: 0 } }), root);
    expect(outside).toEqual({ ok: false, message: "boom" });
  });

  it("reads Vite's update and full-reload as fixed, and everything else as nothing about the build", () => {
    expect(buildStatusOf("vite", { type: "update", updates: [] }, root)).toEqual({ ok: true });
    expect(buildStatusOf("vite", { type: "full-reload", path: "*" }, root)).toEqual({ ok: true });
    expect(buildStatusOf("vite", { type: "full-reload", path: "*", ifFallback: true }, root)).toBeNull();
    expect(buildStatusOf("vite", { type: "connected" }, root)).toBeNull();
    expect(buildStatusOf("vite", { type: "custom", event: "x" }, root)).toBeNull();
    expect(buildStatusOf("vite", "not an object", root)).toBeNull();
  });

  it("reads Next's built and sync: a formatted string error, a stats error object, and none", () => {
    const text = buildStatusOf(
      "next",
      { action: "built", hash: "a1", warnings: [], errors: ["./src/billing/InvoiceTable.tsx:42:13\nType error: items is possibly undefined"] },
      root,
    );
    expect(text).toMatchObject({ ok: false, source: { file: "src/billing/InvoiceTable.tsx", line: 42, column: 13 } });
    const swc = buildStatusOf(
      "next",
      { action: "sync", errors: [`./src/billing/InvoiceTable.tsx\nError: \n  x Unexpected token\n    ,-[${root}/src/billing/InvoiceTable.tsx:7:1]`] },
      root,
    );
    expect(swc).toMatchObject({ ok: false, source: { file: "src/billing/InvoiceTable.tsx", line: 7, column: 1 } });
    const stats = buildStatusOf(
      "next",
      { action: "built", errors: [{ message: "Module parse failed", moduleName: "./src/billing/InvoiceTable.tsx", loc: "9:4-10" }] },
      root,
    );
    expect(stats).toMatchObject({ ok: false, message: "Module parse failed", source: { file: "src/billing/InvoiceTable.tsx", line: 9, column: 4 } });
    expect(buildStatusOf("next", { action: "built", errors: [], warnings: [] }, root)).toEqual({ ok: true });
    expect(buildStatusOf("next", { action: "building" }, root)).toBeNull();
  });

  it("reads Turbopack's built and sync (Next 15.5's formatIssue text), and its other messages as nothing about the build", () => {
    const issue = {
      message: "./src/billing/InvoiceTable.tsx:42:13\nParsing ecmascript source code failed\n  40 | export function InvoiceTable() {\n",
      details: "Expected '}', got '<eof>'",
    };
    expect(buildStatusOf("next", { action: "built", hash: "4", errors: [issue], warnings: [] }, root)).toMatchObject({
      ok: false,
      source: { file: "src/billing/InvoiceTable.tsx", line: 42, column: 13 },
    });
    expect(buildStatusOf("next", { action: "sync", hash: "", errors: [], warnings: [], versionInfo: {} }, root)).toEqual({ ok: true });
    expect(buildStatusOf("next", { action: "turbopack-connected", data: { sessionId: 1 } }, root)).toBeNull();
    expect(buildStatusOf("next", { action: "turbopack-message", data: [{ type: "partial" }] }, root)).toBeNull();
  });

  it("reads webpack-dev-server's errors and ok", () => {
    expect(buildStatusOf("webpack", { type: "errors", data: ["./src/billing/InvoiceTable.tsx 4:2\nModule not found"] }, root)).toMatchObject({ ok: false });
    expect(buildStatusOf("webpack", { type: "ok" }, root)).toEqual({ ok: true });
    expect(buildStatusOf("webpack", { type: "hash", data: "x" }, root)).toBeNull();
  });

  it("cuts a long message to the protocol's limit", () => {
    const status = buildStatusOf("vite", viteError({ message: "x".repeat(5000) }), root);
    expect(ProjectBuildStatusSchema.safeParse(status).success).toBe(true);
  });
});

describe("projectFile", () => {
  it("makes a file of the project root-relative, from an absolute path, ./, a Vite URL path or with a query", () => {
    expect(projectFile(path.join(root, "src/billing/InvoiceTable.tsx"), root)).toBe("src/billing/InvoiceTable.tsx");
    expect(projectFile("./src/billing/InvoiceTable.tsx", root)).toBe("src/billing/InvoiceTable.tsx");
    expect(projectFile("/src/billing/InvoiceTable.tsx?t=1", root)).toBe("src/billing/InvoiceTable.tsx");
    expect(projectFile("src/a.ts", root)).toBe("src/a.ts");
  });

  it("refuses what is not the project's: elsewhere on disk, outside the root, a dependency, a virtual module", () => {
    expect(projectFile("/usr/lib/node/x.js", root)).toBeNull();
    expect(projectFile("../other/x.ts", root)).toBeNull();
    expect(projectFile("node_modules/react/index.js", root)).toBeNull();
    expect(projectFile("/@react-refresh", root)).toBeNull();
    expect(projectFile("", root)).toBeNull();
  });
});
