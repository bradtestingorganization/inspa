import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { drawsReact } from "./library-bundler.js";
import { createLibraryPreview } from "./library-preview.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-bundler-"));
  writeFileSync(path.join(root, "package.json"), JSON.stringify({ dependencies: { react: "19.0.0", next: "16.0.0" } }));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("previews in an app without Vite", () => {
  it("are for React apps that are installed, also a design whose packages are the app's", () => {
    expect(drawsReact(root)).toBe(false);
    mkdirSync(path.join(root, "node_modules/react-dom"), { recursive: true });
    expect(drawsReact(root)).toBe(true);
    const design = path.join(root, ".inspa/worktrees/designs/one");
    mkdirSync(design, { recursive: true });
    expect(drawsReact(design)).toBe(false);
    writeFileSync(path.join(design, "package.json"), JSON.stringify({ dependencies: { react: "19.0.0" } }));
    expect(drawsReact(design)).toBe(true);
    writeFileSync(path.join(design, "package.json"), JSON.stringify({ dependencies: { vue: "3.0.0" } }));
    expect(drawsReact(design)).toBe(false);
  });

  it("lend the app's styles, with its fonts through the same address, and nothing from elsewhere", async () => {
    mkdirSync(path.join(root, "node_modules/react-dom"), { recursive: true });
    const app: Server = createServer((_, res) => {
      res.writeHead(200, { "content-type": "text/css" });
      res.end("@font-face{src:url(../media/a.woff2)}");
    });
    await new Promise<void>((done) => app.listen(0, "127.0.0.1", done));
    const devUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}/`;
    const preview = createLibraryPreview({ root, devUrl });
    try {
      const own = (await preview.url())!;
      const css = await (await fetch(`${own}app?u=${encodeURIComponent(`${devUrl}css/a.css`)}`)).text();
      expect(css).toContain(`url("${own}app?u=${encodeURIComponent(`${devUrl}media/a.woff2`)}")`);
      const other = await fetch(`${own}app?u=${encodeURIComponent("http://127.0.0.1:1/secret")}`);
      expect(other.status).toBe(403);
    } finally {
      preview.close();
      app.close();
    }
  });
});
