/** `GET /api/direct-support` (#1493): the direct write's own checks, asked before the designer types. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startInspaServer, type InspaServer } from "../server.js";
import { makeSelectionToken, noteRuntimeSession } from "../source-rev.js";

const fakeUi = fileURLToPath(new URL("../../test/fixtures/fake-ui/", import.meta.url));
let dir: string;
let server: InspaServer;
let endSession: (() => void) | undefined;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "inspa-direct-support-"));
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "Card.css"), ".card-title { padding: 8px; }\n");
  writeFileSync(
    join(dir, "src", "Card.tsx"),
    `export const Card = () => (\n  <section>\n    <h2 className="card-title">Title</h2>\n    <p style={{ margin: 0 }} className="card-title-2">Body</p>\n  </section>\n);\n`,
  );
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://localhost:5999/", port: 0, projectRoot: dir });
});

afterEach(async () => {
  endSession?.();
  endSession = undefined;
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

const get = (path: string) => fetch(`http://127.0.0.1:${server.port}${path}`);

describe("GET /api/direct-support (#1493)", () => {
  it("says direct for an element with its own rule, and why not for one with inline styles", async () => {
    const title = await get(`/api/direct-support?src=${encodeURIComponent("src/Card.tsx:3:5")}`);
    expect(title.status).toBe(200);
    expect(await title.json()).toEqual({ direct: true, via: "css-rule" });
    const body = (await (await get(`/api/direct-support?src=${encodeURIComponent("src/Card.tsx:4:5")}`)).json()) as Record<string, unknown>;
    expect(body).toMatchObject({ direct: false, via: "css-rule", reason: "mismatch" });
    expect(body.why).toContain("inline styles");
  });

  it("needs a src that is a source location", async () => {
    expect((await get("/api/direct-support")).status).toBe(400);
    expect((await get("/api/direct-support?src=nope")).status).toBe(400);
  });
});

const TITLE = "src/Card.tsx:3:5";
const BODY = "src/Card.tsx:4:5";
/** A project opened through the proxy with no Inspa plugin: its locations must come as tokens. */
const runtimeSession = () => void (endSession = noteRuntimeSession(dir));
const tokenNow = (location: string) => {
  const [, , line, column] = /^(.+):(\d+):(\d+)$/.exec(location)!;
  return makeSelectionToken(location, readFileSync(join(dir, "src", "Card.tsx"), "utf8"), Number(line), Number(column))!;
};
/** Save Card.tsx with one new line at the top: every token made before is of another text. */
const addLineAtTop = () => writeFileSync(join(dir, "src", "Card.tsx"), `// one new line\n${readFileSync(join(dir, "src", "Card.tsx"), "utf8")}`);
const ask = async (src: string) => {
  const res = await get(`/api/direct-support?src=${encodeURIComponent(src)}`);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

describe("GET /api/direct-support in a plugin-free session (#1751)", () => {
  it("refuses a plain location 409 no-token, so the UI learns to send its selection token here", async () => {
    runtimeSession();
    const plain = await ask(TITLE);
    // Before #1751: 400 { error: "This project runs without the Inspa build plugin, ..." }, which the UI never retries with a token.
    expect(plain).toMatchObject({ status: 409, body: { ok: false, reason: "stale-source", why: "no-token", at: TITLE } });
    expect(plain.body.direct).toBeUndefined();
  });

  it("answers a fresh selection token with the direct write's own checks", async () => {
    runtimeSession();
    expect(await ask(tokenNow(TITLE))).toEqual({ status: 200, body: { direct: true, via: "css-rule" } });
    const body = await ask(tokenNow(BODY));
    expect(body).toMatchObject({ status: 200, body: { direct: false, via: "css-rule", reason: "mismatch" } });
    expect(body.body.why).toContain("inline styles");
  });

  it("refuses a token from before the file changed 409 rev, and answers the element by its new token", async () => {
    runtimeSession();
    const token = tokenNow(TITLE);
    addLineAtTop();
    const stale = await ask(token);
    expect(stale).toMatchObject({ status: 409, body: { ok: false, reason: "stale-source", why: "rev", at: TITLE } });
    expect(stale.body.direct).toBeUndefined();
    expect(await ask(tokenNow("src/Card.tsx:4:5"))).toEqual({ status: 200, body: { direct: true, via: "css-rule" } });
  });

  it("with the build plugin: a plain location is answered as before, and a token is held to its text", async () => {
    expect(await ask(TITLE)).toEqual({ status: 200, body: { direct: true, via: "css-rule" } });
    const token = tokenNow(TITLE);
    expect(await ask(token)).toEqual({ status: 200, body: { direct: true, via: "css-rule" } });
    addLineAtTop();
    expect(await ask(token)).toMatchObject({ status: 409, body: { reason: "stale-source", why: "rev" } });
  });
});
