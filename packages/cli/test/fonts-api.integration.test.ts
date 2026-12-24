/**
 * Integration tests for the font library (#341): `GET /api/fonts` and `POST /api/fonts` on the
 * real Inspa server with a design session, on a temp git copy of examples/ledgerly. No agent runs.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentAdapter } from "@inspa/core";
import { createSessionState, startInspaServer, type InspaServer } from "../src/index.js";
import { useLedgerlyRepo } from "./fixtures/ledgerly-repo.js";

const fakeUi = fileURLToPath(new URL("./fixtures/fake-ui/", import.meta.url));
const TOKENS = "src/tokens.css";

let dir: string;
let server: InspaServer | undefined;
let agentRuns = 0;
const agent: AgentAdapter = {
  name: "never",
  run: async () => {
    agentRuns++;
    throw new Error("the agent must not run to add a font");
  },
};

const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "pipe" }).toString();
const read = (f: string) => readFileSync(join(dir, f), "utf8");
// examples/ledgerly committed once per file, copied per test (#432).
const invoicesRepo = useLedgerlyRepo("inspa-fonts-api-");

beforeEach(async () => {
  dir = invoicesRepo();
  agentRuns = 0;
  const session = createSessionState(dir);
  server = await startInspaServer({
    uiDir: fakeUi,
    appUrl: "http://localhost:5999/",
    port: 0,
    edit: { root: dir, agent, session },
    api: async (req, res) => session.handle(req, res),
  });
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const headers = () => ({ "content-type": "application/json", origin: new URL(server!.url).origin });
const post = (path: string, body: unknown = {}) =>
  fetch(new URL(path, server!.url), { method: "POST", headers: headers(), body: JSON.stringify(body) });
const get = (path: string) => fetch(new URL(path, server!.url), { headers: headers() });

describe("font library API (#341)", () => {
  it("searches the bundled Google Fonts list", async () => {
    const r = (await (await get("/api/fonts?q=playfair")).json()) as { fonts: Array<{ family: string; category: string }> };
    expect(r.fonts).toEqual([{ family: "Playfair Display", category: "serif" }]);
  });

  it("adds a font + token as a `tokens` (design-system) step that undo reverts", async () => {
    const original = read(TOKENS);
    const res = await post("/api/fonts", { source: "google", family: "Playfair Display" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: true,
      token: "--font-playfair-display",
      tokensFile: TOKENS,
      files: [TOKENS],
      message: 'Design system: added font "Playfair Display" as --font-playfair-display',
      step: 1,
    });
    expect(read(TOKENS)).toContain('@import url("https://fonts.googleapis.com/css2?family=Playfair+Display');
    expect(read(TOKENS)).toContain('--font-playfair-display: "Playfair Display", ui-serif, Georgia, serif;');
    const tokens = (await (await get("/api/tokens")).json()) as { tokens: Array<{ name: string }> };
    expect(tokens.tokens.map((t) => t.name)).toContain("--font-playfair-display");
    const s = (await (await get("/api/session")).json()) as { session: { steps: Array<{ kind: string; prompt?: string; files?: string[] }> } };
    expect(s.session.steps[1]).toMatchObject({ kind: "tokens", files: [TOKENS] });
    expect(agentRuns).toBe(0);

    const again = await post("/api/fonts", { source: "google", family: "Playfair Display" });
    // Picked again, it is there already: nothing is written and no step is made, so the undo below takes back the first.
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ token: "--font-playfair-display", files: [] });

    expect((await post("/api/undo")).status).toBe(200);
    expect(read(TOKENS)).toBe(original);
    expect(git("status", "--porcelain")).toBe("");
  });

  it("adds a local font file next to the tokens", async () => {
    const res = await post("/api/fonts", { source: "local", family: "Brand", mediaType: "font/woff2", data: Buffer.from("wOF2data").toString("base64") });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ token: "--font-brand", files: [TOKENS, "src/fonts/brand.woff2"] });
    expect(read("src/fonts/brand.woff2")).toBe("wOF2data");
    expect(read(TOKENS)).toContain('src: url("./fonts/brand.woff2") format("woff2");');
  });

  it("refuses bad requests, changing nothing", async () => {
    expect((await post("/api/fonts", { source: "google", family: "" })).status).toBe(400);
    expect((await post("/api/fonts", { source: "local", family: "X", mediaType: "text/html", data: "AAAA" })).status).toBe(400);
    expect((await fetch(new URL("/api/fonts", server!.url), { method: "PUT", headers: headers() })).status).toBe(405);
    expect(git("status", "--porcelain")).toBe("");
  });
});
