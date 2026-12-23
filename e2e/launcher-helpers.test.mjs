// Launcher e2e specs start `inspa desktop` only through e2e/launcher-helpers.ts (#1557), which gives each launcher
// its own INSPA_CONFIG_DIR and git config. A spec that spawns it by hand writes into the real config folder of
// whoever runs it (the recents list) and depends on that machine's git identity. The spec files are found, not listed.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const e2e = fileURLToPath(new URL(".", import.meta.url));
const read = (file) => readFileSync(e2e + file, "utf8");
const specs = readdirSync(e2e).filter((f) => f.endsWith(".spec.ts"));

/** The CLI's `desktop` command as an argument: `[cliBin, "desktop", ...]` or `"desktop", "--port"`. Not `viewport: "desktop"`. */
export const STARTS_DESKTOP = /cliBin\s*,\s*["'`]desktop["'`]|["'`]desktop["'`]\s*,\s*["'`]--/;
const USES_HELPER = /import\s*\{[^}]*\bstartLauncher\b[^}]*\}\s*from\s*["']\.\/launcher-helpers\.js["']/;

describe("launcher e2e specs (#1557)", () => {
  it("the helper gives the launcher its own config dir and git config, and removes them", () => {
    const helper = read("launcher-helpers.ts");
    expect(helper).toContain('["desktop", "--json"]');
    expect(helper).toMatch(/INSPA_CONFIG_DIR: configDir/);
    expect(helper).toMatch(/GIT_CONFIG_GLOBAL/);
    expect(helper).toMatch(/removeDir\(home\)/);
  });

  it("no spec starts `inspa desktop` itself", () => {
    expect(specs.length).toBeGreaterThan(0);
    expect(specs.filter((f) => STARTS_DESKTOP.test(read(f)))).toEqual([]);
  });

  it("launcher specs use the helper", () => {
    expect(specs.filter((f) => USES_HELPER.test(read(f))).length).toBeGreaterThan(0);
  });

  it("the pattern tells the command from the viewport", () => {
    expect(STARTS_DESKTOP.test('spawn(process.execPath, [cliBin, "desktop", "--port", "0"])')).toBe(true);
    expect(STARTS_DESKTOP.test('const args = ["desktop", "--no-open"];')).toBe(true);
    expect(STARTS_DESKTOP.test('{ id: "s1", viewport: "desktop", x: 0 }')).toBe(false);
  });
});
