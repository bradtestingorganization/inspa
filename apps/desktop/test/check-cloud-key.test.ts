// The release's Cloud bundle key check (#1541): with the Actions variable set, the built UI must carry an importable
// P-256 key; without it, the run only notes that Cloud is off. Every key here is generated at run time (CLAUDE.md).
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error: a plain .mjs script, no declarations
import * as c from "../scripts/check-cloud-key.mjs";

const SCRIPT = fileURLToPath(new URL("../scripts/check-cloud-key.mjs", import.meta.url));

async function publicKey(params: EcKeyGenParams | RsaHashedKeyGenParams = { name: "ECDSA", namedCurve: "P-256" }): Promise<string> {
  const pair = (await crypto.subtle.generateKey(params, true, ["sign", "verify"])) as CryptoKeyPair;
  return Buffer.from(await crypto.subtle.exportKey("spki", pair.publicKey)).toString("base64");
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cloud-key-"));
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "index.html"), "<!doctype html><script type=module src=/assets/index.js></script>");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A built UI as Vite writes it: the key inlined as a string literal in one chunk, or no key at all. */
const built = (key: string | null) => writeFileSync(join(dir, "assets", "index.js"), `const K=${key === null ? "void 0" : JSON.stringify(key)};export{K};`);

describe("Cloud bundle key check", () => {
  it("with the variable unset or blank: passes with a notice that Cloud is off, and a job-summary line", async () => {
    built(null);
    for (const value of [undefined, "", "  \n"]) {
      const r = await c.check({ dir, value });
      expect(r.ok).toBe(true);
      expect(r.lines).toEqual([expect.stringMatching(/^::notice::No VITE_INSPA_CLOUD_PUBLIC_KEY variable: Cloud is off in this release/)]);
      expect(r.summary).toMatch(/Cloud skipped/);
    }
  });

  it("with the variable set and the key in the build: passes and names the files", async () => {
    const key = await publicKey();
    built(key);
    const r = await c.check({ dir, value: `${key}\n` });
    expect(r).toMatchObject({ ok: true, lines: ["Cloud bundle key built in: assets/index.js"] });
    expect(r.lines.join("\n")).not.toContain(key);
  });

  it("with the variable set but the build keyless (or built with another key): fails with a clear error", async () => {
    const key = await publicKey();
    for (const other of [null, await publicKey()]) {
      built(other);
      const r = await c.check({ dir, value: key });
      expect(r.ok).toBe(false);
      expect(r.lines).toEqual([expect.stringMatching(/^::error::VITE_INSPA_CLOUD_PUBLIC_KEY is set but the key is not in the built app/)]);
    }
  });

  it("finds a value with a line break as the bundle's string literal writes it", async () => {
    const key = await publicKey();
    const wrapped = `${key.slice(0, 64)}\n${key.slice(64)}`;
    built(wrapped);
    expect((await c.check({ dir, value: wrapped })).ok).toBe(true);
  });

  it("rejects a value the editor could not import: PEM text, not base64, another key type", async () => {
    const key = await publicKey();
    const armour = (word: string) => `${"-".repeat(5)}${word} PUBLIC KEY${"-".repeat(5)}`;
    const pem = `${armour("BEGIN")}\n${key}\n${armour("END")}`;
    const rsa = await publicKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" });
    const p384 = await publicKey({ name: "ECDSA", namedCurve: "P-384" });
    for (const value of [pem, "not a key!", rsa, p384]) {
      built(value);
      const r = await c.check({ dir, value });
      expect(r.ok, value.slice(0, 20)).toBe(false);
      expect(r.lines[0]).toMatch(/^::error::VITE_INSPA_CLOUD_PUBLIC_KEY is set but is not a base64 SPKI ECDSA P-256 public key/);
    }
  });

  it("runs as the workflow step does: exit codes and the step summary", async () => {
    const key = await publicKey();
    const summary = join(dir, "summary.md");
    const run = (value: string | undefined) => {
      const env: NodeJS.ProcessEnv = { ...process.env, GITHUB_STEP_SUMMARY: summary };
      delete env.VITE_INSPA_CLOUD_PUBLIC_KEY;
      if (value !== undefined) env.VITE_INSPA_CLOUD_PUBLIC_KEY = value;
      return spawnSync(process.execPath, [SCRIPT, dir], { env, encoding: "utf8" });
    };
    built(key);
    expect(run(key).status).toBe(0);
    expect(run(undefined)).toMatchObject({ status: 0, stdout: expect.stringContaining("::notice::") });
    built(null);
    expect(run(key)).toMatchObject({ status: 1, stdout: expect.stringContaining("::error::") });
    expect(readFileSync(summary, "utf8")).toMatch(/Cloud on[^\n]*\nCloud skipped/);
    expect(spawnSync(process.execPath, [SCRIPT], { encoding: "utf8" }).status).toBe(2);
  });
});
