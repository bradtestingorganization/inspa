import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { KIT_DIR_ENV, SHIPPED_KIT_DIR, bundledKitDir, isKitDir, kitEnv } from "./kit-dir.js";
import { startProxy } from "./proxy/index.js";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const KIT = path.resolve(CLI, "..", "kit");

const tmp = mkdtempSync(path.join(tmpdir(), "inspa-kit-dir-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** A folder holding `files` (empty files). */
function folder(name: string, files: string[]): string {
  const dir = path.join(tmp, name);
  mkdirSync(dir, { recursive: true });
  for (const f of files) writeFileSync(path.join(dir, f), "");
  return dir;
}

describe("bundledKitDir (#713)", () => {
  it("is @inspa/kit as the CLI resolves it in the workspace", () => {
    expect(bundledKitDir()).toBe(KIT);
    expect(isKitDir(bundledKitDir())).toBe(true);
  });

  it("is the CLI's shipped copy when no @inspa/kit is installed (a packaged inspa)", () => {
    const shipped = folder("shipped", ["wireframe.js", "wireframe.css"]);
    expect(bundledKitDir({ workspaceKit: () => undefined, shippedDir: shipped })).toBe(shipped);
  });

  it("skips a folder without both kit files, and is undefined when there is no kit at all", () => {
    const half = folder("half", ["wireframe.js"]);
    const shipped = folder("shipped-2", ["wireframe.js", "wireframe.css"]);
    expect(bundledKitDir({ workspaceKit: () => half, shippedDir: shipped })).toBe(shipped);
    expect(bundledKitDir({ workspaceKit: () => undefined, shippedDir: half })).toBeUndefined();
  });
});

describe("kitEnv (#713)", () => {
  it("names the kit's folder in INSPA_KIT_DIR", () => {
    expect(kitEnv({})).toEqual({ [KIT_DIR_ENV]: KIT });
  });

  it("keeps an INSPA_KIT_DIR the user set, and adds nothing when inspa has no kit", () => {
    expect(kitEnv({ [KIT_DIR_ENV]: "/their/kit" })).toEqual({});
    expect(kitEnv({}, { workspaceKit: () => undefined, shippedDir: path.join(tmp, "none") })).toEqual({});
  });
});

// The packaged build: `npm run build` copies the kit into dist/kit (scripts/copy-kit.mjs), and the `inspa` package
// (what the desktop app's bundle installs, apps/desktop/scripts/bundle-runtime.mjs) ships it.
describe.runIf(existsSync(path.join(CLI, "dist", "index.js")))("the CLI's build ships the kit (#713)", () => {
  it("has the kit's wireframe.js and wireframe.css in dist/kit, the same as packages/kit's", () => {
    expect(SHIPPED_KIT_DIR).toBe(path.join(CLI, "dist", "kit"));
    for (const f of ["wireframe.js", "wireframe.css"]) {
      expect(readFileSync(path.join(SHIPPED_KIT_DIR, f), "utf8")).toBe(readFileSync(path.join(KIT, f), "utf8"));
    }
  });

  it("packs dist/kit into the inspa package", () => {
    const npm = process.platform === "win32" ? "npm.cmd" : "npm";
    const r = spawnSync(npm, ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: CLI, encoding: "utf8", shell: process.platform === "win32" });
    expect(r.status, r.stderr).toBe(0);
    const files = (JSON.parse(r.stdout) as { files: { path: string }[] }[])[0]!.files.map((f) => f.path);
    expect(files).toContain("dist/kit/wireframe.js");
    expect(files).toContain("dist/kit/wireframe.css");
  });
});

// Drafts under the zero-config proxy (no plugin in the app): every `/__inspa/` URL is the proxy's own (`proxy/prototype.ts`).
describe("the zero-config proxy and drafts (#713)", () => {
  it("answers a draft's page itself, with a 404, and never passes it to the app", async () => {
    const reached: string[] = [];
    const app = createServer((req, res) => {
      reached.push(req.url ?? "");
      res.end("app");
    });
    await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
    const proxy = await startProxy({ target: `http://127.0.0.1:${(app.address() as AddressInfo).port}`, root: tmp });
    try {
      const res = await fetch(`${proxy.url}/__inspa/proto/signup`);
      expect(res.status).toBe(404);
      expect(await res.text()).toContain("There is no such prototype screen.");
      // It may read the app's own page to build a screen from, never the draft's address.
      expect(reached.filter((u) => u.startsWith("/__inspa"))).toEqual([]);
    } finally {
      await proxy.close();
      await new Promise((resolve) => app.close(resolve));
    }
  });
});
