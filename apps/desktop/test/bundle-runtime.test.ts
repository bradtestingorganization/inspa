// The desktop runtime bundler (#1468): checksum, atomic output, the agent-executable guard, pruning, the Mach-O
// inventory and the lock bump. No network: a local file server serves a small stand-in for Node's tarball.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error: a plain .mjs script, no declarations
import * as bundle from "../scripts/bundle-runtime.mjs";
// @ts-expect-error: a plain .mjs script, no declarations
import * as update from "../scripts/update-runtime.mjs";

const SCRIPT = fileURLToPath(new URL("../scripts/bundle-runtime.mjs", import.meta.url));
const UPDATE = fileURLToPath(new URL("../scripts/update-runtime.mjs", import.meta.url));
const VERSION = "99.1.2";
const NAME = `node-v${VERSION}-darwin-arm64`;
const EXTRA = "99.1.3";
const EXTRA_NAME = `node-v${EXTRA}-darwin-arm64`;
let extraTarball: Buffer;

let root: string;
let server: Server;
let base: string;
let tarball: Buffer;
let sha: string;
const routes = new Map<string, (res: import("node:http").ServerResponse) => void>();

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "inspa-bundle-test-"));
  // Node's layout, in miniature: bin/node, lib/node_modules/{npm,corepack} and files the bundle leaves out.
  const src = join(root, "src", NAME);
  for (const d of ["bin", "lib/node_modules/npm/bin", "lib/node_modules/corepack/dist", "include/node", "share/man"])
    mkdirSync(join(src, d), { recursive: true });
  writeFileSync(join(src, "bin", "node"), `#!/bin/sh\necho v${VERSION}\n`);
  chmodSync(join(src, "bin", "node"), 0o755);
  writeFileSync(join(src, "lib/node_modules/npm/bin/npm-cli.js"), "");
  writeFileSync(join(src, "lib/node_modules/npm/bin/npx-cli.js"), "");
  writeFileSync(join(src, "lib/node_modules/corepack/dist/corepack.js"), "");
  writeFileSync(join(src, "include/node/node.h"), "");
  writeFileSync(join(src, "LICENSE"), "MIT");
  const file = join(root, `${NAME}.tar.xz`);
  const r = spawnSync("tar", ["-cJf", file, "-C", join(root, "src"), NAME]);
  expect(r.status).toBe(0);
  tarball = readFileSync(file);
  sha = createHash("sha256").update(tarball).digest("hex");

  routes.set(`/v${VERSION}/${NAME}.tar.xz`, (res) => res.end(tarball));
  // The same layout with one more executable inside npm's folder (a Mach-O: this Mac's /bin/sh), under version EXTRA.
  if (process.platform === "darwin") {
    const extraSrc = join(root, "src-extra", EXTRA_NAME);
    cpSync(join(root, "src", NAME), extraSrc, { recursive: true });
    writeFileSync(join(extraSrc, "lib/node_modules/npm/bin/helper"), readFileSync("/bin/sh"));
    const extraFile = join(root, `${EXTRA_NAME}.tar.xz`);
    expect(spawnSync("tar", ["-cJf", extraFile, "-C", join(root, "src-extra"), EXTRA_NAME]).status).toBe(0);
    extraTarball = readFileSync(extraFile);
    routes.set(`/v${EXTRA}/${EXTRA_NAME}.tar.xz`, (res) => res.end(extraTarball));
  }
  // Sends a little, then never finishes: for Ctrl-C in the middle of a download.
  routes.set(`/stall/v${VERSION}/${NAME}.tar.xz`, (res) => {
    res.writeHead(200, { "content-length": String(tarball.length) });
    res.write(tarball.subarray(0, 64));
  });
  // Sends half the file, then cuts the connection.
  routes.set(`/cut/v${VERSION}/${NAME}.tar.xz`, (res) => {
    res.writeHead(200, { "content-length": String(tarball.length) });
    res.write(tarball.subarray(0, tarball.length >> 1), () => res.destroy());
  });
  server = createServer((req, res) => {
    const h = routes.get(req.url ?? "");
    if (h) h(res);
    else {
      res.statusCode = 404;
      res.end();
    }
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((ok) => server.close(ok));
  rmSync(root, { recursive: true, force: true });
});

function lockWith(sum: string, version = VERSION): string {
  const file = join(mkdtempSync(join(root, "lock-")), "runtime.lock.json");
  writeFileSync(file, JSON.stringify({ node: { version, sha256: { "aarch64-apple-darwin": sum } } }));
  return file;
}

/** Runs the script as a child (the server is in this process, so not spawnSync). The first of a repeated flag wins. */
function bundleRun(args: string[]): Promise<{ code: number | null; out: string }> {
  return new Promise((ok) => {
    const child = spawn(process.execPath, [SCRIPT, ...args, "--target", "aarch64-apple-darwin", "--runtime-only", "--no-check"], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => ok({ code, out }));
  });
}

describe("bundle-runtime.mjs", () => {
  it("writes Node's own layout with sh shims when the checksum matches", async () => {
    const out = join(root, "ok");
    const r = await bundleRun(["--out", out, "--lock", lockWith(sha), "--dist-url", base]);
    expect(r.out).toContain("SHA-256 ok");
    expect(r.code).toBe(0);
    const rt = join(out, "runtime");
    for (const f of [
      "bin/node",
      "bin/npm",
      "bin/npx",
      "bin/corepack",
      "lib/node_modules/npm/bin/npm-cli.js",
      "lib/node_modules/corepack/dist/corepack.js",
      "LICENSE",
    ]) {
      expect(existsSync(join(rt, f)), f).toBe(true);
    }
    expect(existsSync(join(rt, "include"))).toBe(false);
    expect(existsSync(join(rt, "share"))).toBe(false);
    const shim = readFileSync(join(rt, "bin", "npm"), "utf8");
    expect(shim).toContain('exec "$d/node" "$d/../lib/node_modules/npm/bin/npm-cli.js" "$@"');
    expect(
      spawnSync(join(rt, "bin", "node"))
        .stdout.toString()
        .trim(),
    ).toBe(`v${VERSION}`);
    // No Mach-O in the stand-in; the inventory exists and is empty.
    expect(readFileSync(join(out, "macho.txt"), "utf8")).toBe("");
    expect(readdirSync(out).filter((f) => f.endsWith(".partial"))).toEqual([]);
    expect(r.out).toMatch(/resources\/runtime\s+\d/);
  });

  it("a wrong checksum exits non-zero and writes nothing", async () => {
    const out = join(root, "bad-sum");
    const r = await bundleRun(["--out", out, "--lock", lockWith("0".repeat(64)), "--dist-url", base]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("checksum mismatch");
    expect(readdirSync(out)).toEqual([]);
  });

  it("a failed download (404) exits non-zero and writes nothing", async () => {
    const out = join(root, "404");
    const r = await bundleRun(["--out", out, "--lock", lockWith(sha), "--dist-url", `${base}/missing`]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("404");
    expect(readdirSync(out)).toEqual([]);
  });

  it("a cut connection exits non-zero and leaves the previous output as it was", async () => {
    const out = join(root, "cut");
    mkdirSync(join(out, "runtime", "bin"), { recursive: true });
    writeFileSync(join(out, "runtime", "bin", "node"), "previous");
    writeFileSync(join(out, "macho.txt"), "runtime/bin/node\n");
    const r = await bundleRun(["--out", out, "--lock", lockWith(sha), "--dist-url", `${base}/cut`]);
    expect(r.code).not.toBe(0);
    expect(readFileSync(join(out, "runtime", "bin", "node"), "utf8")).toBe("previous");
    expect(readFileSync(join(out, "macho.txt"), "utf8")).toBe("runtime/bin/node\n");
    expect(readdirSync(out).filter((f) => f.endsWith(".partial"))).toEqual([]);
  });

  it("over the size budget exits non-zero and writes nothing", async () => {
    const out = join(root, "budget");
    const r = await bundleRun(["--out", out, "--lock", lockWith(sha), "--dist-url", base, "--budget-mb", "-1"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("over the -1 MiB budget");
    expect(readdirSync(out)).toEqual([]);
  });

  it("refuses plain http except on loopback, and unknown targets", async () => {
    expect(() => bundle.checkDistUrl("http://nodejs.org/dist")).toThrow(/use https/);
    expect(() => bundle.checkDistUrl("https://nodejs.org/dist")).not.toThrow();
    expect(() => bundle.checkDistUrl("http://127.0.0.1:9/dist")).not.toThrow();
    const r = await bundleRun(["--target", "riscv64gc-unknown-linux-gnu", "--out", join(root, "unknown"), "--lock", lockWith(sha), "--dist-url", base]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("unsupported target");
  });

  it("packs every workspace package the app depends on at runtime, each after its own workspace dependencies", () => {
    // A workspace dependency left out is looked up on the npm registry and fails the install (E404 on
    // @inspa/data, #1530's bundle job).
    const product = fileURLToPath(new URL("../../..", import.meta.url));
    const listed: [string, string][] = bundle.APP_PACKAGES;
    const dirOf = new Map(listed);
    const workspace = new Map<string, string>();
    for (const d of readdirSync(join(product, "packages"))) {
      const f = join(product, "packages", d, "package.json");
      if (existsSync(f)) workspace.set(JSON.parse(readFileSync(f, "utf8")).name, `packages/${d}`);
    }
    for (const [i, [name, dir]] of listed.entries()) {
      expect(workspace.get(name), name).toBe(dir);
      const deps = Object.keys(JSON.parse(readFileSync(join(product, dir, "package.json"), "utf8")).dependencies ?? {});
      for (const dep of deps.filter((n) => workspace.has(n))) {
        expect(dirOf.has(dep), `${name} depends on ${dep}, which is not packed`).toBe(true);
        expect(
          listed.findIndex(([n]) => n === dep),
          `${dep} is built before ${name}`,
        ).toBeLessThan(i);
      }
    }
  });

  it("knows the agent executable packages, and not the SDKs", () => {
    for (const n of [
      "@anthropic-ai/claude-agent-sdk-darwin-arm64",
      "@anthropic-ai/claude-agent-sdk-linux-x64-musl",
      "@openai/codex-darwin-arm64",
      "@openai/codex-darwin-x64",
    ]) {
      expect(bundle.isAgentExecutablePackage(n), n).toBe(true);
    }
    for (const n of ["@anthropic-ai/claude-agent-sdk", "@openai/codex-sdk", "@openai/codex", "@anthropic-ai/sdk"])
      expect(bundle.isAgentExecutablePackage(n), n).toBe(false);
  });

  it("finds nested packages, prunes maps and declarations, and finds Mach-O by `file`", () => {
    const nm = join(root, "tree", "node_modules");
    mkdirSync(join(nm, "a", "node_modules", "@openai", "codex-darwin-arm64"), { recursive: true });
    mkdirSync(join(nm, "@scope", "b"), { recursive: true });
    writeFileSync(join(nm, "a", "index.js"), "x");
    writeFileSync(join(nm, "a", "index.js.map"), "x");
    writeFileSync(join(nm, "a", "index.d.ts"), "x");
    writeFileSync(join(nm, "@scope", "b", "x.d.mts"), "x");
    // A real Mach-O: this machine's own /bin/sh copied in (macOS only), and a Java class file's magic, which is not.
    const names = bundle.listPackages(nm).map((p: { name: string }) => p.name);
    expect(names).toEqual(expect.arrayContaining(["a", "@openai/codex-darwin-arm64", "@scope/b"]));
    expect(names.filter(bundle.isAgentExecutablePackage)).toEqual(["@openai/codex-darwin-arm64"]);
    expect(bundle.prune(join(root, "tree"))).toBeGreaterThan(0);
    expect(existsSync(join(nm, "a", "index.js"))).toBe(true);
    expect(existsSync(join(nm, "a", "index.js.map"))).toBe(false);
    expect(existsSync(join(nm, "a", "index.d.ts"))).toBe(false);
    expect(existsSync(join(nm, "@scope", "b", "x.d.mts"))).toBe(false);
    writeFileSync(join(nm, "a", "Klass.class"), Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 52]));
    if (process.platform === "darwin") {
      writeFileSync(join(nm, "a", "tool"), readFileSync("/bin/sh"));
      expect(bundle.machOFiles(join(root, "tree"))).toEqual(["node_modules/a/tool"]);
    } else {
      expect(bundle.machOFiles(join(root, "tree"))).toEqual([]);
    }
  });
});

describe("bundle-runtime.mjs, the Windows target", () => {
  const WIN = `node-v${VERSION}-win-x64`;
  // bsdtar writes a .zip with -a; on Windows that is System32's tar.exe (Git's tar, earlier on PATH, cannot).
  const tar = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";

  /** A PE file in miniature: "MZ", the header's offset at 0x3c, and "PE\0\0" there. */
  function tinyPE(): Buffer {
    const b = Buffer.alloc(128);
    b.write("MZ", 0, "latin1");
    b.writeUInt32LE(64, 60);
    b.write("PE\0\0", 64, "latin1");
    return b;
  }

  it("writes Node's Windows layout from the .zip, with Node's own .cmd shims and the PE inventory", async () => {
    const src = join(root, "src-win", WIN);
    for (const d of ["node_modules/npm/bin", "node_modules/corepack/dist"]) mkdirSync(join(src, d), { recursive: true });
    writeFileSync(join(src, "node.exe"), tinyPE());
    for (const f of ["npm.cmd", "npx.cmd", "corepack.cmd", "nodevars.bat", "LICENSE"]) writeFileSync(join(src, f), "@echo off\r\n");
    writeFileSync(join(src, "node_modules/npm/bin/npm-cli.js"), "");
    writeFileSync(join(src, "node_modules/corepack/dist/corepack.js"), "");
    const file = join(root, `${WIN}.zip`);
    expect(spawnSync(tar, ["-a", "-cf", file, "-C", join(root, "src-win"), WIN]).status).toBe(0);
    const zip = readFileSync(file);
    routes.set(`/v${VERSION}/${WIN}.zip`, (res) => res.end(zip));
    const lock = join(mkdtempSync(join(root, "lock-")), "runtime.lock.json");
    writeFileSync(lock, JSON.stringify({ node: { version: VERSION, sha256: { "x86_64-pc-windows-msvc": createHash("sha256").update(zip).digest("hex") } } }));
    const out = join(root, "win-ok");
    const r = await bundleRun(["--target", "x86_64-pc-windows-msvc", "--out", out, "--lock", lock, "--dist-url", base]);
    expect(r.out).toContain("SHA-256 ok");
    expect(r.code).toBe(0);
    const rt = join(out, "runtime");
    for (const f of [
      "node.exe",
      "npm.cmd",
      "npx.cmd",
      "corepack.cmd",
      "node_modules/npm/bin/npm-cli.js",
      "node_modules/corepack/dist/corepack.js",
      "LICENSE",
    ]) {
      expect(existsSync(join(rt, f)), f).toBe(true);
    }
    expect(existsSync(join(rt, "nodevars.bat"))).toBe(false);
    expect(existsSync(join(rt, "bin"))).toBe(false);
    expect(readFileSync(join(out, "pe.txt"), "utf8")).toBe("runtime/node.exe\n");
    expect(existsSync(join(out, "macho.txt"))).toBe(false);
    expect(readdirSync(out).filter((f) => f.endsWith(".partial"))).toEqual([]);
  });

  it("finds PE files by their headers, not their names", () => {
    const dir = mkdtempSync(join(root, "pe-"));
    mkdirSync(join(dir, "a"));
    writeFileSync(join(dir, "a", "addon.node"), tinyPE());
    writeFileSync(join(dir, "a", "notes.exe"), "MZ but only text, far too short to be a program");
    writeFileSync(join(dir, "a", "index.js"), "x");
    expect(bundle.peFiles(dir)).toEqual(["a/addon.node"]);
    expect(bundle.defaultTarget("win32", "x64")).toBe("x86_64-pc-windows-msvc");
    expect(bundle.defaultTarget("darwin", "arm64")).toBe("aarch64-apple-darwin");
    expect(bundle.inventoryOf(bundle.TARGETS["x86_64-pc-windows-msvc"]).file).toBe("pe.txt");
    expect(bundle.inventoryOf(bundle.TARGETS["aarch64-apple-darwin"]).file).toBe("macho.txt");
  });
});

describe("bundle-runtime.mjs, QA of #1656", () => {
  it("rejects a budget that is not a number instead of switching it off", async () => {
    expect(() => bundle.budgetOf("abc")).toThrow(/needs a number/);
    expect(bundle.budgetOf("280")).toBe(280);
    const r = await bundleRun(["--out", join(root, "nan"), "--lock", lockWith(sha), "--dist-url", base, "--budget-mb", "abc"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("--budget-mb needs a number");
  });

  it("refuses a lock whose version is not x.y.z", async () => {
    const r = await bundleRun(["--out", join(root, "badver"), "--lock", lockWith(sha, "24.0.0/../../x"), "--dist-url", base]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("no valid Node version");
  });

  it.skipIf(process.platform !== "darwin")("fails on any Mach-O but runtime/bin/node, whatever package it came in", async () => {
    const out = join(root, "extra-macho");
    const sum = createHash("sha256").update(extraTarball).digest("hex");
    const r = await bundleRun(["--out", out, "--lock", lockWith(sum, EXTRA), "--dist-url", base]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("runtime/lib/node_modules/npm/bin/helper");
    expect(readdirSync(out)).toEqual([]);
  });

  it("removes the temporary folders an earlier, killed run left, and only those", () => {
    const dir = mkdtempSync(join(root, "tmp-"));
    // A pid that is not running: one past the highest a short-lived child just had is not guaranteed, so use a child that exited.
    const dead = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout;
    for (const n of [`inspa-runtime-${dead}-abc`, `inspa-bundle-check-${dead}-x`, `inspa-runtime-${process.ppid}-live`, "inspa-runtime-notapid", "other"])
      mkdirSync(join(dir, n));
    expect(bundle.cleanStaleTemp(dir).sort()).toEqual([`inspa-bundle-check-${dead}-x`, `inspa-runtime-${dead}-abc`]);
    expect(readdirSync(dir).sort()).toEqual(["other", `inspa-runtime-${process.ppid}-live`, "inspa-runtime-notapid"].sort());
  });

  it("Ctrl-C during the download leaves no partial output and no temporary folder", async () => {
    const out = join(root, "sigint");
    const child = spawn(
      process.execPath,
      [SCRIPT, "--out", out, "--lock", lockWith(sha), "--dist-url", `${base}/stall`, "--target", "aarch64-apple-darwin", "--runtime-only", "--no-check"],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let text = "";
    child.stdout.on("data", (d) => (text += d));
    child.stderr.on("data", (d) => (text += d));
    for (let i = 0; i < 200 && !text.includes("downloading"); i++) await new Promise((r) => setTimeout(r, 25));
    await new Promise((r) => setTimeout(r, 200));
    const work = readdirSync(tmpdir()).filter((n) => n.startsWith(`inspa-runtime-${child.pid}-`));
    expect(work).toHaveLength(1);
    child.kill("SIGINT");
    const code = await new Promise((ok) => child.on("close", ok));
    expect(code).toBe(130);
    expect(text).toContain("partial output removed");
    expect(existsSync(join(tmpdir(), work[0]!))).toBe(false);
    expect(readdirSync(out)).toEqual([]);
  });
});

describe("update-runtime.mjs", () => {
  it("reads SHASUMS256.txt and writes every target's sum", () => {
    const sums = update.parseShasums(
      [
        "a".repeat(64) + "  node-v24.9.0-darwin-arm64.tar.xz",
        "b".repeat(64) + "  node-v24.9.0-darwin-x64.tar.xz",
        "c".repeat(64) + "  node-v24.9.0-win-x64.zip",
        "junk",
      ].join("\n"),
    );
    expect(sums["node-v24.9.0-win-x64.zip"]).toBe("c".repeat(64));
    const lock = update.nextLock({ node: { version: "24.1.0", note: "see https://nodejs.org/dist/v24.1.0/SHASUMS256.txt", sha256: {} } }, "24.9.0", sums);
    expect(lock.node.version).toBe("24.9.0");
    expect(lock.node.note).toContain("v24.9.0");
    expect(lock.node.sha256["aarch64-apple-darwin"]).toBe("a".repeat(64));
    expect(lock.node.sha256["x86_64-apple-darwin"]).toBe("b".repeat(64));
    expect(lock.node.sha256["x86_64-pc-windows-msvc"]).toBe("c".repeat(64));
    expect(update.tarballName("24.9.0", bundle.TARGETS["x86_64-pc-windows-msvc"])).toBe("node-v24.9.0-win-x64.zip");
    expect(() => update.nextLock({ node: { version: "24.1.0" } }, "24.9.0", {})).toThrow(/has no node-v24.9.0-darwin/);
  });

  it("never takes a version that is not x.y.z, from index.json or the command line, or a file name with a folder in it", async () => {
    const hostile = [
      { version: "v24.99.0/../../../tmp/x;$(id)", lts: "Krypton" },
      { version: "v24.3.0", lts: "Krypton" },
    ];
    expect(update.newestOf(hostile, "24")).toBe("24.3.0");
    expect(() => update.newestOf(hostile, "24/..")).toThrow(/not a major/);
    const sums = update.parseShasums(
      [
        "a".repeat(64) + "  ../../evil.tar.xz",
        "b".repeat(64) + "  dir/node-v24.3.0-darwin-arm64.tar.xz",
        "c".repeat(64) + "  node-v24.3.0-darwin-x64.tar.xz",
      ].join("\n"),
    );
    expect(Object.keys(sums)).toEqual(["node-v24.3.0-darwin-x64.tar.xz"]);
    expect(() => update.tarballName("24.3.0/../x", bundle.TARGETS["aarch64-apple-darwin"])).toThrow(/not a Node version/);
    expect(() => update.nextLock({ node: { version: "24.1.0" } }, "24.1.0;rm", {})).toThrow(/not a Node version/);
    const lock = lockWith(sha, "24.5.0");
    const r = spawnSync(process.execPath, [UPDATE, "24.99.0/../../x", "--lock", lock, "--no-download", "--dry-run", "--dist-url", base], { encoding: "utf8" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("not a Node version");
  });

  it("refuses to go down from the pinned version unless --allow-downgrade", async () => {
    routes.set("/v24.4.0/SHASUMS256.txt", (res) =>
      res.end(
        [
          "d".repeat(64) + "  node-v24.4.0-darwin-arm64.tar.xz",
          "e".repeat(64) + "  node-v24.4.0-darwin-x64.tar.xz",
          "f".repeat(64) + "  node-v24.4.0-win-x64.zip",
        ].join("\n"),
      ),
    );
    const lock = lockWith(sha, "24.5.0");
    const run = (...extra: string[]) =>
      new Promise<{ code: number | null; out: string }>((ok) => {
        const c = spawn(process.execPath, [UPDATE, "24.4.0", "--lock", lock, "--no-download", "--dry-run", "--dist-url", base, ...extra], {
          stdio: ["ignore", "pipe", "pipe"],
        });
        let out = "";
        c.stdout.on("data", (d) => (out += d));
        c.stderr.on("data", (d) => (out += d));
        c.on("close", (code) => ok({ code, out }));
      });
    const refused = await run();
    expect(refused.code).not.toBe(0);
    expect(refused.out).toContain("refusing to go down from Node 24.5.0 to 24.4.0");
    const allowed = await run("--allow-downgrade");
    expect(allowed.out).toContain("Node 24.5.0 -> 24.4.0");
    expect(allowed.code).toBe(0);
    expect(update.compareVersions("24.10.0", "24.9.9")).toBe(1);
    expect(update.compareVersions("22.1.0", "24.0.0")).toBe(-1);
  });

  it("picks the newest LTS of a major from index.json", () => {
    const index = [
      { version: "v25.1.0", lts: false },
      { version: "v24.3.0", lts: "Krypton" },
      { version: "v24.2.0", lts: "Krypton" },
    ];
    expect(update.newestOf(index, "24")).toBe("24.3.0");
    expect(() => update.newestOf(index, "25")).toThrow(/no LTS release/);
  });

  it("the pinned lock has a well-formed sum for every target the bundler knows", () => {
    const lock = JSON.parse(readFileSync(fileURLToPath(new URL("../runtime.lock.json", import.meta.url)), "utf8"));
    expect(lock.node.version).toMatch(/^24\.\d+\.\d+$/);
    for (const t of Object.keys(bundle.TARGETS)) expect(lock.node.sha256[t], t).toMatch(/^[0-9a-f]{64}$/);
  });
});
