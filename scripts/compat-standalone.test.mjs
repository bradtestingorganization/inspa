// The standalone check's pure parts (scripts/compat/standalone.mjs, #1613). The check itself needs a
// fixture's install and a browser: `node scripts/compat/standalone.mjs next-pages-react18`.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { FIXTURES } from "./compat/lib/prepare.mjs";
import { UsageError } from "./compat/run.mjs";
import { appDirOf, compareStandalone, devCommand, findBin, parseArgs } from "./compat/standalone.mjs";

const PRODUCT = fileURLToPath(new URL("..", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "compat-standalone-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const page = (over = {}) => ({ pageErrors: [], consoleErrors: [], errorDialog: false, hydrated: true, text: "Studio projects", ...over });

describe("standalone check: the app with the plugin and no Inspa running", () => {
  it("finds nothing when the two runs match, whatever the app itself already logs", () => {
    expect(compareStandalone(page(), page())).toEqual([]);
    const noisy = page({ consoleErrors: ["Warning: each child in a list should have a key"], pageErrors: ["app bug"] });
    expect(compareStandalone(noisy, noisy)).toEqual([]);
  });

  it("reports what Next 14 did before #1613: a page error, the error dialog and no hydration", () => {
    const broken = page({ pageErrors: ["exports is not defined"], errorDialog: true, hydrated: false });
    const reasons = compareStandalone(page(), broken);
    expect(reasons).toContain("page error only with the plugin: exports is not defined");
    expect(reasons.some((r) => r.includes("error dialog"))).toBe(true);
    expect(reasons.some((r) => r.includes("React did not attach"))).toBe(true);
  });

  it("reports a console error or a change in the visible text that only the plugin brings", () => {
    expect(compareStandalone(page(), page({ consoleErrors: ["Invalid hook call"] }))[0]).toContain("Invalid hook call");
    expect(compareStandalone(page(), page({ text: "Studio projects Inspa" }))[0]).toContain("visible text differs");
  });

  it("starts a monorepo fixture's app in the folder its manifest names, with that app's own dev command (#1720)", () => {
    const manifest = JSON.parse(readFileSync(join(FIXTURES, "monorepo-react19", "compat.json"), "utf8"));
    expect(manifest.app).toBe("apps/web");
    expect(appDirOf("/w", manifest)).toBe(join("/w", "apps", "web"));
    expect(appDirOf("/w", { name: "vite-react19" })).toBe("/w");
    // The workspace root names neither Next nor Vite; the app does.
    const root = JSON.parse(readFileSync(join(FIXTURES, "monorepo-react19", "package.json"), "utf8"));
    expect(() => devCommand(root, 4100)).toThrow(UsageError);
    const app = JSON.parse(readFileSync(join(FIXTURES, "monorepo-react19", "apps", "web", "package.json"), "utf8"));
    expect(devCommand(app, 4100)[0]).toBe("vite");
    expect(PRODUCT).toBeTruthy();
  });

  it("finds the dev server's executable in the app's folder or above it, up to the working copy's root, and nowhere else", () => {
    const root = join(tmp, "work");
    const app = join(root, "apps", "web");
    const put = (dir) => {
      mkdirSync(join(dir, "node_modules", ".bin"), { recursive: true });
      writeFileSync(join(dir, "node_modules", ".bin", "vite"), "");
    };
    mkdirSync(app, { recursive: true });
    expect(findBin("vite", app, root)).toBeNull();
    put(join(tmp)); // above the working copy: not the app's
    expect(findBin("vite", app, root)).toBeNull();
    put(root); // hoisted to the workspace root, as npm does
    expect(findBin("vite", app, root)).toBe(join(root, "node_modules", ".bin", "vite"));
    put(app); // the app's own wins
    expect(findBin("vite", app, root)).toBe(join(app, "node_modules", ".bin", "vite"));
    expect(findBin("vite", root, root)).toBe(join(root, "node_modules", ".bin", "vite"));
    expect(findBin("next", app, root, { platform: "win32", exists: (p) => p.endsWith("next.cmd") })).toBe(join(app, "node_modules", ".bin", "next.cmd"));
  });

  it("starts a Next or a Vite app with its own dev command on the given port", () => {
    expect(devCommand({ dependencies: { next: "14.2.35", react: "18.3.1" } }, 4100)).toEqual(["next", "dev", "-p", "4100"]);
    expect(devCommand({ devDependencies: { vite: "8.0.0" } }, 4100)).toEqual(expect.arrayContaining(["vite", "4100"]));
    // The address the check asks, not `localhost` (::1 only on a hosted runner).
    expect(devCommand({ devDependencies: { vite: "8.0.0" } }, 4100).join(" ")).toContain("--host 127.0.0.1");
    expect(() => devCommand({ name: "cra-app", dependencies: { "react-scripts": "5.0.1" } }, 4100)).toThrow(UsageError);
  });

  it("parses its arguments", () => {
    expect(parseArgs(["next-pages-react18"])).toMatchObject({ fixture: "next-pages-react18", mode: "plugin", headed: false });
    expect(() => parseArgs([])).toThrow(UsageError);
    expect(() => parseArgs(["a", "--mode", "nope"])).toThrow(UsageError);
  });
});
