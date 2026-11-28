import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeServerInfo } from "../../selection-api.js";
import { NOT_RUNNING, NOTHING_SELECTED, tool } from "./selection.js";

const CARD = `import "./Card.css";

export function Card({ title }: { title: string }) {
  return (
    <section className="card">
      <h2 className="card__title">{title}</h2>
    </section>
  );
}
`;

const text = (r: { content: Array<{ type: string; text?: string }> }) => r.content.map((c) => c.text ?? "").join("\n");

let stub: Server | undefined;
const tmps: string[] = [];
afterEach(async () => {
  if (stub) await new Promise<void>((r) => stub!.close(() => r()));
  stub = undefined;
  for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A stub Inspa server answering GET /api/selection with `selection`. */
async function stubServer(selection: unknown): Promise<string> {
  stub = createServer((req, res) => {
    if (req.url === "/api/selection") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ selection }));
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => stub!.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;
}

function tmpRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), "inspa-mcp-sel-"));
  tmps.push(root);
  return root;
}

/** A tiny project: one component and one token file. */
function project(): string {
  const root = tmpRoot();
  mkdirSync(path.join(root, "src"), { recursive: true });
  writeFileSync(path.join(root, "src/Card.tsx"), CARD);
  writeFileSync(path.join(root, "src/tokens.css"), ":root {\n  --color-accent: #2b59ff;\n}\n");
  return root;
}

describe("MCP get_selection (#591)", () => {
  it("has an object schema and no SDK dependency", () => {
    expect(tool.name).toBe("get_selection");
    expect(tool.inputSchema.type).toBe("object");
  });

  it("without .inspa/server.json answers the hint as text, not an error", async () => {
    const root = tmpRoot();
    const r = await tool.run({}, { root });
    expect(r.isError).toBeFalsy();
    expect(text(r)).toBe(NOT_RUNNING);
  });

  it("with a stale server.json (nothing listening) answers the hint", async () => {
    const root = tmpRoot();
    await writeServerInfo(root, { url: "http://127.0.0.1:1", pid: process.pid });
    const r = await tool.run({}, { root });
    expect(r.isError).toBeFalsy();
    expect(text(r)).toBe(NOT_RUNNING);
  });

  it("says nothing is selected when the server has no selection", async () => {
    const root = project();
    await writeServerInfo(root, { url: await stubServer(null), pid: process.pid });
    const r = await tool.run({}, { root });
    expect(r.isError).toBeFalsy();
    expect(text(r)).toBe(NOTHING_SELECTED);
  });

  it("returns the selected element resolved to source, plus also", async () => {
    const url = await stubServer({
      src: "src/Card.tsx:6:7",
      component: "Card",
      also: ["src/Card.tsx:5:5"],
      page: "http://localhost:5173/",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    const root = project();
    await writeServerInfo(root, { url, pid: process.pid });
    const r = await tool.run({}, { root });
    expect(r.isError).toBeFalsy();
    const out = JSON.parse(text(r)) as Record<string, unknown>;
    expect(out).toMatchObject({
      src: "src/Card.tsx:6:7",
      file: "src/Card.tsx",
      line: 6,
      column: 7,
      component: { name: "Card", startLine: 3 },
      dataComponent: "Card",
      also: ["src/Card.tsx:5:5"],
      page: "http://localhost:5173/",
      surroundingStartLine: 1,
    });
    expect(out.surroundingSource).toMatch(/>\s*6 \| .*card__title/);
    expect((out.tokens as Array<{ name: string }>).some((t) => t.name === "--color-accent")).toBe(true);
  });

  it("reports a selection outside the project as an error result", async () => {
    const root = project();
    await writeServerInfo(root, { url: await stubServer({ src: "../../etc/passwd:1", also: [] }), pid: process.pid });
    const r = await tool.run({}, { root });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/outside the project root/);
  });
});
