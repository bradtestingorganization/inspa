import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MoveEditError, moveJsxElement, moveNeedsAgent, rewriteJsxMove } from "./move.js";

/** 1-based line/column of the first occurrence of `needle`. */
function at(code: string, needle: string): { line: number; column: number } {
  const i = code.indexOf(needle);
  if (i < 0) throw new Error(`no ${needle}`);
  const before = code.slice(0, i);
  return { line: before.split("\n").length, column: i - (before.lastIndexOf("\n") + 1) + 1 };
}

const TOOLBAR = `export function Page() {
  return (
    <Header
      actions={
        <>
          <Button variant="secondary">Export</Button>
          <Button>New invoice</Button>
        </>
      }
    />
  );
}
`;

function reason(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    if (e instanceof MoveEditError) return e.reason;
    throw e;
  }
  return undefined;
}

describe("rewriteJsxMove", () => {
  it("swaps two buttons in a fragment, keeping indentation and the rest of the file", () => {
    const out = rewriteJsxMove(TOOLBAR, "Page.tsx", at(TOOLBAR, "<Button variant"), at(TOOLBAR, "<Button>New"), "after");
    expect(out.code).toBe(TOOLBAR.replace(
      `          <Button variant="secondary">Export</Button>\n          <Button>New invoice</Button>\n`,
      `          <Button>New invoice</Button>\n          <Button variant="secondary">Export</Button>\n`,
    ));
    // Where the moved element starts now.
    expect(out).toMatchObject({ line: 7, column: 11, tag: "Button", targetTag: "Button" });
    expect(out.code.split("\n")[6]!.slice(10)).toMatch(/^<Button variant/);
  });

  it("moves an element before an earlier sibling, and back again", () => {
    const moved = rewriteJsxMove(TOOLBAR, "Page.tsx", at(TOOLBAR, "<Button>New"), at(TOOLBAR, "<Button variant"), "before");
    expect(moved.code.indexOf("New invoice")).toBeLessThan(moved.code.indexOf("Export"));
    expect(moved).toMatchObject({ line: 6, column: 11 });
    const back = rewriteJsxMove(moved.code, "Page.tsx", at(moved.code, "<Button>New"), at(moved.code, "<Button variant"), "after");
    expect(back.code).toBe(TOOLBAR);
  });

  it("moves a multi-line element into a neighbouring container, re-indented", () => {
    const code = `function Card() {
  return (
    <div>
      <section>
        <h2>Title</h2>
      </section>
      <aside>
        <ul>
          <li>
            One
          </li>
        </ul>
      </aside>
    </div>
  );
}
`;
    const out = rewriteJsxMove(code, "Card.tsx", at(code, "<li>"), at(code, "<h2>"), "after");
    expect(out.code).toContain(`      <section>
        <h2>Title</h2>
        <li>
          One
        </li>
      </section>`);
    expect(out.code).toContain(`        <ul>
        </ul>`);
    expect(out).toMatchObject({ line: 6, column: 9 });
  });

  it("moves elements that share a line, with their separator", () => {
    const code = `const x = <p><a href="1">A</a> <b>B</b> <i>C</i></p>;\n`;
    expect(rewriteJsxMove(code, "x.tsx", at(code, "<a"), at(code, "<i>"), "after").code).toBe(
      `const x = <p><b>B</b> <i>C</i> <a href="1">A</a></p>;\n`,
    );
    expect(rewriteJsxMove(code, "x.tsx", at(code, "<i>"), at(code, "<a"), "before").code).toBe(
      `const x = <p><i>C</i> <a href="1">A</a> <b>B</b></p>;\n`,
    );
  });

  it("refuses an element rendered by .map: reorder the data instead", () => {
    const code = `export const L = ({ items }) => (
  <ul>
    <li>Head</li>
    {items.map((i) => (
      <li key={i}>{i}</li>
    ))}
  </ul>
);
`;
    expect(reason(() => rewriteJsxMove(code, "L.jsx", at(code, "<li key"), at(code, "<li>Head"), "before"))).toBe("list");
    expect(reason(() => rewriteJsxMove(code, "L.jsx", at(code, "<li>Head"), at(code, "<li key"), "after"))).toBe("list");
  });

  it("hands conditional elements, other functions and mixed layouts to the agent", () => {
    const cond = `const A = ({ on }) => (
  <div>
    <span>One</span>
    {on && <span>Two</span>}
  </div>
);
const B = () => (
  <div>
    <em>Three</em>
  </div>
);
`;
    expect(reason(() => rewriteJsxMove(cond, "A.jsx", at(cond, "<span>Two"), at(cond, "<span>One"), "before"))).toBe("expression");
    expect(reason(() => rewriteJsxMove(cond, "A.jsx", at(cond, "<span>One"), at(cond, "<em>"), "after"))).toBe("scope");
    const mixed = `const C = () => (
  <div>
    <a>1</a> <b>2</b>
    <i>3</i>
  </div>
);
`;
    expect(reason(() => rewriteJsxMove(mixed, "C.jsx", at(mixed, "<a>"), at(mixed, "<i>"), "after"))).toBe("mixed");
    for (const r of ["expression", "scope", "mixed", "cross-file"]) expect(moveNeedsAgent(r)).toBe(true);
    for (const r of ["list", "not-found", "unchanged", "nested"]) expect(moveNeedsAgent(r)).toBe(false);
  });

  it("refuses no-op, nested and missing targets", () => {
    expect(reason(() => rewriteJsxMove(TOOLBAR, "Page.tsx", at(TOOLBAR, "<Button variant"), at(TOOLBAR, "<Button>New"), "before"))).toBe(
      "unchanged",
    );
    expect(reason(() => rewriteJsxMove(TOOLBAR, "Page.tsx", at(TOOLBAR, "<Button>New"), at(TOOLBAR, "<Button variant"), "after"))).toBe(
      "unchanged",
    );
    expect(reason(() => rewriteJsxMove(TOOLBAR, "Page.tsx", at(TOOLBAR, "<Header"), at(TOOLBAR, "<Button>New"), "after"))).toBe("nested");
    expect(reason(() => rewriteJsxMove(TOOLBAR, "Page.tsx", { line: 1, column: 1 }, at(TOOLBAR, "<Button>New"), "after"))).toBe("not-found");
  });
});

describe("moveJsxElement (on disk)", () => {
  let dir = "";
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("writes the move and returns the diff and the new call site", async () => {
    dir = await mkdtemp(join(tmpdir(), "inspa-move-"));
    await mkdir(join(dir, "src"));
    await writeFile(join(dir, "src", "Page.tsx"), TOOLBAR);
    const a = at(TOOLBAR, "<Button variant");
    const b = at(TOOLBAR, "<Button>New");
    const res = await moveJsxElement(dir, { src: `src/Page.tsx:${a.line}:${a.column}`, target: `src/Page.tsx:${b.line}:${b.column}`, where: "after" });
    expect(res).toMatchObject({ file: "src/Page.tsx", src: "src/Page.tsx:7:11", tag: "Button", where: "after" });
    expect(res.diff.added).toBe(1);
    expect(res.diff.removed).toBe(1);
    const now = await readFile(join(dir, "src", "Page.tsx"), "utf8");
    expect(now.indexOf("New invoice")).toBeLessThan(now.indexOf("Export"));
  });

  it("refuses a move across files without touching anything", async () => {
    dir = await mkdtemp(join(tmpdir(), "inspa-move-"));
    await expect(moveJsxElement(dir, { src: "src/A.tsx:3:5", target: "src/B.tsx:4:5", where: "before" })).rejects.toMatchObject({
      reason: "cross-file",
    });
  });
});
