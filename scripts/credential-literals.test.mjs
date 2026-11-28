// Guard (#1578): no file under product/ (tests, fixtures, source, scripts, docs) holds a literal shaped like a real credential.
// What counts, and why, is in credential-literals.mjs. A test that needs such a value builds it at run time:
// `fakeSecret("stripe-live")`, `fakeCredentialUrl(...)`, `fakePrivateKey()` from the package's `test-secrets.ts`.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  allowlistProblems,
  applyAllowlist,
  describeFinding,
  isScanned,
  PATTERNS,
  scanText,
  scanTree,
  scannedFiles,
} from "./credential-literals.mjs";

const PRODUCT = join(dirname(fileURLToPath(import.meta.url)), "..");

// Literals that have to stay written down. Each entry: the file (relative to product/), the exact text the
// guard reports for it, and a reason. Prefer building the value at run time; an entry here is the last resort.
// An entry that no longer matches anything fails the guard, so the list cannot rot.
const ALLOW = [];

const join2 = (...parts) => parts.join("");
// Samples for the guard's own tests, assembled here so this file passes the scan it runs.
const SAMPLES = {
  "Stripe API key": join2("sk", "_live_", "abc123"),
  "Stripe webhook secret": join2("wh", "sec_", "abc123"),
  "GitHub token": join2("gh", "p_", "abc123"),
  "GitHub fine-grained token": join2("github", "_pat_", "11ABC"),
  "GitLab token": join2("gl", "pat-", "abcdefgh1234"),
  "Slack token": join2("xo", "xb-", "1234-abcd"),
  "Slack webhook URL": join2("https://hooks.slack", ".com/services/", "T000/B000/", "abcd1234efgh"),
  "AWS access key id": join2("AK", "IA", "ABCDEFGHIJKLMNOP"),
  "Anthropic API key": join2("sk", "-ant-", "api03"),
  "OpenAI-style API key": join2("sk", "-", "a1B2".repeat(6)),
  "Google API key": join2("AI", "za", "a1B2".repeat(6)),
  "npm token": join2("np", "m_", "a1B2".repeat(6)),
  "SendGrid key": join2("S", "G.", "a1B2".repeat(5), ".", "rest"),
  "JSON web token": join2("ey", "Jhbgciuyta", ".", "ey", "Jzdwiuytab", ".", "sig"),
  "API key header": join2("x-api", "-key: ", "a1B2c3D4e5"),
  "bearer token": join2("Bearer", " ", "a1B2".repeat(6)),
  "credentials in a URL": join2("https:", "//", "dana", ":", "hunter2", "@", "example.com/x.git"),
  "token in a URL": join2("https:", "//", "a1B2".repeat(5), "@", "example.com/x.git"),
  "private key header": join2("-".repeat(5), "BEGIN ", "RSA PRIVATE KEY", "-".repeat(5)),
};

describe("credential-shaped literals (#1578)", () => {
  it("finds none under product/", () => {
    const { rest, unused } = applyAllowlist(scanTree(PRODUCT), ALLOW);
    expect(
      rest.map(describeFinding),
      "Credential-shaped literals. In docs write a placeholder (<password>, ...); in code build the value at run time " +
        '(fakeSecret("stripe-live"), fakeCredentialUrl(...), fakePrivateKey() in the package\'s test-secrets.ts)',
    ).toEqual([]);
    expect(unused, "allowlist entries that match nothing any more: delete them").toEqual([]);
  });

  it("every allowlist entry names its file, its text and a reason", () => {
    expect(allowlistProblems(ALLOW)).toEqual([]);
  });

  it("reads tests, fixtures, source, scripts, docs and env examples, itself included", () => {
    const files = scannedFiles(PRODUCT);
    for (const f of ["scripts/credential-literals.test.mjs", "e2e/test-secrets.ts", "e2e/launcher-devserver.spec.ts", "packages/cli/src/http.ts", "SECURITY.md"]) expect(files).toContain(f);
    expect(files.some((f) => f.includes("/fixtures/"))).toBe(true);
    expect(files.some((f) => f.includes("node_modules/") || f.includes("/dist/"))).toBe(false);
    expect(files.some((f) => f.startsWith(".") && f.includes("/"))).toBe(false);
    expect(isScanned("packages/ui/src/App.test.tsx")).toBe(true);
    expect(isScanned("packages/ui/src/__fixtures__/logo.png")).toBe(false);
  });

  it("has a sample for every pattern, and each pattern catches its sample with the file and line", () => {
    expect(Object.keys(SAMPLES).sort()).toEqual(PATTERNS.map((p) => p.name).sort());
    for (const [name, sample] of Object.entries(SAMPLES)) {
      const found = scanText("a.test.ts", `const ok = 1;\nconst value = "${sample}";\n`);
      expect(found.map((f) => f.name), sample).toContain(name);
      const hit = found.find((f) => f.name === name);
      expect(hit).toMatchObject({ file: "a.test.ts", line: 2 });
      expect(describeFinding(hit)).toMatch(/^a\.test\.ts:2: /);
    }
  });

  it("leaves prose, prefix checks, run-time values and redacted output alone", () => {
    const fine = [
      join2("a test-mode key (", "sk", "_test_", "... or ", "rk", "_test_", "...)"),
      join2('key.startsWith("', "sk", "_live_", '")'),
      join2("/", "sk", "_live|", "pk", "_live|", "wh", "sec_", "(?!test)/"),
      "fetch(`https://${user}:${password}@${host}/repo.git`)",
      join2("mysql:", "//", "***:***", "@", "db.internal/x"),
      "authorization: `Bearer ${token}`",
      "http://127.0.0.1:5173/users/me@example.com",
      "git@github.com:acme/shop.git",
      join2("-".repeat(5), "BEGIN ", "CERTIFICATE", "-".repeat(5)),
    ];
    for (const line of fine) expect(scanText("a.test.ts", line).map(describeFinding), line).toEqual([]);
  });

  it("the allowlist covers exactly the text it names, and reports entries it no longer needs", () => {
    const sample = SAMPLES["GitHub token"];
    const found = scanText("a.test.ts", `x = "${sample}"`);
    const entry = { file: "a.test.ts", match: found[0].match, reason: "The parser under test reads this exact line from a recorded log." };
    expect(applyAllowlist(found, [entry])).toEqual({ rest: [], unused: [] });
    expect(applyAllowlist(found, [{ ...entry, file: "b.test.ts" }]).rest).toHaveLength(1);
    expect(applyAllowlist([], [entry]).unused).toEqual([entry]);
    expect(allowlistProblems([entry])).toEqual([]);
    expect(allowlistProblems([{ ...entry, reason: "" }])[0]).toMatch(/reason/);
    expect(allowlistProblems([{ file: entry.file, match: entry.match }])[0]).toMatch(/reason/);
    expect(allowlistProblems([{ ...entry, reason: "fake" }])[0]).toMatch(/reason/);
  });

  it("every package's test-secrets.ts is the same file", () => {
    const copies = scannedFiles(PRODUCT).filter((f) => f.endsWith("/test-secrets.ts"));
    expect(copies.length).toBeGreaterThan(1);
    const [first, ...others] = copies.map((f) => readFileSync(join(PRODUCT, f), "utf8"));
    for (const [i, text] of others.entries()) expect(text, `${copies[i + 1]} differs from ${copies[0]}`).toBe(first);
  });
});
