// #851 part 2, item 4: `inspa --url https://staging… --ca company-ca.pem`. The upstream is a local https fake with a
// self-signed certificate made at test time (../test/self-signed.ts), standing in for a staging server signed by a
// company CA; nothing here calls a real backend.
import { X509Certificate } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { selfSigned, type SelfSigned } from "../test/self-signed.js";
import { openApp, readCaFile } from "./app-proxy.js";
import { parseArgs, UsageError } from "./args.js";
import { run, type CliIO } from "./index.js";
import { CLIENT_PATH } from "./proxy/index.js";

let tls: SelfSigned;
beforeAll(() => {
  tls = selfSigned();
});
afterAll(() => tls?.dispose());

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "inspa-ca-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A stand-in for the built overlay modules. */
function overlayDir(): string {
  const dir = join(tempDir(), "overlay");
  mkdirSync(dir);
  writeFileSync(join(dir, "client.js"), "export function installOverlay() {}\n");
  writeFileSync(join(dir, "client.bundle.js"), "export function installOverlay() {}\n");
  return dir;
}

/** A staging server whose certificate only the company CA (here: the self-signed cert itself) vouches for. */
async function staging(): Promise<string> {
  const server = https.createServer({ key: tls.key, cert: tls.cert }, (_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<!doctype html><html><head><title>Staging</title></head><body><h1>Invoices</h1></body></html>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function io() {
  const log = { out: "", err: "" };
  const sink: CliIO = { out: (t) => (log.out += t), err: (t) => (log.err += t) };
  return { log, sink };
}

describe("--ca parsing (#851)", () => {
  it("takes a file with an https --url, in both forms", () => {
    expect(parseArgs(["--url", "https://staging.example.com", "--ca", "ca.pem"])).toMatchObject({ url: "https://staging.example.com", ca: "ca.pem" });
    expect(parseArgs(["--url=https://staging.example.com", "--ca=certs/ca.pem"]).ca).toBe("certs/ca.pem");
  });

  it("refuses it where it would do nothing", () => {
    expect(() => parseArgs(["--ca"])).toThrow(/needs a value/);
    expect(() => parseArgs(["--ca", "ca.pem"])).toThrow(/https: --url/);
    expect(() => parseArgs(["--url", "http://localhost:5173", "--ca", "ca.pem"])).toThrow(/https: --url/);
    expect(() => parseArgs(["--url", "https://staging.example.com", "--ca", "ca.pem", "--no-proxy"])).toThrow(/only applies to the proxy/);
    expect(() => parseArgs(["doctor", "--ca", "ca.pem"])).toThrow(UsageError);
  });
});

describe("readCaFile (#851)", () => {
  it("reads a PEM file as it is, and names the CA", () => {
    const read = readCaFile(tls.certFile);
    expect(read.pem).toBe(tls.cert);
    expect(read.subject).toBe("CN=127.0.0.1");
  });

  it("turns a DER certificate into PEM", () => {
    const der = join(tempDir(), "ca.cer");
    writeFileSync(der, new X509Certificate(tls.cert).raw);
    const read = readCaFile(der);
    expect(new X509Certificate(read.pem).fingerprint256).toBe(new X509Certificate(tls.cert).fingerprint256);
  });

  it("says what is wrong with a missing file, a folder, a key or a page", () => {
    const dir = tempDir();
    expect(() => readCaFile(join(dir, "nope.pem"))).toThrow(/Can't read the --ca file .*nope\.pem: no such file/);
    expect(() => readCaFile(dir)).toThrow(/it is a folder/);
    writeFileSync(join(dir, "key.pem"), tls.key);
    expect(() => readCaFile(join(dir, "key.pem"))).toThrow(/is not a certificate/);
    writeFileSync(join(dir, "page.html"), "<html></html>");
    expect(() => readCaFile(join(dir, "page.html"))).toThrow(/is not a certificate/);
  });
});

describe("openApp with a staging CA (#851)", () => {
  it("loads the staging page through the proxy, overlay in, only when the CA is given", async () => {
    const target = await staging();
    const cwd = tempDir();
    const overlay = overlayDir();

    const trusted = await openApp({ cwd, devUrl: target, out: () => {}, overlayDir: overlay, ca: readCaFile(tls.certFile).pem });
    cleanups.push(() => trusted.close());
    expect(trusted.proxied).toBe(true);
    const page = await fetch(trusted.url, { headers: { "sec-fetch-dest": "document" } });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("<h1>Invoices</h1>");
    expect(html).toContain(CLIENT_PATH);

    // Without it the proxy refuses the upstream's certificate, as it should (NODE_EXTRA_CA_CERTS is not set here).
    const untrusted = await openApp({ cwd, devUrl: target, out: () => {}, overlayDir: overlay });
    cleanups.push(() => untrusted.close());
    expect((await fetch(untrusted.url, { headers: { "sec-fetch-dest": "document" } })).status).toBe(502);
  });
});

describe("inspa --url https://… --ca <file> (#851)", () => {
  it("reads a relative --ca from the folder it was run in and says which CA it trusts", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "company-ca.pem"), tls.cert);
    const noUi = tempDir();
    process.env.INSPA_UI_DIR = noUi;
    cleanups.push(() => void delete process.env.INSPA_UI_DIR);
    const { log, sink } = io();
    // Past the CA, it stops at the (deliberately) missing UI build: nothing is started.
    expect(await run(["canvas", "--no-open", "--url", "https://127.0.0.1:9", "--ca", "company-ca.pem"], sink, dir)).toBe(1);
    expect(log.out).toContain("Trusting the CA CN=127.0.0.1 (--ca) for https://127.0.0.1:9");
    expect(log.err).toContain("Run `npm run build` in the Inspa folder first.");
  });

  it("stops before anything starts when the file is missing or not a certificate", async () => {
    const dir = tempDir();
    const missing = io();
    expect(await run(["canvas", "--no-open", "--url", "https://127.0.0.1:9", "--ca", "nope.pem"], missing.sink, dir)).toBe(1);
    expect(missing.log.err).toContain(`inspa: Can't read the --ca file ${join(dir, "nope.pem")}: no such file`);
    writeFileSync(join(dir, "notes.txt"), "ask IT for the CA\n");
    const wrong = io();
    expect(await run(["canvas", "--no-open", "--url", "https://127.0.0.1:9", "--ca", "notes.txt"], wrong.sink, dir)).toBe(1);
    expect(wrong.log.err).toContain("is not a certificate");
  });
});
