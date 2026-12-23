import { mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getFreePort } from "@inspa/core";
import { detectFramework, findNextConfig, frameworkDevServer, parseLocalUrl } from "./devserver.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "inspa-detect-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const pkg = (deps: Record<string, Record<string, string>>) =>
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "app", scripts: { dev: "x" }, ...deps }));

describe("detectFramework", () => {
  it("vite only", () => {
    writeFileSync(join(dir, "vite.config.ts"), "export default {}\n");
    pkg({ devDependencies: { vite: "^5.0.0" } });
    expect(detectFramework(dir)).toBe("vite");
  });

  it.each(["js", "mjs", "ts", "cjs"])("next config only (next.config.%s)", (ext) => {
    writeFileSync(join(dir, `next.config.${ext}`), "export default {}\n");
    expect(detectFramework(dir)).toBe("next");
    expect(findNextConfig(dir)).toBe(join(dir, `next.config.${ext}`));
  });

  it("next dependency only", () => {
    pkg({ dependencies: { next: "15.0.0", react: "19.0.0" } });
    expect(detectFramework(dir)).toBe("next");
    expect(findNextConfig(dir)).toBeUndefined();
  });

  it("next as a devDependency", () => {
    pkg({ devDependencies: { next: "14.2.0" } });
    expect(detectFramework(dir)).toBe("next");
  });

  it("vite wins when both are present", () => {
    writeFileSync(join(dir, "vite.config.mjs"), "export default {}\n");
    writeFileSync(join(dir, "next.config.js"), "module.exports = {}\n");
    pkg({ dependencies: { next: "15.0.0" } });
    expect(detectFramework(dir)).toBe("vite");
  });

  it("neither", () => {
    expect(detectFramework(dir)).toBeNull();
    pkg({ dependencies: { react: "19.0.0" } });
    expect(detectFramework(dir)).toBeNull();
    writeFileSync(join(dir, "package.json"), "{ not json");
    expect(detectFramework(dir)).toBeNull();
  });

  it("only reads files", () => {
    pkg({ dependencies: { next: "15.0.0" } });
    detectFramework(dir);
    expect(readdirSync(dir)).toEqual(["package.json"]);
  });
});

describe("parseLocalUrl: Next.js ready lines", () => {
  it("Next 15", () => {
    const out = "\n> app@0.1.0 dev\n> next dev\n\n   ▲ Next.js 15.0.3\n   - Local:        http://localhost:3000\n   - Network:      http://192.168.1.4:3000\n\n ✓ Starting...\n ✓ Ready in 1234ms\n";
    expect(parseLocalUrl(out)).toBe("http://localhost:3000");
  });

  it("Next 15 with Turbopack and colours", () => {
    const out = "   \u001b[1m\u001b[38;2;173;127;168m▲ Next.js 15.1.0\u001b[39m\u001b[22m (Turbopack)\n   - Local:        \u001b[36mhttp://localhost:3001\u001b[39m\n";
    expect(parseLocalUrl(out)).toBe("http://localhost:3001");
  });

  it("Next 14", () => {
    const out = "  ▲ Next.js 14.2.5\n  - Local:        http://localhost:3000\n\n ✓ Starting...\n ✓ Ready in 2.1s\n";
    expect(parseLocalUrl(out)).toBe("http://localhost:3000");
  });

  it("older Next (12/13) 'ready - started server on' line", () => {
    expect(parseLocalUrl("ready - started server on 0.0.0.0:3000, url: http://localhost:3000\n")).toBe("http://localhost:3000");
    expect(parseLocalUrl("\u001b[32mready\u001b[39m - started server on [::]:3002, url: http://localhost:3002\n")).toBe(
      "http://localhost:3002",
    );
  });

  it("nothing before the ready line", () => {
    expect(parseLocalUrl("   ▲ Next.js 15.0.3\n")).toBeUndefined();
    expect(parseLocalUrl("event - compiled client and server successfully")).toBeUndefined();
  });
});

describe("frameworkDevServer: per-worktree starter for options (#1083, next)", () => {
  const fake = (name: string, calls: string[]) => async ({ cwd }: { cwd: string }) => {
    calls.push(`${name}:${cwd}`);
    return { url: name, stop: async () => undefined };
  };

  it("starts next for a Next worktree and vite otherwise", async () => {
    const calls: string[] = [];
    const start = frameworkDevServer({ vite: fake("vite", calls), next: fake("next", calls) });
    pkg({ dependencies: { next: "15.0.0" } });
    const viteDir = mkdtempSync(join(tmpdir(), "inspa-detect-vite-"));
    try {
      writeFileSync(join(viteDir, "vite.config.ts"), "export default {}\n");
      expect((await start({ cwd: dir, port: 1 })).url).toBe("next");
      expect((await start({ cwd: viteDir, port: 2 })).url).toBe("vite");
      expect(calls).toEqual([`next:${dir}`, `vite:${viteDir}`]);
    } finally {
      rmSync(viteDir, { recursive: true, force: true });
    }
  });

  it("falls back to the vite starter when no framework is detected", async () => {
    const calls: string[] = [];
    const start = frameworkDevServer({ vite: fake("vite", calls), next: fake("next", calls) });
    expect((await start({ cwd: dir, port: 1 })).url).toBe("vite");
  });

  // A stand-in for `next dev`: rejects unknown flags (like Vite's --strictPort) the way next does,
  // serves on --port/-p, and writes its build dir under its own cwd.
  const FAKE_NEXT = `
const http = require("node:http"), fs = require("node:fs"), path = require("node:path");
const a = process.argv.slice(2); let port = 3000;
for (let i = 0; i < a.length; i++) {
  if (a[i] === "--port" || a[i] === "-p") port = Number(a[++i]);
  else { console.error("error: unknown option '" + a[i] + "'"); process.exit(1); }
}
fs.mkdirSync(path.join(process.cwd(), ".next"), { recursive: true });
http.createServer((q, r) => r.end("next:" + process.cwd())).listen(port, () => console.log("  - Local: http://localhost:" + port));
`;

  it("gives the port as PORT when the dev script starts other programs next to next", async () => {
    // A stand-in for a script that hands its arguments to each program it starts: one of them takes none.
    writeFileSync(
      join(dir, "dev.cjs"),
      `if (process.argv.length > 3) process.exit(1);\nrequire("node:http").createServer((q, r) => r.end("up")).listen(Number(process.env.PORT));\n`,
    );
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "app", scripts: { dev: "node dev.cjs --parallel" }, dependencies: { next: "16.0.0" } }));
    const server = await frameworkDevServer()({ cwd: dir, port: await getFreePort() });
    try {
      expect(await (await fetch(server.url)).text()).toBe("up");
    } finally {
      await server.stop();
    }
  });

  it("two Next option worktrees get two next dev servers on distinct ports, both reachable, stopped on cleanup", async () => {
    // realpath: on macOS tmpdir() is under /var, a symlink to /private/var, and the server reports its real cwd (#1276).
    const roots = [0, 1].map(() => realpathSync(mkdtempSync(join(tmpdir(), "inspa-next-opt-"))));
    const servers: Awaited<ReturnType<ReturnType<typeof frameworkDevServer>>>[] = [];
    try {
      for (const r of roots) {
        writeFileSync(join(r, "fake-next.cjs"), FAKE_NEXT);
        writeFileSync(
          join(r, "package.json"),
          JSON.stringify({ name: "next-app", scripts: { dev: "node fake-next.cjs" }, dependencies: { next: "15.0.0" } }),
        );
      }
      const start = frameworkDevServer();
      const ports = [await getFreePort(), await getFreePort()];
      for (let i = 0; i < 2; i++) servers.push(await start({ cwd: roots[i]!, port: ports[i]! }));
      expect(servers[0]!.url).not.toBe(servers[1]!.url);
      for (let i = 0; i < 2; i++) {
        expect(servers[i]!.url).toBe(`http://localhost:${ports[i]}/`);
        expect(await (await fetch(servers[i]!.url)).text()).toBe(`next:${roots[i]}`);
        expect(readdirSync(roots[i]!)).toContain(".next");
      }
      await Promise.all(servers.map((s) => s.stop()));
      for (const s of servers) await expect(fetch(s.url)).rejects.toThrow();
    } finally {
      await Promise.all(servers.map((s) => s.stop()));
      for (const r of roots) rmSync(r, { recursive: true, force: true });
    }
  }, 30_000);
});
