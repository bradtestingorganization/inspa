import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CheckFindingSchema } from "@inspa/protocol";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkStep, retryNote } from "./check-pass.js";
import { checkTypes, newErrors, readTypes, TYPE_CHECK_NAME, typeCheck } from "./check-types.js";

/** The built module: only it has the worker file beside it. */
const BUILT = new URL("../../dist/edit/check-types.js", import.meta.url);

const TSCONFIG = JSON.stringify({
  compilerOptions: { target: "ES2022", module: "ESNext", moduleResolution: "Bundler", strict: true, noEmit: true, skipLibCheck: true, types: [] },
  include: ["src"],
});

const GOOD = `export function total(rows: number[]): number {\n  return rows.reduce((a, b) => a + b, 0);\n}\n`;
const BAD_LINE = `const fakeTypeError: number = "inspa";`;

let root = "";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "inspa-check-types-"));
  await mkdir(join(root, "src"), { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const step = (file: string, before: string | undefined, after: string) => ({
  root,
  files: [file],
  before: before === undefined ? {} : { [file]: before },
  after: { [file]: after },
});

describe("checkTypes (#1143, QH-1)", () => {
  it("blocks a type error the step adds, with the compiler's message and line", async () => {
    await writeFile(join(root, "tsconfig.json"), TSCONFIG);
    await writeFile(join(root, "src/total.ts"), GOOD);
    const findings = checkTypes(step("src/total.ts", GOOD, `${GOOD}${BAD_LINE}\n`));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ kind: "critic", by: TYPE_CHECK_NAME, blocking: true, file: "src/total.ts", line: 4 });
    expect(findings[0]!.message).toMatch(/^Type error TS2322: Type 'string' is not assignable to type 'number'/);
    for (const f of findings) expect(CheckFindingSchema.safeParse(f).success).toBe(true);
  });

  it("does not block an error the file already had, even when the step moves its line", async () => {
    await writeFile(join(root, "tsconfig.json"), TSCONFIG);
    const before = `${BAD_LINE}\n${GOOD}`;
    await writeFile(join(root, "src/total.ts"), before);
    const after = `// a comment the step added\n\n${before}export const label = "Total";\n`;
    expect(checkTypes(step("src/total.ts", before, after))).toEqual([]);
  });

  it("blocks a second copy of an error the file had once", () => {
    const e = { file: "a.ts", line: 1, code: 2322, message: "m" };
    expect(
      newErrors(
        [e],
        [
          { ...e, line: 3 },
          { ...e, line: 9 },
        ],
      ),
    ).toEqual([{ ...e, line: 9 }]);
  });

  it("checks a new file the step makes", async () => {
    await writeFile(join(root, "tsconfig.json"), TSCONFIG);
    const findings = checkTypes(step("src/new.tsx", undefined, `export const n: number = "x";\n`));
    expect(findings).toEqual([expect.objectContaining({ blocking: true, file: "src/new.tsx", line: 1 })]);
  });

  it("is quiet on a step that type-checks", async () => {
    await writeFile(join(root, "tsconfig.json"), TSCONFIG);
    await writeFile(join(root, "src/total.ts"), GOOD);
    expect(checkTypes(step("src/total.ts", GOOD, `${GOOD}export const zero: number = 0;\n`))).toEqual([]);
  });

  it("skips a JS-only step: no finding at all", async () => {
    await writeFile(join(root, "src/app.jsx"), "export const a = 1;\n");
    expect(checkTypes(step("src/app.jsx", "export const a = 1;\n", "export const a = 2;\n"))).toEqual([]);
    expect(checkTypes(step("src/app.css", "a{}", "b{}"))).toEqual([]);
  });

  it('a TypeScript file with no tsconfig is a non-blocking "couldn\'t check types"', async () => {
    await writeFile(join(root, "src/total.ts"), GOOD);
    const findings = checkTypes(step("src/total.ts", GOOD, `${GOOD}${BAD_LINE}\n`));
    expect(findings).toEqual([expect.objectContaining({ blocking: false, by: TYPE_CHECK_NAME })]);
    expect(findings[0]!.message).toMatch(/^Couldn't check types/);
  });

  it("over its budget, it never blocks", async () => {
    await writeFile(join(root, "tsconfig.json"), TSCONFIG);
    await writeFile(join(root, "src/total.ts"), GOOD);
    let t = 0;
    const findings = checkTypes(step("src/total.ts", GOOD, `${GOOD}${BAD_LINE}\n`), { budgetMs: 4000, now: () => (t += 5000) });
    expect(findings).toEqual([expect.objectContaining({ blocking: false, message: "Couldn't check types: it took over 4 s." })]);
  });

  it("finds the project through a solution-style tsconfig's references", async () => {
    await writeFile(join(root, "tsconfig.json"), JSON.stringify({ files: [], references: [{ path: "./tsconfig.app.json" }] }));
    await writeFile(join(root, "tsconfig.app.json"), TSCONFIG);
    await writeFile(join(root, "src/total.ts"), GOOD);
    const findings = checkTypes(step("src/total.ts", GOOD, `${GOOD}${BAD_LINE}\n`));
    expect(findings).toEqual([expect.objectContaining({ blocking: true, file: "src/total.ts" })]);
  });

  it("as a check-pass critic, a new type error fails the look and goes back in the retry note", async () => {
    await writeFile(join(root, "tsconfig.json"), TSCONFIG);
    await writeFile(join(root, "src/total.ts"), GOOD);
    const r = await checkStep({
      ...step("src/total.ts", GOOD, `${GOOD}${BAD_LINE}\n`),
      attempt: 1,
      findings: [],
      options: { critics: [typeCheck()] },
    });
    expect(r.passed).toBe(false);
    expect(retryNote(r)).toContain("src/total.ts line 4: Type error TS2322");
    expect(retryNote(r)).toContain("(from typescript)");
  });

  it("types read when a run starts are not read again by its check", async () => {
    await writeFile(join(root, "tsconfig.json"), TSCONFIG);
    await writeFile(join(root, "src/total.ts"), GOOD);
    readTypes(root, "src/total.ts");
    const read = vi.spyOn(ts.sys, "readFile");
    expect(checkTypes(step("src/total.ts", GOOD, `${GOOD}// Rounded up.\n`))).toEqual([]);
    expect(read.mock.calls.filter(([file]) => file.endsWith(".d.ts"))).toEqual([]);
    read.mockRestore();
  });

  it("type-checks the same step once when it is looked at twice", async () => {
    await writeFile(join(root, "tsconfig.json"), TSCONFIG);
    await writeFile(join(root, "src/total.ts"), GOOD);
    let calls = 0;
    // The first check reads the clock three times; from the fourth read on it jumps 10 s a read, so a re-check is over budget.
    const critic = typeCheck({ now: () => (++calls > 3 ? calls * 10_000 : 0) });
    const input = { ...step("src/total.ts", GOOD, `${GOOD}${BAD_LINE}\n`), attempt: 1 };
    const once = await critic.review(input);
    expect(once).toEqual([expect.objectContaining({ blocking: true })]);
    expect(await critic.review({ ...input, attempt: 1 })).toBe(once);
    // A different step is checked again.
    const other = await critic.review({ ...step("src/total.ts", GOOD, `${GOOD}export const z: number = 0;\n`), attempt: 1 });
    expect(other).toEqual([expect.objectContaining({ blocking: false, message: "Couldn't check types: it took over 4 s." })]);
  });

  it.skipIf(!existsSync(new URL("./check-types-worker.js", BUILT)))("runs in a thread of its own, so the server keeps answering", async () => {
    await writeFile(join(root, "tsconfig.json"), TSCONFIG);
    await writeFile(join(root, "src/total.ts"), GOOD);
    const built = (await import(/* @vite-ignore */ BUILT.href)) as { typeCheck: typeof typeCheck };
    const critic = built.typeCheck({ budgetMs: 30_000 });
    let last = performance.now();
    let longest = 0;
    const beat = setInterval(() => {
      longest = Math.max(longest, performance.now() - last);
      last = performance.now();
    }, 5);
    const findings = await critic.review({ ...step("src/total.ts", GOOD, `${GOOD}${BAD_LINE}\n`), attempt: 1 });
    clearInterval(beat);
    expect(findings).toEqual([expect.objectContaining({ blocking: true, file: "src/total.ts", line: 4 })]);
    expect(longest).toBeLessThan(150);
  });
});
