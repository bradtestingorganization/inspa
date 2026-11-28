import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { commitSource, onSourceCommit, resolveSource, sameElementAfter, type SourceCommit } from "./source-resolve.js";

const TEXT = `export function A() {
  return (
    <div>
      <p className="a">one</p>
      <p className="a">one</p>
    </div>
  );
}
`;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("sameElementAfter: the one rule for 'still the same element after Inspa's edit' (#1586, tokensAfter)", () => {
  it("an edit of the element itself, or after it: the same element", () => {
    expect(sameElementAfter(TEXT, TEXT.replace(`className="a">one`, `className="b">one`), 4, 7)).toBe(true);
    expect(sameElementAfter(TEXT, TEXT.replace("</div>", "</div>{/* x */}"), 4, 7)).toBe(true);
  });

  it("anything changed before its `<`, another tag there, or no tag there: not proven", () => {
    expect(sameElementAfter(TEXT, `// x\n${TEXT}`, 4, 7)).toBe(false);
    expect(sameElementAfter(TEXT, TEXT.replace(`<p className="a">one</p>\n      <p`, `<span>one</span>\n      <p`), 4, 7)).toBe(false);
    expect(sameElementAfter(TEXT, TEXT, 4, 9)).toBe(false);
    expect(sameElementAfter(TEXT, TEXT, 40, 1)).toBe(false);
  });
});

describe("onSourceCommit (#1586)", () => {
  it("is told of each write commitSource makes, after it is made, until it stops", () => {
    const root = mkdtempSync(path.join(tmpdir(), "inspa-source-commit-"));
    roots.push(root);
    writeFileSync(path.join(root, "A.tsx"), TEXT);
    const seen: SourceCommit[] = [];
    const stop = onSourceCommit((commit) => {
      seen.push(commit);
      expect(readFileSync(commit.abs, "utf8")).toBe(commit.after);
      throw new Error("a listener's failure is not the edit's");
    });
    const next = TEXT.replace("one", "two");
    commitSource(resolveSource(root, "A.tsx:4:7"), next, true);
    expect(seen).toEqual([{ file: "A.tsx", abs: path.join(root, "A.tsx"), before: TEXT, after: next, elementsKept: true }]);
    stop();
    commitSource(resolveSource(root, "A.tsx:4:7"), TEXT);
    expect(seen).toHaveLength(1);
    expect(readFileSync(path.join(root, "A.tsx"), "utf8")).toBe(TEXT);
  });
});
