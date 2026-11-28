import { describe, expect, it } from "vitest";
import { findCommand } from "./index.js";
import { SystemFixSchema } from "./system.js";

/** The answers below are shaped as cli `system-api.ts` and core `system-audit.ts` / `edit/system-fix.ts` build them. */
const cmd = (method: "GET" | "POST", path: string) => {
  const c = findCommand(method, path);
  if (!c) throw new Error(`no command for ${method} ${path}`);
  return c;
};

const site = { file: "site.css", line: 2, value: "13px" };
const plan = {
  kind: "snap",
  changes: [{ file: "site.css", line: 2, before: "  padding: 13px;", after: "  padding: var(--space-3);" }],
  files: ["site.css"],
  stale: 0,
  summary: "Snapped 1 value to tokens",
};

describe("design system commands", () => {
  it("are found by method and path", () => {
    expect(findCommand("GET", "/api/system/audit")?.name).toBe("tokens.audit");
    expect(findCommand("POST", "/api/system/fix")?.name).toBe("tokens.fix");
    expect(findCommand("POST", "/api/system/audit")).toBeUndefined();
    expect(findCommand("GET", "/api/system/fix")).toBeUndefined();
  });

  it("check an audit", () => {
    const { response } = cmd("GET", "/api/system/audit");
    const audit = {
      uses: { "--space-2": { n: 1, files: ["site.css"] }, "--unused": { n: 0, files: [] } },
      raw: [
        { kind: "spacing", value: "13px", prop: "padding", file: "site.css", line: 2 },
        { kind: "color", value: "#111827", prop: "color", file: "site.css", line: 3 },
      ],
      rawTruncated: false,
      imports: { "index.html": ["tokens.css", "site.css"] },
      files: 3,
    };
    expect(response.safeParse(audit).success).toBe(true);
    expect(response.safeParse({ ...audit, raw: [{ ...audit.raw[0], kind: "shadow" }] }).success).toBe(false);
    const { rawTruncated: _t, ...noTruncated } = audit;
    expect(response.safeParse(noTruncated).success).toBe(false);
  });

  it("check each kind of fix", () => {
    expect(SystemFixSchema.safeParse({ kind: "snap", items: [{ ...site, token: "--space-3" }] }).success).toBe(true);
    expect(SystemFixSchema.safeParse({ kind: "snap", items: [] }).success, "lines to fix").toBe(false);
    expect(SystemFixSchema.safeParse({ kind: "snap", items: [{ ...site, token: "space-3" }] }).success).toBe(false);
    expect(SystemFixSchema.safeParse({ kind: "snap", items: [{ ...site, token: "--space-3", value: "1px; color: red" }] }).success).toBe(false);
    expect(SystemFixSchema.safeParse({ kind: "snap", items: [{ ...site, token: "--space-3", line: 0 }] }).success).toBe(false);

    expect(SystemFixSchema.safeParse({ kind: "merge", from: "--grey-1", into: "--gray-1" }).success).toBe(true);
    expect(SystemFixSchema.safeParse({ kind: "merge", from: "--gray-1", into: "--gray-1" }).success, "into itself").toBe(false);
    expect(SystemFixSchema.safeParse({ kind: "remove", name: "--unused" }).success).toBe(true);
    expect(SystemFixSchema.safeParse({ kind: "remove" }).success).toBe(false);

    const make = { kind: "make-token", name: "--space-13", value: "13px", tokenKind: "spacing", items: [site] };
    expect(SystemFixSchema.safeParse(make).success).toBe(true);
    expect(SystemFixSchema.safeParse({ ...make, value: "13px /* odd */" }).success, "no comments").toBe(false);
    expect(SystemFixSchema.safeParse({ ...make, value: "var(--space-13)" }).success, "not itself").toBe(false);
    expect(SystemFixSchema.safeParse({ ...make, value: "calc(var(--space-1) + 9px)" }).success).toBe(true);
    expect(SystemFixSchema.safeParse({ ...make, name: "--" }).success).toBe(false);
    expect(SystemFixSchema.safeParse({ ...make, tokenKind: "Spacing" }).success).toBe(false);
    expect(SystemFixSchema.safeParse({ kind: "rename", from: "--a", to: "--b" }).success).toBe(false);
  });

  it("check a dry run and a written fix", () => {
    const fix = cmd("POST", "/api/system/fix");
    const snap = { kind: "snap", items: [{ ...site, token: "--space-3" }] };
    expect(fix.request.safeParse({ ...snap, dryRun: true }).success).toBe(true);
    expect(fix.request.safeParse({ ...snap, route: "/invoices" }).success).toBe(true);
    expect(fix.request.safeParse({ ...snap, route: "//evil.example/" }).success).toBe(false);
    expect(fix.request.safeParse({ dryRun: true }).success, "a kind").toBe(false);

    expect(fix.response.safeParse(plan).success, "a dry run").toBe(true);
    expect(fix.response.safeParse({ ...plan, ok: true, message: plan.summary, step: 2 }).success, "written").toBe(true);
    expect(fix.response.safeParse({ ...plan, ok: true, message: plan.summary }).success, "written, no session").toBe(true);
    expect(fix.response.safeParse({ ...plan, ok: true }).success).toBe(false);
    expect(fix.response.safeParse({ ...plan, step: 2 }).success).toBe(false);
    const removed = { ...plan, kind: "remove", changes: [{ file: "tokens.css", line: 5, before: "  --unused: 2px;", after: null }] };
    expect(fix.response.safeParse(removed).success).toBe(true);
    expect(fix.response.safeParse({ ...plan, kind: "rename" }).success).toBe(false);
  });
});
