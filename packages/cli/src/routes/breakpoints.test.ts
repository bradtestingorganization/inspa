/**
 * `GET /api/breakpoints?src=` (#395) resolves its location like every other route (#1593): through
 * `resolveSource`, with the selection token the client sends, refused when the preview is behind the file.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startInspaServer, type InspaServer } from "../server.js";
import { makeSelectionToken, noteRuntimeSession } from "../source-rev.js";

const fakeUi = fileURLToPath(new URL("../../test/fixtures/fake-ui/", import.meta.url));
const PAIR = "src/qa/MemoPair.tsx";
// The ticket's file: "plain a" on line 8, "plain b" on line 9, both at column 7.
const PAIR_TEXT = `import { memo } from "react";

function Pair() {
  return (
    <section>
      <h2>Pair</h2>
      {/* two plain lines */}
      <p className="hint">plain a</p>
      <p className="lede">plain b</p>
    </section>
  );
}
export const MemoPair = memo(Pair);
`;
const PLAIN_B = `${PAIR}:9:7`;

let dir: string;
let server: InspaServer;
let endSession: (() => void) | undefined;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "inspa-breakpoints-"));
  mkdirSync(join(dir, "src", "qa"), { recursive: true });
  writeFileSync(join(dir, "src", "styles.css"), ".lede,\n.hint {\n  margin: 0;\n}\n@media (max-width: 640px) {\n  .lede { font-size: 1rem; }\n}\n");
  writeFileSync(join(dir, PAIR), PAIR_TEXT);
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://localhost:5999/", port: 0, projectRoot: dir });
});

afterEach(async () => {
  endSession?.();
  endSession = undefined;
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A project opened through the proxy with no Inspa plugin: its locations must come as tokens. */
const runtimeSession = () => void (endSession = noteRuntimeSession(dir));
const tokenNow = (location: string) => {
  const [, , line, column] = /^(.+):(\d+):(\d+)$/.exec(location)!;
  return makeSelectionToken(location, readFileSync(join(dir, PAIR), "utf8"), Number(line), Number(column))!;
};
/** Save the file with one new line at the top: line 9 is now "plain a". */
const addLineAtTop = () => writeFileSync(join(dir, PAIR), `// one new line\n${PAIR_TEXT}`);

const get = async (src: string) => {
  const res = await fetch(`http://127.0.0.1:${server.port}/api/breakpoints?src=${encodeURIComponent(src)}`);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

describe("GET /api/breakpoints?src= (#1593)", () => {
  it("the ticket's repro: a selection from before the file changed is refused, not answered for the element now on its line", async () => {
    runtimeSession();
    const token = tokenNow(PLAIN_B);
    addLineAtTop();
    // Before #1593 the plain location (what the UI sent) answered 200 { rule: { selector: ".hint" } }: the rule of "plain a".
    const plain = await get(PLAIN_B);
    expect(plain.body.rule).toBeUndefined();
    expect(plain).toMatchObject({ status: 409, body: { ok: false, reason: "stale-source", why: "no-token", at: PLAIN_B } });
    // ...and the selection's own token (which the UI sends after a no-token refusal) is held to the file it was made for.
    const stale = await get(token);
    expect(stale.body.rule).toBeUndefined();
    expect(stale).toMatchObject({ status: 409, body: { ok: false, reason: "stale-source", why: "rev", at: PLAIN_B } });
  });

  it("refuses a plain location in a plugin-free session even before the file changes, as GET /api/text and /api/props do", async () => {
    runtimeSession();
    expect(await get(PLAIN_B)).toMatchObject({ status: 409, body: { reason: "stale-source", why: "no-token", at: PLAIN_B } });
  });

  it("answers a fresh selection token with the rule of that element", async () => {
    runtimeSession();
    const answer = await get(tokenNow(PLAIN_B));
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({ breakpoints: [{ width: 640, query: "max-width", file: "src/styles.css" }], rule: { selector: ".lede", file: "src/styles.css" } });
    // And a fresh token for the line after the change: the element that is there now, by its own token.
    addLineAtTop();
    expect((await get(tokenNow(`${PAIR}:10:7`))).body.rule).toEqual({ selector: ".lede", file: "src/styles.css" });
    expect((await get(tokenNow(`${PAIR}:9:7`))).body.rule).toEqual({ selector: ".hint", file: "src/styles.css" });
  });

  it("with the build plugin: a plain location answers as before, a token is held to, and a non-location has no rule", async () => {
    expect((await get(PLAIN_B)).body.rule).toEqual({ selector: ".lede", file: "src/styles.css" });
    const token = tokenNow(PLAIN_B);
    expect((await get(token)).body.rule).toEqual({ selector: ".lede", file: "src/styles.css" });
    addLineAtTop();
    expect(await get(token)).toMatchObject({ status: 409, body: { reason: "stale-source", why: "rev" } });
    for (const src of ["nope", "../outside.tsx:1:1", "src/Gone.tsx:1:1", `${PAIR}:1`]) {
      expect(await get(src)).toEqual({ status: 200, body: { breakpoints: [{ width: 640, query: "max-width", file: "src/styles.css" }], rule: null } });
    }
    const all = await fetch(`http://127.0.0.1:${server.port}/api/breakpoints`);
    expect(await all.json()).toEqual({ breakpoints: [{ width: 640, query: "max-width", file: "src/styles.css" }], rule: null });
  });
});
