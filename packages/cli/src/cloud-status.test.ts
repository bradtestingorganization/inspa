/** Ink v8: the editor's view of the Inspa Cloud sign-in (`GET /api/cloud`): never the token. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cloudStatus, credentialsPath, writeCredentials } from "./cloud-auth.js";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "inspa-cloud-status-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const env = () => ({ INSPA_CONFIG_DIR: dir });
const reply = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe("cloudStatus", () => {
  it("is signed out without credentials", async () => {
    expect(await cloudStatus({ env: env(), fetch: reply(500, {}) })).toEqual({ signedIn: false, signIn: true });
  });

  it("names the account and its workspaces, and never returns the token", async () => {
    const token = "not-a-real-token-for-tests";
    writeCredentials(credentialsPath(env()), {
      cloud: "https://cloud.example",
      token,
      tokenId: "t1",
      tokenName: "laptop",
      user: { id: "u1", name: "Sam", email: "sam@example.com" },
      createdAt: "2026-11-01T00:00:00Z",
    });
    const status = await cloudStatus({
      env: env(),
      fetch: reply(200, { user: { id: "u1", name: "Sam Lee", email: "sam@example.com" }, workspaces: [{ slug: "acme", name: "Acme", role: "editor" }] }),
    });
    expect(status).toEqual({
      signedIn: true,
      cloud: "https://cloud.example",
      plan: "free",
      user: { name: "Sam Lee", email: "sam@example.com" },
      workspaces: [{ slug: "acme", name: "Acme", role: "editor" }],
    });
    expect(JSON.stringify(status)).not.toContain(token);
    const revoked = await cloudStatus({ env: env(), fetch: reply(401, {}) });
    expect(revoked).toMatchObject({ signedIn: true, signIn: true, error: expect.stringMatching(/Sign in again/) });
    expect(JSON.stringify(revoked)).not.toMatch(/inspa login/);
  });
});
