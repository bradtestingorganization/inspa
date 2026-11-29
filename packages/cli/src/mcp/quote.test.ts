/**
 * #1062: no MCP tool quotes an oversized argument back in full. Each tool gets a 10 MB value in
 * every string argument that used to be echoed, and its whole result must stay small.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { MCP_TOOL_NAMES } from "@inspa/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clip, MESSAGE_MAX, quote, QUOTE_MAX } from "./quote.js";
import { tools as appMapTools } from "./tools/app-map.js";
import { tool as checkTool } from "./tools/check.js";
import { tools as designSystemTools } from "./tools/design-system.js";
import { createScreenshotTool } from "./tools/screenshot.js";
import { tool as notesTool } from "./tools/notes.js";
import { tool as pickVariantTool } from "./tools/pick-variant.js";
import { ALL_TOOLS } from "./tools/index.js";
import { tool as recordStepTool } from "./tools/record-step.js";
import { tool as selectionTool } from "./tools/selection.js";
import { tool as variantsTool } from "./tools/variants.js";
import type { McpToolResult } from "./types.js";

const BIG = "a".repeat(10 * 1024 * 1024);
/** Generous: a few quoted values plus a clipped message and the tool's own wording. */
const SMALL = 10_000;

const textOf = (r: McpToolResult) => r.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
function expectSmall(r: McpToolResult) {
  expect(r.content.length).toBeGreaterThan(0);
  expect(textOf(r).length).toBeLessThan(SMALL);
}

describe("quote / clip", () => {
  it("quotes short values as JSON strings, unchanged", () => {
    expect(quote("blue")).toBe('"blue"');
    expect(quote('a "b"')).toBe('"a \\"b\\""');
    expect(quote(3)).toBe('"3"');
  });
  it("cuts long values and says how long they were", () => {
    const q = quote(BIG);
    expect(q.length).toBeLessThan(QUOTE_MAX + 50);
    expect(q).toContain(`(${BIG.length} characters)`);
  });
  it("clips long messages only", () => {
    expect(clip("short")).toBe("short");
    const c = clip(BIG);
    expect(c.length).toBeLessThan(MESSAGE_MAX + 50);
    expect(c).toContain(`${BIG.length - MESSAGE_MAX} more characters`);
  });
});

describe("tools never echo a 10 MB argument back (#1062)", () => {
  let root: string;
  beforeAll(() => {
    root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "inspa-mcp-quote-")));
    mkdirSync(path.join(root, "src"), { recursive: true });
    writeFileSync(path.join(root, "src", "App.tsx"), "export function App() {\n  return <div />;\n}\n");
    writeFileSync(path.join(root, "src", "tokens.css"), ":root { --brand: #00f; }\n");
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const ctx = () => ({ root });

  it("variants: 10 MB src, prompt and count", async () => {
    for (const args of [{ prompt: "x", src: BIG }, { prompt: BIG, src: "../outside.tsx:1" }, { prompt: "x", src: "src/App.tsx:2", count: BIG }]) {
      const r = await variantsTool.run(args, ctx());
      expect(r.isError).toBe(true);
      expectSmall(r);
    }
  }, 20_000);

  it.each(designSystemTools.map((t) => [t.name, t] as const))("%s: 10 MB query", async (_n, t) => {
    const r = await t.run({ query: BIG }, ctx());
    expectSmall(r);
    expect(textOf(r)).toMatch(/match/);
  }, 20_000);

  it("screenshot: 10 MB url (invalid, remote host, local path) and src", async () => {
    let launched = 0;
    const shot = createScreenshotTool({
      launch: async () => {
        launched++;
        throw new Error(`no browser for ${BIG}`);
      },
    });
    for (const url of [BIG, `http://${"a".repeat(1_000_000)}.example/`, `http://localhost:5173/${BIG}`]) {
      const r = await shot.run({ url }, ctx());
      expect(r.isError).toBe(true);
      expectSmall(r);
    }
    expect(launched).toBe(1); // only the local URL got as far as the browser
  }, 20_000);

  it.each([{ component: BIG }, { component: `Button${BIG}` }, { token: BIG }, { token: `--brand${BIG}` }])(
    "find_usages: 10 MB name %#",
    async (args) => {
      const findUsages = appMapTools.find((t) => t.name === "find_usages")!;
      const r = await findUsages.run(args, ctx());
      expectSmall(r);
      expect(textOf(r)).toMatch(/^No (component|token) named /);
    },
    20_000,
  );

  it("record_step: 10 MB unknown key, refused by the protocol schema without naming it in full", async () => {
    const r = await recordStepTool.run({ summary: "x", [BIG]: 1 }, ctx());
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/^Invalid arguments for record_step: /);
    expectSmall(r);
  }, 20_000);

  it("get_canvas: 10 MB unknown key", async () => {
    const getCanvas = appMapTools.find((t) => t.name === "get_canvas")!;
    const r = await getCanvas.run({ [BIG]: 1 }, ctx());
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/^Invalid arguments for get_canvas: /);
    expectSmall(r);
  }, 20_000);

  it("screenshot: 10 MB value in the colorScheme enum", async () => {
    const shot = createScreenshotTool({ launch: async () => { throw new Error("no browser"); } });
    const r = await shot.run({ colorScheme: BIG }, ctx());
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/^Invalid arguments for screenshot: /);
    expectSmall(r);
  }, 20_000);

  it.each(ALL_TOOLS.filter((t) => (MCP_TOOL_NAMES as readonly string[]).includes(t.name)).map((t) => [t.name, t] as const))(
    "%s: a 10 MB unknown key is refused without being echoed",
    async (_n, t) => {
      const r = await t.run({ [BIG]: 1 }, ctx());
      expect(r.isError).toBe(true);
      expectSmall(r);
    },
    20_000,
  );

  it("pick_option: 10 MB branch", async () => {
    const r = await pickVariantTool.run({ branch: `inspa/${BIG}-b` }, ctx());
    expect(r.isError).toBe(true);
    expectSmall(r);
  }, 20_000);

  it("check: 10 MB base ref", async () => {
    const repo = path.join(root, "repo");
    mkdirSync(repo, { recursive: true });
    const git = (...a: string[]) => execFileSync("git", a, { cwd: repo, stdio: "pipe" });
    git("init", "--quiet", "-b", "main");
    writeFileSync(path.join(repo, "a.css"), "a { color: red; }\n");
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", "init");
    const r = await checkTool.run({ base: BIG }, { root: repo });
    expect(r.isError).toBe(true);
    expectSmall(r);
  }, 20_000);

  describe("get_comments: 10 MB src filter and note fields from the Inspa server", () => {
    let server: Server;
    beforeAll(async () => {
      server = createServer((_req, res) => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ notes: [{ id: "a", n: 1, src: `${BIG}.tsx:1:1`, component: BIG, route: BIG, text: BIG, at: "" }] }));
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      mkdirSync(path.join(root, ".inspa"), { recursive: true });
      const { port } = server.address() as AddressInfo;
      writeFileSync(path.join(root, ".inspa", "server.json"), JSON.stringify({ url: `http://127.0.0.1:${port}`, pid: process.pid }));
    });
    afterAll(async () => {
      rmSync(path.join(root, ".inspa"), { recursive: true, force: true });
      await new Promise((r) => server.close(r));
    });
    it("lists and filters without quoting them in full", async () => {
      for (const args of [{}, { src: `${BIG}.tsx:1:1` }, { src: `${BIG}.tsx:2:2` }]) {
        const r = await notesTool.run(args, ctx());
        expect(r.isError).toBeFalsy();
        expectSmall(r);
      }
    }, 20_000);
  });

  describe("get_selection: 10 MB src from the Inspa server", () => {
    let server: Server;
    beforeAll(async () => {
      server = createServer((_req, res) => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ selection: { src: `${BIG}.tsx:1` } }));
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      mkdirSync(path.join(root, ".inspa"), { recursive: true });
      const { port } = server.address() as AddressInfo;
      writeFileSync(path.join(root, ".inspa", "server.json"), JSON.stringify({ url: `http://127.0.0.1:${port}`, pid: process.pid }));
    });
    afterAll(async () => {
      rmSync(path.join(root, ".inspa"), { recursive: true, force: true });
      await new Promise((r) => server.close(r));
    });
    it("refuses it without quoting it in full", async () => {
      const r = await selectionTool.run({}, ctx());
      expect(r.isError).toBe(true);
      expectSmall(r);
    }, 20_000);
  });
});
