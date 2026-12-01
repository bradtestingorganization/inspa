// #851 part 2: a preview or staging URL signed by a company CA, opened from the launcher (Home) rather than the
// terminal. `ca` on `POST /api/launcher/open` and `POST /api/import/project` reaches the session as `inspa --ca`.
// The staging server is a local https fake with a self-signed certificate made at test time (../../test/self-signed.ts);
// nothing here calls a real backend.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { selfSigned, type SelfSigned } from "../../test/self-signed.js";
import { createImportProjectApi } from "../import-project-api.js";
import { startLauncherServer, type LauncherServer } from "./server.js";
import { checkSessionCa, createProjectSessions, defaultSessionCommand, OpenError, type ProjectSessions } from "./session.js";

let tls: SelfSigned;
let tmp: string;
beforeAll(() => {
  tls = selfSigned();
  tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "inspa-session-ca-")));
});
afterAll(() => {
  tls?.dispose();
  rmSync(tmp, { recursive: true, force: true });
});

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  vi.unstubAllEnvs();
});

/** A static app folder the launcher accepts (an index.html), standing in for the repo clone. */
function clone(name: string): string {
  const dir = path.join(tmp, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "index.html"), "<!doctype html><html><body><h1>Invoices</h1></body></html>\n");
  return dir;
}

/** A file that is not a certificate. */
function junk(): string {
  const file = path.join(tmp, "not-a-cert.pem");
  writeFileSync(file, "hello\n");
  return file;
}

async function staging(): Promise<string> {
  const server = https.createServer({ key: tls.key, cert: tls.cert }, (_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<!doctype html><html><head><title>Staging</title></head><body><h1>Staging invoices</h1></body></html>");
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

describe("defaultSessionCommand with a CA", () => {
  it("passes --ca right after --url, before --app, and never without a --url", () => {
    const args = defaultSessionCommand("/x", "https://staging.example.test", "/etc/company-ca.pem").args.slice(3);
    expect(args).toEqual(["--port", "0", "--no-open", "--url", "https://staging.example.test", "--ca", "/etc/company-ca.pem"]);
    expect(defaultSessionCommand("/x", undefined, "/etc/company-ca.pem").args).not.toContain("--ca");
    expect(defaultSessionCommand("/x", "https://staging.example.test").args).not.toContain("--ca");
  });
});

describe("checkSessionCa", () => {
  const status = (fn: () => unknown): [number, string] => {
    try {
      fn();
    } catch (e) {
      if (e instanceof OpenError) return [e.status, e.message];
      throw e;
    }
    return [0, ""];
  };

  it("is undefined when no CA is sent, and the path when the file is a certificate", () => {
    expect(checkSessionCa(undefined, "https://a.test")).toBeUndefined();
    expect(checkSessionCa("", undefined)).toBeUndefined();
    expect(checkSessionCa(tls.certFile, "https://a.test")).toBe(tls.certFile);
  });

  it("refuses a relative path or a non-string with 400", () => {
    expect(status(() => checkSessionCa("ca.pem", "https://a.test"))).toEqual([400, expect.stringMatching(/full path/)]);
    expect(status(() => checkSessionCa(12, "https://a.test"))[0]).toBe(400);
  });

  it("refuses a CA without an https url with 400", () => {
    expect(status(() => checkSessionCa(tls.certFile, undefined))).toEqual([400, expect.stringMatching(/only applies to an https/)]);
    expect(status(() => checkSessionCa(tls.certFile, "http://localhost:5173"))[0]).toBe(400);
  });

  it("refuses a missing file or one that is not a certificate with 422, in the field's words", () => {
    const [missing, said] = status(() => checkSessionCa(path.join(tmp, "nope.pem"), "https://a.test"));
    expect(missing).toBe(422);
    expect(said).toMatch(/^Can't read the CA file .*no such file/);
    const [bad, why] = status(() => checkSessionCa(junk(), "https://a.test"));
    expect(bad).toBe(422);
    expect(why).toMatch(/^The CA file .* is not a certificate/);
    expect(why).not.toContain("--ca");
  });
});

describe("POST /api/launcher/open with ca", () => {
  let server: LauncherServer;
  let opened: unknown[][];

  const open = async (body: unknown) => {
    const res = await fetch(new URL("/api/launcher/open", server.url), {
      method: "POST",
      headers: { "content-type": "application/json", "x-inspa-token": server.token },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  async function launcher(sessions?: ProjectSessions): Promise<void> {
    vi.stubEnv("INSPA_CONFIG_DIR", path.join(tmp, "config"));
    opened = [];
    server = await startLauncherServer({
      port: 0,
      sessions: sessions ?? {
        async open(folder, url, ca) {
          opened.push([folder, url, ca]);
          return { root: folder, editorUrl: "http://127.0.0.1:4500/", pid: 1 };
        },
        list: () => [],
        stop: async () => false,
        closeAll: async () => {},
      },
    });
    cleanups.push(() => server.close());
  }

  it("forwards the CA to the session, and refuses a bad one before opening anything", async () => {
    await launcher();
    const dir = clone("stub");
    expect((await open({ path: dir, url: "https://staging.example.test", ca: tls.certFile })).status).toBe(200);
    expect(opened).toEqual([[dir, "https://staging.example.test", tls.certFile]]);

    expect((await open({ path: dir, url: "https://staging.example.test", ca: "ca.pem" })).status).toBe(400);
    expect((await open({ path: dir, url: "http://localhost:5173", ca: tls.certFile })).status).toBe(400);
    const bad = await open({ path: dir, url: "https://staging.example.test", ca: junk() });
    expect(bad.status).toBe(422);
    expect(bad.body.error).toMatch(/is not a certificate/);
    expect(opened).toHaveLength(1);
  });

  // The whole path, with the real CLI as the session: the launcher starts `inspa --url https://… --ca <file>` in the
  // clone, and the session's proxy reaches a staging server only that CA vouches for (NODE_EXTRA_CA_CERTS cleared).
  it("opens a staging URL signed by a company CA through a real session", { timeout: 90_000 }, async () => {
    vi.stubEnv("NODE_EXTRA_CA_CERTS", "");
    vi.stubEnv("INSPA_AGENT", "fake");
    vi.stubEnv("INSPA_SKIP_BROWSER_CHECK", "1");
    const sessions = createProjectSessions({ startTimeoutMs: 60_000, killTimeoutMs: 5000 });
    cleanups.push(() => sessions.closeAll());
    await launcher(sessions);
    const url = await staging();
    const dir = clone("real");

    const res = await open({ path: dir, url, ca: tls.certFile });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const editorUrl = String(res.body.editorUrl);
    const health = (await (await fetch(new URL("/api/health", editorUrl))).json()) as { appUrl: string };
    expect(health.appUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+/);
    const page = await fetch(health.appUrl);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Staging invoices");
  });

  // The trap #1054 left: the first open forgot the CA, so its session is up but its proxy can't reach staging. The retry
  // with the CA must get a new session that trusts it, not the broken one back.
  it("restarts a session opened without the CA when the retry sends it", { timeout: 120_000 }, async () => {
    vi.stubEnv("NODE_EXTRA_CA_CERTS", "");
    vi.stubEnv("INSPA_AGENT", "fake");
    vi.stubEnv("INSPA_SKIP_BROWSER_CHECK", "1");
    const sessions = createProjectSessions({ startTimeoutMs: 60_000, killTimeoutMs: 5000 });
    cleanups.push(() => sessions.closeAll());
    await launcher(sessions);
    const url = await staging();
    const dir = clone("retry");
    const appPage = async (editorUrl: string) => {
      const health = (await (await fetch(new URL("/api/health", editorUrl))).json()) as { appUrl: string };
      return fetch(health.appUrl);
    };

    const first = await open({ path: dir, url });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect((await appPage(String(first.body.editorUrl))).status).toBe(502);
    const [stale] = sessions.list();

    const retry = await open({ path: dir, url, ca: tls.certFile });
    expect(retry.status, JSON.stringify(retry.body)).toBe(200);
    expect(sessions.list()).toHaveLength(1);
    expect(sessions.list()[0]!.pid).not.toBe(stale!.pid);
    const page = await appPage(String(retry.body.editorUrl));
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Staging invoices");
    await expect(fetch(new URL("/api/health", String(first.body.editorUrl)))).rejects.toThrow();
  });
});

describe("POST /api/import/project with ca", () => {
  async function importApi(sessions: ProjectSessions): Promise<string> {
    const api = createImportProjectApi({ sessions, root: path.join(tmp, "projects") });
    const server = http.createServer((req, res) => {
      void api(req, res).then((handled) => {
        if (!handled) res.writeHead(404).end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/import/project`;
  }

  it("forwards the CA with the preview URL, and refuses a bad one before anything is brought in", async () => {
    const opened: unknown[][] = [];
    const endpoint = await importApi({
      async open(folder, url, ca) {
        opened.push([folder, url, ca]);
        return { root: folder, editorUrl: "http://127.0.0.1:4500/", pid: 1 };
      },
      list: () => [],
      stop: async () => false,
      closeAll: async () => {},
    });
    const post = async (body: unknown) => {
      const res = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    const dir = clone("imported");

    const ok = await post({ source: "folder", location: dir, url: "https://staging.example.test", ca: tls.certFile });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(opened).toEqual([[dir, "https://staging.example.test", tls.certFile]]);

    const relative = await post({ source: "folder", location: dir, url: "https://staging.example.test", ca: "ca.pem" });
    expect(relative.status).toBe(400);
    const noPreview = await post({ source: "folder", location: dir, ca: tls.certFile });
    expect(noPreview.status).toBe(400);
    const bad = await post({ source: "folder", location: dir, url: "https://staging.example.test", ca: junk() });
    expect(bad.status).toBe(422);
    expect(bad.body.error).toMatch(/is not a certificate/);
    expect(opened).toHaveLength(1);
  });
});
