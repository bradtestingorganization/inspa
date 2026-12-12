// Sign in to inspa Cloud without a terminal (#1789; master doc › E15 Trust FR-17, PF-Features "A link for everything"),
// through the real daemon on the Ledgerly demo with INSPA_AGENT=fake. The editor's origin asks the daemon
// (`/api/cloud/sign-in`, `/api/cloud/sign-out`, `/api/cloud`), and the daemon runs `inspa login`'s device flow against a
// fake Cloud on a local port, writing `credentials.json` in INSPA_CONFIG_DIR. `inspa whoami` then reads the same file.
// The token is generated at run time and never committed.
import { type ChildProcess, execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { cliBin, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

test.describe("Sign in to inspa Cloud from the editor (daemon)", () => {
  test.describe.configure({ mode: "serial" });
  let cloud: Server | undefined;
  let cloudUrl = "";
  let inspa: ChildProcess | undefined;
  let baseUrl = "";
  let app = "";
  let config = "";
  const token = `e2e_${randomBytes(12).toString("hex")}`;
  const state = { approve: false, live: new Set<string>(), revoked: [] as string[] };

  test.beforeAll(async () => {
    cloud = createServer(async (req, res) => {
      for await (const _ of req); // drain the body
      const send = (status: number, body?: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(body === undefined ? "" : JSON.stringify(body));
      };
      const bearer = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1];
      if (req.method === "POST" && req.url === "/api/cli/login/start") {
        return send(201, {
          code: "E2E-CODE",
          url: `${cloudUrl}/cli/login?code=E2E-CODE`,
          expiresAt: new Date(Date.now() + 600_000).toISOString(),
          interval: 1,
        });
      }
      if (req.method === "POST" && req.url === "/api/cli/login/poll") {
        if (!state.approve) return send(200, { status: "pending" });
        state.live.add(token);
        return send(200, {
          status: "approved",
          secret: token,
          token: { id: "tok_e2e", name: "Inspa CLI on e2e" },
          user: { id: "u1", name: "Sam", email: "sam@example.com" },
        });
      }
      if (req.method === "GET" && req.url === "/api/me") {
        if (!bearer || !state.live.has(bearer)) return send(401, { message: "Invalid or revoked access token." });
        return send(200, { user: { id: "u1", name: "Sam", email: "sam@example.com" }, workspaces: [{ slug: "acme", name: "Acme", role: "owner" }] });
      }
      if (req.method === "DELETE" && req.url === "/api/tokens/current") {
        if (!bearer || !state.live.delete(bearer)) return send(401, {});
        state.revoked.push(bearer);
        return send(204);
      }
      send(404, { message: "nope" });
    });
    await new Promise<void>((r) => cloud!.listen(0, "127.0.0.1", () => r()));
    cloudUrl = `http://127.0.0.1:${(cloud.address() as AddressInfo).port}`;
    config = mkdtempSync(join(tmpdir(), "inspa-e2e-cloud-sign-in-"));
    app = makeDemoCopy(".e2e-cloud-sign-in-");
    seedWorkspace(app);
    const started = await startInspa(app, { INSPA_CONFIG_DIR: config, INSPA_CLOUD_URL: cloudUrl });
    inspa = started.child;
    baseUrl = started.url;
  });

  test.afterAll(async () => {
    if (inspa) await killTree(inspa);
    if (cloud) {
      cloud.closeAllConnections();
      await new Promise<void>((r) => cloud!.close(() => r()));
    }
    for (const d of [app, config]) if (d) await removeDir(d);
  });

  /** `inspa whoami` in its own process; async, so the fake Cloud in this process can answer it. */
  const whoami = () =>
    new Promise<{ status: number; stdout: string }>((resolve) => {
      execFile(process.execPath, [cliBin, "whoami"], { env: { ...process.env, INSPA_CONFIG_DIR: config } }, (err, stdout) =>
        resolve({ status: err ? Number(err.code ?? 1) : 0, stdout }),
      );
    });

  test("POST then GET reaches signed-in, whoami agrees, revoked and signed-out read in plain words", async ({ request }) => {
    const api = (p: string) => new URL(p, baseUrl).toString();
    // Writes must come from the editor's origin (the daemon's guard), as the editor's own fetch does.
    const post = (p: string) => request.post(api(p), { headers: { origin: new URL(baseUrl).origin }, data: {} });
    const answers: string[] = [];
    const json = async (r: Awaited<ReturnType<typeof request.get>>) => {
      const text = await r.text();
      answers.push(text);
      return JSON.parse(text);
    };

    expect(await json(await request.get(api("/api/cloud?fresh=1")))).toEqual({ signedIn: false, signIn: true });
    const started = await json(await post("/api/cloud/sign-in"));
    expect(started).toEqual({ url: `${cloudUrl}/cli/login?code=E2E-CODE`, code: "E2E-CODE", expiresAt: expect.any(String) });
    expect((await json(await request.get(api("/api/cloud/sign-in")))).state).toBe("pending");

    state.approve = true; // the person clicks Allow in the browser
    await expect.poll(async () => (await json(await request.get(api("/api/cloud/sign-in")))).state, { timeout: 15_000 }).toBe("signed-in");
    expect(await json(await request.get(api("/api/cloud/sign-in")))).toEqual({
      state: "signed-in",
      account: { cloud: cloudUrl, name: "Sam", email: "sam@example.com" },
    });
    expect(existsSync(join(config, "credentials.json"))).toBe(true);
    const who = await whoami();
    expect(who.status).toBe(0);
    expect(who.stdout).toContain(`Signed in to ${cloudUrl} as Sam <sam@example.com>`);
    expect(await json(await request.get(api("/api/cloud")))).toMatchObject({ signedIn: true, workspaces: [{ slug: "acme" }] });

    // Revoked on Cloud: plain words and signIn, never a terminal command.
    state.live.clear();
    expect(await json(await request.get(api("/api/cloud/sign-in")))).toEqual({
      state: "signed-out",
      message: "Your inspa Cloud sign-in was revoked or has expired. Sign in again.",
    });
    expect(await json(await request.get(api("/api/cloud?fresh=1")))).toMatchObject({ signedIn: true, signIn: true });

    // Sign out from the editor deletes what `inspa login` wrote.
    expect(await json(await post("/api/cloud/sign-out"))).toMatchObject({ ok: true });
    expect(existsSync(join(config, "credentials.json"))).toBe(false);
    expect((await whoami()).status).toBe(1);

    for (const a of answers) {
      expect(a).not.toContain(token);
      expect(a).not.toMatch(/inspa login/);
    }
  });
});
