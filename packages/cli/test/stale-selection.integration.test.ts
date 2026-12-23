/**
 * #1586: the shared selection (`GET /api/selection`, read by the MCP `get_selection` tool) is never
 * answered as the designer's selection once its file changed under it. The ticket's repro: select
 * `<p>plain b</p>` at src/qa/MemoPair.tsx:9:7, save the file with two new lines at the top and a
 * syntax error (the hot update fails, the page stays as it was), then read the selection. On main the
 * server answered the old location and get_selection handed the agent line 9 of the new file (another
 * element) as "what the designer selected".
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hashSource, makeSelectionToken, noteRuntimeSession } from "@inspa/core";
import { afterEach, describe, expect, it } from "vitest";
import { TOKEN_HEADER } from "../src/guard.js";
import { tool as getSelection } from "../src/mcp/tools/selection.js";
import { writeServerInfo } from "../src/selection-api.js";
import { startInspaServer, type InspaServer } from "../src/server.js";

const fakeUi = fileURLToPath(new URL("./fixtures/fake-ui/", import.meta.url));

const PAIR = "src/qa/MemoPair.tsx";
const PAIR_TEXT = `import { Tile } from "./Tile";

export function MemoPair() {
  return (
    <div>
      <Tile title="first card" />
      <Tile title="second card" />
      <p>plain a</p>
      <p>plain b</p>
    </div>
  );
}
`;
// Two new lines at the top and an unclosed tag: line 9, column 7 is now `<Tile title="second card" />`.
const PAIR_BROKEN = `// a comment
// another
${PAIR_TEXT.replace("plain b</p>", "plain b</p")}`;
const SELECTED = `${PAIR}:9:7`;

let server: InspaServer | undefined;
const done: (() => void)[] = [];
afterEach(async () => {
  await server?.close();
  server = undefined;
  for (const undo of done.splice(0)) undo();
});

function project(): string {
  const root = mkdtempSync(path.join(tmpdir(), "inspa-stale-selection-"));
  done.push(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, "src/qa"), { recursive: true });
  writeFileSync(path.join(root, PAIR), PAIR_TEXT);
  return root;
}

async function start(root: string): Promise<InspaServer> {
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://x/", port: 0, projectRoot: root });
  await writeServerInfo(root, { url: server.url, pid: process.pid, token: server.token });
  return server;
}

const share = (s: InspaServer, body: unknown) =>
  fetch(new URL("/api/selection", s.url), {
    method: "PUT",
    headers: { "content-type": "application/json", [TOKEN_HEADER]: s.token },
    body: JSON.stringify(body),
  });

const read = async (s: InspaServer) =>
  (await (await fetch(new URL("/api/selection", s.url))).json()) as {
    selection: { src: string; tokens?: Record<string, string> } | null;
    stale?: Record<string, string>;
  };

const toolText = async (root: string) => {
  const r = await getSelection.run({}, { root });
  return { isError: !!r.isError, text: r.content.map((c) => c.text ?? "").join("\n") };
};

describe("a selection whose file changed since it was selected (#1586)", () => {
  it("build plugin: GET answers that the preview is behind, and get_selection gives no context from the new lines", async () => {
    const root = project();
    const s = await start(root);
    expect((await share(s, { src: SELECTED, component: "MemoPair", also: [] })).status).toBe(200);

    // While the file is as it was selected: the selection, with the token a reader resolves it with.
    const before = await read(s);
    expect(before.selection?.src).toBe(SELECTED);
    expect(before.selection?.tokens?.[SELECTED]).toBe(makeSelectionToken(SELECTED, PAIR_TEXT, 9, 7));
    const fine = await toolText(root);
    expect(fine.text).toContain("plain b");
    expect(JSON.parse(fine.text)).toMatchObject({ src: SELECTED, file: PAIR, line: 9, column: 7 });

    writeFileSync(path.join(root, PAIR), PAIR_BROKEN);

    const after = await read(s);
    expect(after.selection).toBeNull();
    expect(after.stale).toMatchObject({ reason: "stale-source", why: "rev", at: SELECTED, file: PAIR });
    expect(after.stale!.error).toMatch(/hasn't caught up with your/);

    const answer = await toolText(root);
    expect(answer.isError).toBe(false);
    expect(JSON.parse(answer.text)).toMatchObject({ stale: true, previewBehind: true, file: PAIR, why: "rev" });
    expect(answer.text).toMatch(/reload the Inspa preview/);
    // Nothing of the element that is at that location now.
    expect(answer.text).not.toContain("second card");
    expect(answer.text).not.toContain("surroundingSource");

    // The file back as it was: the selection is the designer's again.
    writeFileSync(path.join(root, PAIR), PAIR_TEXT);
    expect((await read(s)).selection?.src).toBe(SELECTED);
  });

  it("without the build plugin: the page's token is what the selection is held to", async () => {
    const root = project();
    done.push(noteRuntimeSession(root));
    const s = await start(root);
    // No token: nothing proves which element the page meant.
    await share(s, { src: SELECTED, also: [] });
    expect(await read(s)).toMatchObject({ selection: null, stale: { why: "no-token", at: SELECTED } });
    expect(JSON.parse((await toolText(root)).text)).toMatchObject({ stale: true, previewBehind: false });

    await share(s, { src: makeSelectionToken(SELECTED, PAIR_TEXT, 9, 7), also: [] });
    const got = await read(s);
    expect(got.selection?.src).toBe(SELECTED); // the plain location; the token rides alongside
    expect((await toolText(root)).text).toContain("plain b");

    writeFileSync(path.join(root, PAIR), PAIR_BROKEN);
    expect(await read(s)).toMatchObject({ selection: null, stale: { why: "rev", at: SELECTED, file: PAIR } });
    expect(JSON.parse((await toolText(root)).text)).toMatchObject({ stale: true, previewBehind: true });

    // A page that was already behind when it shared the selection (its token names the old text).
    await share(s, { src: makeSelectionToken(SELECTED, PAIR_TEXT, 9, 7), also: [] });
    expect(await read(s)).toMatchObject({ selection: null, stale: { why: "rev" } });
  });

  it("the agent loop (QA on PR #1755): an edit the preview applied keeps the selection once the page re-shares it with the text it shows", async () => {
    const root = project();
    const s = await start(root);
    // Build plugin: the page says which text its stamps are true of.
    await share(s, { src: SELECTED, also: [], revs: { [PAIR]: hashSource(PAIR_TEXT) } });
    expect((await read(s)).selection?.src).toBe(SELECTED);
    // The agent gives the selected element a class; until the page shows it, the selection is not answered.
    const edited = PAIR_TEXT.replace("<p>plain b</p>", '<p className="hero">plain b</p>');
    writeFileSync(path.join(root, PAIR), edited);
    expect(await read(s)).toMatchObject({ selection: null, stale: { why: "rev" } });
    // The page applied the hot update and re-shares the same element with the text it now runs.
    await share(s, { src: SELECTED, also: [], revs: { [PAIR]: hashSource(edited) } });
    expect((await read(s)).selection?.tokens?.[SELECTED]).toBe(makeSelectionToken(SELECTED, edited, 9, 7));
    expect((await toolText(root)).text).toContain('className=\\"hero\\"');
    // A page that re-shares while it still runs the old text (its hot update failed) is not taken at its word.
    writeFileSync(path.join(root, PAIR), PAIR_BROKEN);
    await share(s, { src: SELECTED, also: [], revs: { [PAIR]: hashSource(edited) } });
    expect(await read(s)).toMatchObject({ selection: null, stale: { why: "rev" } });
    expect(JSON.parse((await toolText(root)).text)).toMatchObject({ stale: true, previewBehind: true });
    // Without the plugin, the page's re-share carries its new token.
    const runtime = project();
    done.push(noteRuntimeSession(runtime));
    await s.close();
    const r = await start(runtime);
    await share(r, { src: makeSelectionToken(SELECTED, PAIR_TEXT, 9, 7), also: [] });
    writeFileSync(path.join(runtime, PAIR), edited);
    expect(await read(r)).toMatchObject({ selection: null, stale: { why: "rev" } });
    await share(r, { src: makeSelectionToken(SELECTED, edited, 9, 7), also: [] });
    expect((await read(r)).selection?.src).toBe(SELECTED);
  });

  it("a bad revs is a bad body", async () => {
    const s = await start(project());
    for (const revs of [[1], { [PAIR]: "nope" }, "x"]) expect((await share(s, { src: SELECTED, also: [], revs })).status).toBe(400);
  });

  it("a stale element of a multi-selection makes the whole selection stale", async () => {
    const root = project();
    writeFileSync(path.join(root, "src/qa/Other.tsx"), "export const Other = () => <b>x</b>;\n");
    const s = await start(root);
    await share(s, { src: SELECTED, also: ["src/qa/Other.tsx:1:28"] });
    expect((await read(s)).selection?.src).toBe(SELECTED);
    writeFileSync(path.join(root, "src/qa/Other.tsx"), "\nexport const Other = () => <b>x</b>;\n");
    expect(await read(s)).toMatchObject({ selection: null, stale: { why: "rev", at: "src/qa/Other.tsx:1:28" } });
    expect(readFileSync(path.join(root, PAIR), "utf8")).toBe(PAIR_TEXT);
  });
});
