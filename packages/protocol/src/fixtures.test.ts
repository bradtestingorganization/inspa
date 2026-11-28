import { describe, expect, it } from "vitest";
import { FIXTURE_COMMANDS, FixtureModeSchema, FixtureSchema, FixturesFileSchema } from "./index.js";

const fixture = {
  method: "GET",
  urlPattern: "/api/invoices?page=1",
  status: 200,
  headers: { "content-type": "application/json" },
  body: { invoices: [] },
  recordedAt: "2026-11-28T10:00:00.000Z",
  from: "http://localhost:5173",
};

describe("fixtures (#242)", () => {
  it("accepts a fixtures file and a fixture with content-type as its only header", () => {
    expect(FixturesFileSchema.safeParse({ version: 1, name: "default", fixtures: [fixture] }).success).toBe(true);
    expect(FixtureSchema.safeParse({ ...fixture, headers: {} }).success).toBe(true);
  });

  it("refuses any other header, a lower-case method, a URL without a path and a bad file name", () => {
    expect(FixtureSchema.safeParse({ ...fixture, headers: { "content-type": "application/json", "set-cookie": "a=b" } }).success).toBe(false);
    expect(FixtureSchema.safeParse({ ...fixture, method: "get" }).success).toBe(false);
    expect(FixtureSchema.safeParse({ ...fixture, urlPattern: "api/x" }).success).toBe(false);
    expect(FixturesFileSchema.safeParse({ version: 1, name: "../etc", fixtures: [] }).success).toBe(false);
  });

  it("has the four modes and the four commands", () => {
    expect(FixtureModeSchema.options).toEqual(["off", "record", "replay", "fallback"]);
    expect(Object.keys(FIXTURE_COMMANDS)).toEqual(["fixtures.record.start", "fixtures.record.stop", "fixtures.list", "fixtures.mode"]);
    expect(FIXTURE_COMMANDS["fixtures.record.start"].request.parse({})).toEqual({ name: "default" });
    expect(FIXTURE_COMMANDS["fixtures.mode"].request.safeParse({ mode: "replay" }).success).toBe(true);
    expect(FIXTURE_COMMANDS["fixtures.mode"].request.safeParse({ mode: "live" }).success).toBe(false);
  });
});
