import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeFileAtomic, writeFileAtomicSync } from "./atomic-write.js";
import { clearInspaWrites, inspaWroteAt, MAX_WRITE_MARKS, markInspaWrite, WRITE_MARK_TTL_MS } from "./write-marks.js";

const dirs: string[] = [];
afterEach(() => {
  clearInspaWrites();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("Inspa's write marks (#12, file.changed by)", () => {
  it("marks a file the atomic writers land, by its absolute path", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "inspa-marks-"));
    dirs.push(dir);
    const before = Date.now();
    await writeFileAtomic(path.join(dir, "a.ts"), "a");
    writeFileAtomicSync(path.join(dir, "b.ts"), "b");
    expect(readFileSync(path.join(dir, "a.ts"), "utf8")).toBe("a");
    expect(inspaWroteAt(path.join(dir, "a.ts"))).toBeGreaterThanOrEqual(before);
    expect(inspaWroteAt(path.join(dir, "sub", "..", "b.ts"))).toBeGreaterThanOrEqual(before);
    expect(inspaWroteAt(path.join(dir, "c.ts"))).toBeUndefined();
  });

  it("keeps the newest mark of a file, and forgets marks once they are old", () => {
    markInspaWrite("/p/src/App.tsx", 1000);
    markInspaWrite("/p/src/App.tsx", 2000);
    expect(inspaWroteAt("/p/src/App.tsx", 2500)).toBe(2000);
    expect(inspaWroteAt("/p/src/App.tsx", 2000 + WRITE_MARK_TTL_MS + 1)).toBeUndefined();
  });

  it("remembers at most MAX_WRITE_MARKS files, dropping the oldest", () => {
    for (let i = 0; i <= MAX_WRITE_MARKS; i++) markInspaWrite(`/p/f${i}.ts`, 1000 + i);
    expect(inspaWroteAt("/p/f0.ts", 1000 + MAX_WRITE_MARKS)).toBeUndefined();
    expect(inspaWroteAt("/p/f1.ts", 1000 + MAX_WRITE_MARKS)).toBe(1001);
    expect(inspaWroteAt(`/p/f${MAX_WRITE_MARKS}.ts`, 1000 + MAX_WRITE_MARKS)).toBe(1000 + MAX_WRITE_MARKS);
  });

  it("shares one store with every copy of the module in the process", () => {
    markInspaWrite("/p/shared.ts", 5000);
    const store = (globalThis as Record<symbol, { at: Map<string, number> } | undefined>)[Symbol.for("inspa.writeMarks")];
    expect(store?.at.get(path.resolve("/p/shared.ts"))).toBe(5000);
  });
});
