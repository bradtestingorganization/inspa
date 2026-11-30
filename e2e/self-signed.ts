// A self-signed certificate for 127.0.0.1 and localhost, made at run time with `openssl` (#851), for the https fake
// of a deployed preview. The same as packages/cli/test/self-signed.ts (e2e imports no package internals, #5). Nothing
// is committed (CLAUDE.md: no literal shaped like a credential); the key lives in a temporary folder `dispose()` removes.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export interface SelfSigned {
  /** PEM of the certificate: trust it as a CA (`NODE_EXTRA_CA_CERTS=certFile`). */
  cert: string;
  key: string;
  certFile: string;
  dispose(): void;
}

export function selfSigned(): SelfSigned {
  const dir = mkdtempSync(path.join(tmpdir(), "inspa-tls-"));
  const keyFile = path.join(dir, "key.pem");
  const certFile = path.join(dir, "cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-sha256",
      "-days",
      "1",
      "-keyout",
      keyFile,
      "-out",
      certFile,
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1,DNS:localhost",
      "-addext",
      "basicConstraints=critical,CA:TRUE",
    ],
    { stdio: "ignore" },
  );
  return {
    cert: readFileSync(certFile, "utf8"),
    key: readFileSync(keyFile, "utf8"),
    certFile,
    dispose: () => rmSync(dir, { recursive: true, force: true }),
  };
}
