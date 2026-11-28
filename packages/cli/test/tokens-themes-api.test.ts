/**
 * `GET /api/tokens` reports per-theme values (#747): `readTokens` (the handler's
 * body) on examples/ledgerly returns each color token's dark value under `themes`.
 */
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readTokens } from "../src/server.js";

const invoices = fileURLToPath(new URL("../../../examples/ledgerly", import.meta.url));

describe("GET /api/tokens themes (#747)", () => {
  it("returns the base value and the dark theme value, and no themes for unthemed tokens", () => {
    const { tokens } = readTokens(invoices);
    const by = Object.fromEntries(tokens.map((t) => [t.name, t]));
    expect(by["--color-surface"]).toEqual({ name: "--color-surface", value: "#ffffff", file: "src/tokens.css", themes: { dark: "#17191e" } });
    expect(by["--color-accent"]!.themes).toEqual({ dark: "#5b7cff" });
    expect(by["--space-1"]).toEqual({ name: "--space-1", value: "4px", file: "src/tokens.css" });
    expect("themes" in by["--space-1"]!).toBe(false);
  });
});
