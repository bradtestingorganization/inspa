import { mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { clearComponentCache, componentCatalog, componentDetail, componentScanParses, warmComponentScan } from "./components.js";

const invoices = fileURLToPath(new URL("../../../examples/ledgerly/", import.meta.url));
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function tempApp(): string {
  const d = mkdtempSync(path.join(tmpdir(), "inspa-catalog-cache-"));
  dirs.push(d);
  return d;
}

function write(root: string, rel: string, text: string): void {
  const f = path.join(root, rel);
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, text);
}

/** Bump a file's mtime without relying on the clock having ticked. */
function touch(file: string, text?: string): void {
  if (text !== undefined) writeFileSync(file, text);
  const t = new Date(Date.now() + 5_000);
  utimesSync(file, t, t);
}

/** A generated app: `n` component files plus `n` usage files, each rendering a few components. */
function generateApp(n: number): string {
  const root = tempApp();
  for (let i = 0; i < n; i++) {
    const dir = i % 3 === 0 ? "src/components/ui" : `src/features/f${i % 20}`;
    write(
      root,
      `${dir}/Comp${i}.tsx`,
      `import type { Tone } from "../../types";
export interface Comp${i}Props {
  /** Visual weight. */
  variant?: "primary" | "ghost" | "danger";
  tone: Tone;
  size: number;
  children?: React.ReactNode;
}
/** Generated component ${i}. */
export function Comp${i}({ variant = "primary", size, children }: Comp${i}Props) {
  return <div className={variant} data-size={size}>{children}</div>;
}
`,
    );
    write(
      root,
      `src/pages/p${i % 30}/Use${i}.tsx`,
      `import { Comp${i} } from "x";
function Use${i}() {
  return (
    <section>
      <Comp${i} variant="ghost" size={${i}} tone="warm" />
      <Comp${(i + 1) % n} size={1} tone="cool">x</Comp${(i + 1) % n}>
    </section>
  );
}
`,
    );
  }
  write(root, "src/types.ts", `export type Tone = "warm" | "cool";\n`);
  return root;
}

describe("component catalog cache (#958)", () => {
  it("matches an uncached scan on the example app", () => {
    clearComponentCache();
    const first = componentCatalog(invoices);
    const second = componentCatalog(invoices);
    clearComponentCache();
    expect(second).toEqual(first);
    expect(componentDetail(invoices, "StatusBadge")).toEqual(componentDetail(invoices, "StatusBadge"));
  });

  // Wall-clock ratios are noisy on a loaded CI runner (#1284), so the warm time is
  // the best of 3 calls and CI only asks for 2x; the deterministic check is that a
  // warm call re-parses nothing (componentScanParses below).
  it("benchmark: ~1,500 files, a warm call is 5x faster (2x on CI) and a touch re-parses one file", () => {
    const root = generateApp(750); // 750 components + 750 usage files + types
    clearComponentCache(root);

    let t = performance.now();
    const cold = componentCatalog(root);
    const coldMs = performance.now() - t;
    const parsed = componentScanParses(root);
    expect(parsed).toBe(1501);
    expect(cold).toHaveLength(750);

    let warm = cold;
    let warmMs = Infinity;
    for (let i = 0; i < 3; i++) {
      t = performance.now();
      warm = componentCatalog(root);
      warmMs = Math.min(warmMs, performance.now() - t);
    }
    process.stderr.write(`[#958] catalog of 1,501 files: cold ${coldMs.toFixed(0)} ms, warm ${warmMs.toFixed(0)} ms (${(coldMs / warmMs).toFixed(1)}x)\n`);
    expect(componentScanParses(root)).toBe(parsed);
    expect(warm).toEqual(cold);
    expect(warmMs * (process.env.CI ? 2 : 5)).toBeLessThan(coldMs);

    // Results equal an uncached scan.
    clearComponentCache(root);
    expect(componentCatalog(root)).toEqual(warm);
    const base = componentScanParses(root);

    // Touch one file: only it is re-parsed, and the change shows.
    touch(path.join(root, "src/components/ui/Comp0.tsx"), "export function Comp0({ a }: { a: string }) { return <i>{a}</i>; }\n");
    const after = componentCatalog(root);
    expect(componentScanParses(root)).toBe(base + 1);
    expect(after.find((c) => c.name === "Comp0")!.props.map((p) => p.name)).toEqual(["a"]);
    expect(after).toHaveLength(750);
  });

  it("drops deleted and renamed files, and picks up added ones", () => {
    const root = generateApp(5);
    clearComponentCache(root);
    expect(
      componentCatalog(root)
        .map((c) => c.name)
        .sort(),
    ).toEqual(["Comp0", "Comp1", "Comp2", "Comp3", "Comp4"]);

    rmSync(path.join(root, "src/components/ui/Comp3.tsx"));
    expect(componentCatalog(root).map((c) => c.name)).not.toContain("Comp3");
    expect(componentCatalog(root).find((c) => c.name === "Comp4")!.uses).toBe(2);

    mkdirSync(path.join(root, "src/features/f9"), { recursive: true });
    renameSync(path.join(root, "src/features/f1/Comp1.tsx"), path.join(root, "src/features/f9/Comp1.tsx"));
    const renamed = componentCatalog(root).find((c) => c.name === "Comp1")!;
    expect(renamed.file).toBe("src/features/f9/Comp1.tsx");
    expect(componentCatalog(root).filter((c) => c.name === "Comp1")).toHaveLength(1);

    write(root, "src/components/Fresh.tsx", "export const Fresh = () => <b />;\n");
    expect(componentCatalog(root).map((c) => c.name)).toContain("Fresh");
    expect(componentDetail(root, "Comp3")).toBeUndefined();
  });

  it("follows inspa.config.json shared dirs without a stale cache", () => {
    const root = generateApp(3);
    clearComponentCache(root);
    expect(componentCatalog(root).find((c) => c.name === "Comp1")!.shared).toBe(false);
    write(root, "inspa.config.json", JSON.stringify({ components: ["src/features"] }));
    const cat = componentCatalog(root);
    expect(cat.find((c) => c.name === "Comp1")!.shared).toBe(true);
    expect(cat.find((c) => c.name === "Comp0")!.shared).toBe(false);
    expect(cat[0]!.shared).toBe(true);
  });

  it("re-parses a component when a type module it imports changes", () => {
    const root = generateApp(2);
    clearComponentCache(root);
    expect(componentCatalog(root)[0]!.props.find((p) => p.name === "tone")!.values).toEqual(["warm", "cool"]);
    touch(path.join(root, "src/types.ts"), `export type Tone = "warm" | "cool" | "neutral";\n`);
    expect(componentCatalog(root)[0]!.props.find((p) => p.name === "tone")!.values).toEqual(["warm", "cool", "neutral"]);
  });

  it("returns copies: mutating a result does not change the next one", () => {
    const root = generateApp(2);
    clearComponentCache(root);
    componentCatalog(root)[0]!.props.length = 0;
    expect(componentCatalog(root)[0]!.props.length).toBeGreaterThan(0);
    componentDetail(root, "Comp0")!.callSites.length = 0;
    expect(componentDetail(root, "Comp0")!.callSites.length).toBeGreaterThan(0);
  });
});

describe("warmComponentScan (#1285)", () => {
  it("parses the project in slices, never holding the event loop for the whole scan, and the catalog then reads the cache", async () => {
    const root = generateApp(150); // 301 files
    clearComponentCache(root);
    // Something else that wants the event loop while the scan runs (a designer's text lookup).
    let ticks = 0;
    let longest = 0;
    let last = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      longest = Math.max(longest, now - last);
      last = now;
      ticks++;
    }, 0);
    last = performance.now();
    await warmComponentScan(root, 2);
    clearInterval(timer);
    expect(componentScanParses(root)).toBe(301);
    expect(ticks).toBeGreaterThan(1); // other work ran during the scan
    const parsed = componentScanParses(root);
    const cached = componentCatalog(root);
    expect(componentScanParses(root)).toBe(parsed); // nothing re-parsed
    clearComponentCache(root);
    expect(componentCatalog(root)).toEqual(cached); // same result as a scan of its own
    expect(longest).toBeLessThan(1000);
  });

  it("never throws on a folder that is not there", async () => {
    await expect(warmComponentScan(path.join(tmpdir(), "inspa-no-such-app-1285"))).resolves.toBeUndefined();
  });
});
