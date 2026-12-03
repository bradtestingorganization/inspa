import { describe, expect, it } from "vitest";
import { DataFixtureSchema, FixtureManifestSchema } from "./data-fixtures.js";

describe("manifest auth (DA-7)", () => {
  it("keeps the fake user and defaults the signed-out status to 401", () => {
    const m = FixtureManifestSchema.parse({ version: 1, auth: { user: { id: "u1", name: "Ada" } } });
    expect(m.auth).toEqual({ user: { id: "u1", name: "Ada" }, signedOutStatus: 401 });
    expect(FixtureManifestSchema.safeParse({ version: 1, auth: { user: {}, signedOutStatus: 200 } }).success).toBe(false);
  });
});

describe("data fixtures", () => {
  it("fills an error file's defaults", () => {
    expect(DataFixtureSchema.parse({ status: 500 })).toEqual({ status: 500, headers: {}, delay: 0 });
    expect(() => DataFixtureSchema.parse({ status: 500, extra: 1 })).toThrow();
  });

  it("parses a manifest: shape source, origin, hash, pinned host", () => {
    const m = FixtureManifestSchema.parse({
      version: 1,
      host: "api.ledgerly.com",
      endpoints: { "GET api.invoices": { from: "repo-mock", shape: { kind: "typescript", ref: "src/data/invoices.ts#Invoice" }, hash: "s1:00000000000000" } },
    });
    expect(m.endpoints["GET api.invoices"]?.from).toBe("repo-mock");
    expect(FixtureManifestSchema.safeParse({ version: 1, endpoints: { a: { from: "magic" } } }).success).toBe(false);
  });
});
