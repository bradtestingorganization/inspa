// Option metrics (#456, E15 › RN-13): the check pass's numbers for one option's diff, and the bundle size measurer.
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OptionMetricsSchema } from "@inspa/protocol";
import { checkDiff } from "./guardrails/offSystem.js";
import {
  appBundleMeasurer,
  bundleDelta,
  dirBytes,
  lcpDelta,
  median,
  nextBundleMeasurer,
  optionMetrics,
  pageLcp,
  serveStatic,
  viteBundleMeasurer,
  viteLcpMeasurer,
  type LcpBrowser,
} from "./variants-metrics.js";

const tokens = [
  { name: "--color-ink", value: "#1c1b18" },
  { name: "--color-paper", value: "#ffffff" },
  { name: "--space-2", value: "8px" },
];

const before = { "src/Card.tsx": 'export const Card = () => <div className="card">Hi</div>;\n' };

describe("optionMetrics", () => {
  it("scores an on-system change 100% with no issues", async () => {
    const after = { "src/Card.tsx": 'export const Card = () => <div className="card" style={{ padding: "var(--space-2)" }}>Hi</div>;\n' };
    const m = OptionMetricsSchema.parse(
      await optionMetrics({ root: "/x", files: ["src/Card.tsx"], before, after, findings: checkDiff({ before, after, tokens }), tokens }),
    );
    expect(m).toMatchObject({ onSystem: 1, a11yFindings: 0, contrastIssues: 0, blocking: 0 });
    expect(m.score).toEqual({ tokens: 1, components: 0, raw: 0, share: 1 });
    expect("bundleDeltaBytes" in m).toBe(false);
  });

  it("counts raw values, a contrast pair below AA and an image without alt, each once", async () => {
    const after = {
      "src/Card.tsx":
        'export const Card = () => <div className="card" style={{ padding: "13px", color: "#aaaaaa", background: "#ffffff" }}><img src="/a.png" />Hi</div>;\n',
    };
    const findings = checkDiff({ before, after, tokens });
    const m = await optionMetrics({ root: "/x", files: ["src/Card.tsx"], before, after, findings, tokens });
    expect(m.contrastIssues).toBe(1);
    expect(m.a11yFindings).toBe(1);
    expect(m.onSystem).toBe(0);
    expect(m.score?.raw).toBeGreaterThan(0);
    expect(m.blocking).toBeGreaterThanOrEqual(3);
  });

  it("leaves onSystem out when the option changed no values", async () => {
    const after = { "src/Card.tsx": 'export const Card = () => <div className="card">Hello</div>;\n' };
    const m = await optionMetrics({ root: "/x", files: ["src/Card.tsx"], before, after, findings: [], tokens });
    expect("onSystem" in m).toBe(false);
    expect(m.score).toEqual({ tokens: 0, components: 0, raw: 0 });
  });
});

describe("bundle size", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "inspa-bundle-test-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("bundleDelta is only there when both sides were measured", () => {
    expect(bundleDelta(1200, 1000)).toBe(200);
    expect(bundleDelta(900, 1000)).toBe(-100);
    expect(bundleDelta(undefined, 1000)).toBeUndefined();
    expect(bundleDelta(1000, undefined)).toBeUndefined();
  });

  it("dirBytes adds up files and leaves source maps out", async () => {
    await mkdir(path.join(dir, "assets"));
    await writeFile(path.join(dir, "index.html"), "12345");
    await writeFile(path.join(dir, "assets", "a.js"), "123");
    await writeFile(path.join(dir, "assets", "a.js.map"), "1234567890");
    expect(await dirBytes(dir)).toBe(8);
  });

  it("viteBundleMeasurer leaves an app that isn't Vite unmeasured", async () => {
    await writeFile(path.join(dir, "package.json"), JSON.stringify({ name: "x", dependencies: { react: "19" } }));
    expect(await viteBundleMeasurer()(dir)).toBeUndefined();
    expect(await viteBundleMeasurer()(path.join(dir, "missing"))).toBeUndefined();
  });

  it("viteBundleMeasurer builds the demo app (Ledgerly) into a temp folder and returns its size", async () => {
    const app = fileURLToPath(new URL("../../../examples/ledgerly", import.meta.url));
    const bytes = await viteBundleMeasurer()(app);
    expect(typeof bytes).toBe("number");
    expect(bytes).toBeGreaterThan(10_000);
  }, 90_000);
});

/**
 * A Next app with a stand-in `next` CLI (the repo doesn't install Next): `next build` writes `.next/static` chunks the
 * size of `app/page.tsx`, plus a source map and a server file that must not count, and logs its cwd and arguments.
 */
async function fakeNextApp(dir: string, version: string, opts: { fail?: boolean } = {}): Promise<{ app: string; log: string }> {
  const app = path.join(dir, "web");
  const log = path.join(dir, "next-calls.log");
  const bin = path.join(app, "node_modules", "next", "dist", "bin");
  await mkdir(bin, { recursive: true });
  await mkdir(path.join(app, "app"), { recursive: true });
  await mkdir(path.join(app, ".next", "dev"), { recursive: true });
  await writeFile(path.join(app, ".next", "dev", "stale.js"), "dev server output, never measured");
  await writeFile(path.join(app, "package.json"), JSON.stringify({ name: "web", dependencies: { next: version, react: "19" } }));
  await writeFile(path.join(app, "node_modules", "next", "package.json"), JSON.stringify({ name: "next", version }));
  await writeFile(path.join(app, "app", "page.tsx"), "export default () => <main>12345</main>;\n");
  await writeFile(
    path.join(bin, "next"),
    `const fs = require("node:fs"), path = require("node:path");
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2), sawDev: fs.existsSync(".next/dev"), nm: fs.lstatSync("node_modules").isSymbolicLink() }) + "\\n");
${opts.fail ? "process.exit(1);" : ""}
const page = fs.readFileSync("app/page.tsx", "utf8");
fs.mkdirSync(".next/static/chunks", { recursive: true });
fs.mkdirSync(".next/server", { recursive: true });
fs.writeFileSync(".next/static/chunks/page.js", page);
fs.writeFileSync(".next/static/chunks/page.js.map", "x".repeat(500));
fs.writeFileSync(".next/server/page.js", "x".repeat(900));
`,
  );
  return { app, log };
}

async function calls(log: string): Promise<{ cwd: string; args: string[]; sawDev: boolean; nm: boolean }[]> {
  return (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as { cwd: string; args: string[]; sawDev: boolean; nm: boolean });
}

describe("nextBundleMeasurer", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await realpath(await mkdtemp(path.join(tmpdir(), "inspa-bundle-next-test-")));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("builds a copy of the app outside it, with node_modules linked in, and returns the bytes of .next/static", async () => {
    const { app, log } = await fakeNextApp(dir, "15.3.0");
    const page = await readFile(path.join(app, "app", "page.tsx"), "utf8");
    expect(await nextBundleMeasurer()(app)).toBe(Buffer.byteLength(page));
    const [call] = await calls(log);
    expect(call?.args).toEqual(["build"]);
    expect(call?.cwd.startsWith(app)).toBe(false);
    expect(call?.sawDev).toBe(false); // the running dev server's .next is never copied
    expect(call?.nm).toBe(true);
    // the app (the option's worktree) is untouched: its dev output is still there, no build output was added
    expect(existsSync(path.join(app, ".next", "dev", "stale.js"))).toBe(true);
    expect(existsSync(path.join(app, ".next", "static"))).toBe(false);
    // the temp copy is gone
    expect(existsSync(call?.cwd ?? "")).toBe(false);
  });

  it("measures a changed option bigger than its base", async () => {
    const { app } = await fakeNextApp(dir, "15.3.0");
    const base = await nextBundleMeasurer()(app);
    await writeFile(path.join(app, "app", "page.tsx"), "export default () => <main>12345, and a longer page</main>;\n");
    const option = await nextBundleMeasurer()(app);
    expect(bundleDelta(option, base)).toBe(", and a longer page".length);
  });

  it("builds Next 16 and later with --webpack", async () => {
    const { app, log } = await fakeNextApp(dir, "16.0.1");
    expect(typeof (await nextBundleMeasurer()(app))).toBe("number");
    expect((await calls(log))[0]?.args).toEqual(["build", "--webpack"]);
  });

  it("leaves the size out when the build fails, Next isn't installed, or the app isn't Next", async () => {
    const { app } = await fakeNextApp(dir, "15.3.0", { fail: true });
    expect(await nextBundleMeasurer()(app)).toBeUndefined();
    await rm(path.join(app, "node_modules"), { recursive: true, force: true });
    expect(await nextBundleMeasurer()(app)).toBeUndefined();
    await writeFile(path.join(app, "package.json"), JSON.stringify({ name: "web", dependencies: { vite: "7" } }));
    expect(await nextBundleMeasurer()(app)).toBeUndefined();
  });

  it("appBundleMeasurer measures a Next app with Next, and an app that is neither Next nor Vite not at all", async () => {
    const { app, log } = await fakeNextApp(dir, "15.3.0");
    expect(typeof (await appBundleMeasurer()(app))).toBe("number");
    expect(await calls(log)).toHaveLength(1);
    await writeFile(path.join(app, "package.json"), JSON.stringify({ name: "web", dependencies: { react: "19" } }));
    expect(await appBundleMeasurer()(app)).toBeUndefined();
  });

  it("appBundleMeasurer measures the demo app (Ledgerly, Vite)", async () => {
    const ledgerly = fileURLToPath(new URL("../../../examples/ledgerly", import.meta.url));
    expect(await appBundleMeasurer()(ledgerly)).toBeGreaterThan(10_000);
  }, 90_000);
});

// The real-browser LCP tests need Playwright's Chromium; skipped where it isn't installed (as in the vitest CI job).
const chromiumAvailable = await (async () => {
  try {
    const { chromium } = await import("playwright");
    return existsSync(chromium.executablePath());
  } catch {
    return false;
  }
})();

describe("LCP (lcpDeltaMs)", () => {
  const ledgerly = fileURLToPath(new URL("../../../examples/ledgerly", import.meta.url));
  const launchChromium = async (): Promise<LcpBrowser> => {
    const { chromium } = await import("playwright");
    return chromium.launch({ headless: true });
  };

  it("lcpDelta is with minus without to 0.1 ms, absent (never 0) when either side is unmeasured", () => {
    expect(lcpDelta(132.46, 100)).toBe(32.5);
    expect(lcpDelta(90, 100)).toBe(-10);
    expect(lcpDelta(undefined, 100)).toBeUndefined();
    expect(lcpDelta(100, undefined)).toBeUndefined();
  });

  it("median takes the middle load", () => {
    expect(median([])).toBeUndefined();
    expect(median([300, 100, 200])).toBe(200);
    expect(median([100, 400, 200, 300])).toBe(250);
  });

  it("serveStatic serves the build, answers unknown paths with index.html, and never leaves its folder", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "inspa-static-"));
    try {
      await writeFile(path.join(dir, "index.html"), "<p>home</p>");
      await mkdir(path.join(dir, "assets"));
      await writeFile(path.join(dir, "assets", "a.js"), "1");
      const s = await serveStatic(dir);
      try {
        const js = await fetch(`${s.url}assets/a.js`);
        expect(js.headers.get("content-type")).toContain("javascript");
        expect(await js.text()).toBe("1");
        expect(await (await fetch(`${s.url}invoices/42`)).text()).toBe("<p>home</p>");
        expect(await (await fetch(`${s.url}..%2f..%2fetc%2fpasswd`)).text()).toBe("<p>home</p>");
      } finally {
        await s.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(!chromiumAvailable)(
    "pageLcp reads a real page's LCP in a browser, the median of the loads",
    async () => {
      const dir = await mkdtemp(path.join(tmpdir(), "inspa-lcp-page-"));
      const browser = await launchChromium();
      const s = await (async () => {
        await writeFile(path.join(dir, "index.html"), "<!doctype html><h1 style='font-size:64px'>Invoices due this week</h1>");
        return serveStatic(dir);
      })();
      try {
        const lcp = await pageLcp(browser, s.url, { runs: 3 });
        expect(typeof lcp).toBe("number");
        expect(lcp).toBeGreaterThan(0);
        expect(lcp).toBeLessThan(10_000);
      } finally {
        await s.close();
        await browser.close();
        await rm(dir, { recursive: true, force: true });
      }
    },
    60_000,
  );

  it.skipIf(!chromiumAvailable)(
    "viteLcpMeasurer measures the demo app's production build (Ledgerly) in a browser",
    async () => {
      let launched = 0;
      const lcp = await viteLcpMeasurer({ launch: async () => (launched++, launchChromium()) })(ledgerly);
      expect(launched).toBe(1);
      expect(typeof lcp).toBe("number");
      expect(lcp).toBeGreaterThan(0);
    },
    120_000,
  );

  it("viteLcpMeasurer leaves the LCP out when no browser can run, or the app isn't Vite", async () => {
    expect(await viteLcpMeasurer({ launch: async () => undefined })(ledgerly)).toBeUndefined();
    const dir = await mkdtemp(path.join(tmpdir(), "inspa-lcp-novite-"));
    try {
      await writeFile(path.join(dir, "package.json"), JSON.stringify({ name: "x", dependencies: { react: "19" } }));
      let launched = 0;
      expect(await viteLcpMeasurer({ launch: async () => (launched++, launchChromium()) })(dir)).toBeUndefined();
      expect(launched).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it("the default launcher never starts a browser unless the daemon asked for one (a unit test does not)", async () => {
    expect(await viteLcpMeasurer()(ledgerly)).toBeUndefined();
  }, 120_000);
});
