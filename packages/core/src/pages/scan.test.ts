import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fakeCredentialUrl, fakePemHeader, fakeSecret } from "../../test-secrets.js";
import { describeScanFinding, expandDotenvValue, maskSecret, parseDotenv, readBuiltEnv, scanSnapshot } from "./scan.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("scanSnapshot", () => {
  it("finds nothing in an ordinary bundle", () => {
    const js = 'const n="Northwind Traders";fetch("/api/invoices").then(r=>r.json());const svg="http://www.w3.org/2000/svg";';
    expect(scanSnapshot([{ path: "app/assets/index.js", data: js }])).toEqual([]);
  });

  it("reports a credential with file, line and column, masked", () => {
    const key = fakeSecret("stripe-live", "a1B2c3D4e5f6");
    const js = `line one\nconst k="${key}";`;
    const found = scanSnapshot([{ path: "app/assets/index.js", data: Buffer.from(js) }]);
    expect(found).toEqual([{ file: "app/assets/index.js", line: 2, column: 10, what: "Stripe API key", masked: `${key.slice(0, 4)}…` }]);
    expect(describeScanFinding(found[0]!)).toBe(`app/assets/index.js:2:10: Stripe API key (${key.slice(0, 4)}…)`);
    expect(describeScanFinding(found[0]!)).not.toContain(key);
  });

  it("finds GitHub tokens, private keys and passwords in URLs", () => {
    const text = [fakeSecret("github-pat", "abcdef123456"), fakePemHeader(), fakeCredentialUrl("https", "dana", "hunter2", "example.test/x")].join("\n");
    expect(scanSnapshot([{ path: "a.txt", data: text }]).map((f) => [f.line, f.what])).toEqual([
      [1, "GitHub token"],
      [2, "private key header"],
      [3, "credentials in a URL"],
    ]);
  });

  it("finds every built env value wherever it appears", () => {
    const env = new Map([["VITE_MAPS_TOKEN", "maps-0123456789"]]);
    const js = 'a="maps-0123456789";b="x";c="maps-0123456789"';
    const found = scanSnapshot([{ path: "app/assets/index.js", data: js }], env);
    expect(found.map((f) => [f.column, f.what, f.masked])).toEqual([
      [4, "built env value VITE_MAPS_TOKEN", "maps…"],
      [30, "built env value VITE_MAPS_TOKEN", "maps…"],
    ]);
  });

  it("skips binary assets", () => {
    expect(scanSnapshot([{ path: "app/logo.png", data: fakeSecret("stripe-live") }])).toEqual([]);
  });
});

describe("built env", () => {
  it("parses dotenv lines", () => {
    expect(parseDotenv("# c\nVITE_A=one two # note\nexport VITE_B=\"quoted # kept\"\nbad line\nVITE_C='x'")).toEqual({
      VITE_A: "one two",
      VITE_B: "quoted # kept",
      VITE_C: "x",
    });
  });

  it("reads VITE_* and NEXT_PUBLIC_* from env files and the process, skipping values that identify nothing", () => {
    const root = mkdtempSync(path.join(tmpdir(), "inspa-scan-"));
    dirs.push(root);
    writeFileSync(path.join(root, ".env"), "VITE_API_URL=https://api.ledgerly.test\nVITE_DEBUG=true\nSECRET_SERVER_ONLY=server-only-value\n");
    writeFileSync(path.join(root, ".env.local"), "VITE_API_URL=https://local.ledgerly.test\nNEXT_PUBLIC_PORT=3000\n");
    const env = readBuiltEnv(root, { NEXT_PUBLIC_SITE_KEY: "site-key-value-1", HOME: "/home/someone", VITE_SHORT: "abc" });
    expect(Object.fromEntries(env)).toEqual({
      VITE_API_URL: ["https://api.ledgerly.test", "https://local.ledgerly.test"],
      NEXT_PUBLIC_SITE_KEY: ["site-key-value-1"],
    });
  });

  it("looks for every env file's value, so the one Vite builds is found whichever file it is in", () => {
    // Vite: .env < .env.local < .env.production < .env.production.local, so a production build inlines prodvalue.
    const root = mkdtempSync(path.join(tmpdir(), "inspa-scan-"));
    dirs.push(root);
    writeFileSync(path.join(root, ".env.local"), "VITE_PROBE=localvalue12345\n");
    writeFileSync(path.join(root, ".env.production"), "VITE_PROBE=prodvalue12345\n");
    const env = readBuiltEnv(root, {});
    expect(env.get("VITE_PROBE")).toEqual(["localvalue12345", "prodvalue12345"]);
    const html = '<meta name="probe" content="prodvalue12345">';
    expect(scanSnapshot([{ path: "app/index.html", data: html }], env).map(describeScanFinding)).toEqual([
      "app/index.html:1:29: built env value VITE_PROBE (prod…)",
    ]);
  });

  it("expands references, so a server-only secret a VITE_ key refers to is found", () => {
    const root = mkdtempSync(path.join(tmpdir(), "inspa-scan-"));
    dirs.push(root);
    writeFileSync(path.join(root, ".env"), "SERVER_SECRET=expandedsecret99\nVITE_PROBE=$SERVER_SECRET\nVITE_URL=${API_HOST:-https://api.ledgerly.test}/v1\n");
    writeFileSync(path.join(root, ".env.production.local"), "VITE_BRACED=pre-${SERVER_SECRET}\n");
    const env = readBuiltEnv(root, { API_HOST: "https://staging.ledgerly.test" });
    expect(env.get("VITE_PROBE")).toEqual(["$SERVER_SECRET", "expandedsecret99"]);
    expect(env.get("VITE_BRACED")).toEqual(["pre-${SERVER_SECRET}", "pre-expandedsecret99"]);
    // The snapshot build has a bare env (the default); the designer's shell may set API_HOST.
    expect(env.get("VITE_URL")).toEqual(["${API_HOST:-https://api.ledgerly.test}/v1", "https://api.ledgerly.test/v1", "https://staging.ledgerly.test/v1"]);
    expect(env.has("SERVER_SECRET")).toBe(false);
    const found = scanSnapshot([{ path: "app/index.html", data: '<meta content="expandedsecret99">' }], env);
    expect(found.map((f) => f.what)).toEqual(["built env value VITE_PROBE"]);
  });

  it("expands as dotenv-expand does", () => {
    const lookup = { A: "alpha-value", EMPTY: "", LOOP: "$LOOP" };
    expect(expandDotenvValue("x-$A-${A}", lookup)).toBe("x-alpha-value-alpha-value");
    expect(expandDotenvValue("${MISSING:-fallback}|${MISSING-dash}|${EMPTY:-empty}", lookup)).toBe("fallback|dash|empty");
    expect(expandDotenvValue("${A:+set}|${MISSING:+set}", lookup)).toBe("set|");
    expect(expandDotenvValue("price \\$A", lookup)).toBe("price $A");
    expect(expandDotenvValue("$LOOP", lookup)).toBe("");
  });

  it("masks short values entirely", () => {
    expect(maskSecret("abc")).toBe("…");
  });
});
