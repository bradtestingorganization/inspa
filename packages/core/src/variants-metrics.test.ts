// Option metrics (#456, E15 › RN-13): the check pass's numbers for one option's diff, and the bundle size measurer.
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OptionMetricsSchema } from "@inspa/protocol";
import { checkDiff } from "./guardrails/offSystem.js";
import { bundleDelta, dirBytes, optionMetrics, viteBundleMeasurer } from "./variants-metrics.js";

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
