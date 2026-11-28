import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { editJsxProp, editJsxStructure, hashSource, makeSelectionToken, noteRuntimeSession, onSourceCommit, type SourceCommit } from "@inspa/core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { carryOver, holdLocation, proveHeld, type HeldLocation } from "./selection-proof.js";

let root: string;
const write = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
};
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

const PAIR = "src/qa/MemoPair.tsx";
const PAIR_TEXT = `import { Tile } from "./Tile";

export function MemoPair() {
  return (
    <div>
      <Tile title="first card" />
      <Tile title="second card" />
      <p className="lede">plain a</p>
      <p className="lede">plain b</p>
    </div>
  );
}
`;
const TWINS = "src/qa/Twins.tsx";
const LI = `<li className="row">`;
const TWINS_TEXT = `export function Twins() {
  return (
    <ul>
      ${LI}same</li>
      ${LI}same</li>
    </ul>
  );
}
`;
const B = `${PAIR}:9:7`; // <p className="lede">plain b</p>
const SECOND = `${PAIR}:7:7`; // <Tile title="second card" />
const token = (text: string, location: string) => {
  const [, , line, column] = /^(.+):(\d+):(\d+)$/.exec(location)!;
  return makeSelectionToken(location, text, Number(line), Number(column))!;
};

/** `held`, carried over every Inspa write while `fn` runs (what the selection API does). */
async function carrying(held: HeldLocation, fn: () => Promise<unknown>): Promise<void> {
  const stop = onSourceCommit((commit: SourceCommit) => carryOver(held, commit));
  try {
    await fn();
  } finally {
    stop();
  }
}

let endSession: (() => void) | undefined;
beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-selection-proof-"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
beforeEach(() => {
  write(PAIR, PAIR_TEXT);
  write(TWINS, TWINS_TEXT);
});
afterEach(() => {
  endSession?.();
  endSession = undefined;
});

describe("holdLocation: binding a shared location to its file (#1586)", () => {
  it("a stamp at an element's `<`: held, and proven with the token of the text it was shared against", () => {
    const held = holdLocation(root, B);
    expect(held).toMatchObject({ location: B, file: PAIR, line: 9, column: 7 });
    expect(held.why).toBeUndefined();
    expect(proveHeld(held)).toEqual({ token: token(PAIR_TEXT, B) });
  });

  it("the page's token: held when it names the file as it is, refused when the page was already behind", () => {
    expect(proveHeld(holdLocation(root, token(PAIR_TEXT, B)))).toEqual({ token: token(PAIR_TEXT, B) });
    const behind = token(PAIR_TEXT, B);
    write(PAIR, `// new\n${PAIR_TEXT}`);
    const held = holdLocation(root, behind);
    expect(held).toMatchObject({ location: B, why: "rev" });
    expect(proveHeld(held)).toEqual({ why: "rev" });
  });

  it("the build plugin's page says which text its stamps are true of: held only when that is the file's text (#1586)", () => {
    expect(proveHeld(holdLocation(root, B, { [PAIR]: hashSource(PAIR_TEXT) }))).toEqual({ token: token(PAIR_TEXT, B) });
    // A page that runs an older text (a hot update that failed before the click): never held, whatever is at 9:7 now.
    write(PAIR, `// a\n// b\n${PAIR_TEXT}`);
    expect(holdLocation(root, `${PAIR}:9:7`, { [PAIR]: hashSource(PAIR_TEXT) })).toMatchObject({ why: "rev", file: PAIR });
    // The page re-shares after it applied the update: held to the new text.
    const moved = `${PAIR}:11:7`;
    expect(proveHeld(holdLocation(root, moved, { [PAIR]: hashSource(read(PAIR)) }))).toEqual({ token: token(read(PAIR), moved) });
    // Another file's rev says nothing about this one.
    expect(proveHeld(holdLocation(root, moved, { "src/Other.tsx": hashSource("x") }))).toEqual({ token: token(read(PAIR), moved) });
  });

  it("no JSX tag at the stamp (the page drew an older text): never held", () => {
    // 9:9 is inside `<p className="lede">`, not the start of an element.
    expect(holdLocation(root, `${PAIR}:9:9`)).toMatchObject({ why: "mark", file: PAIR });
    expect(proveHeld(holdLocation(root, `${PAIR}:9:9`))).toEqual({ why: "mark" });
  });

  it("a missing file, a path outside the project, a string that is not a location: never held", () => {
    for (const value of ["src/qa/Gone.tsx:1:1", "../outside.tsx:1:1", "not a location"]) {
      const held = holdLocation(root, value);
      expect([value, held.why]).toEqual([value, "outside"]);
      expect(proveHeld(held)).toEqual({ why: "outside" });
    }
  });

  it("without the build plugin, a location without the page's token is never held", () => {
    endSession = noteRuntimeSession(root);
    expect(holdLocation(root, B)).toMatchObject({ why: "no-token" });
    expect(proveHeld(holdLocation(root, token(PAIR_TEXT, B)))).toEqual({ token: token(PAIR_TEXT, B) });
  });

  it("a location without a column is proven by its file's text alone", () => {
    const held = holdLocation(root, `${PAIR}:9`);
    expect(proveHeld(held)).toEqual({ token: null });
    write(PAIR, PAIR_TEXT.replace("plain a", "plain A"));
    expect(proveHeld(held)).toEqual({ why: "rev" });
  });
});

describe("proveHeld: every read proves it again (#1586)", () => {
  it("the ticket's repro: two lines at the top and a syntax error, then the same location is another element", () => {
    const held = holdLocation(root, B);
    write(PAIR, `// a\n// b\n${PAIR_TEXT.replace("plain b</p>", "plain b</p")}`);
    expect(read(PAIR).split("\n")[8]).toContain(`<Tile title="second card" />`);
    expect(proveHeld(held)).toEqual({ why: "rev" });
  });

  it("any change to the file that Inspa did not make, even below the element: not proven", () => {
    const held = holdLocation(root, B);
    write(PAIR, `${PAIR_TEXT}// a line at the end\n`);
    expect(proveHeld(held)).toEqual({ why: "rev" });
  });

  it("the file back to the text it was shared against: proven again", () => {
    const held = holdLocation(root, B);
    write(PAIR, `// a\n${PAIR_TEXT}`);
    expect(proveHeld(held)).toEqual({ why: "rev" });
    write(PAIR, PAIR_TEXT);
    expect(proveHeld(held)).toEqual({ token: token(PAIR_TEXT, B) });
  });

  it("the file gone: not proven", () => {
    const held = holdLocation(root, B);
    rmSync(path.join(root, PAIR));
    expect(proveHeld(held)).toEqual({ why: "changed" });
  });
});

describe("proveHeld reads each file once per answer (#1586)", () => {
  it("many locations in one file share one read", () => {
    const helds = [holdLocation(root, B), holdLocation(root, SECOND)];
    const reads = new Map();
    expect(helds.map((held) => proveHeld(held, reads))).toEqual([{ token: token(PAIR_TEXT, B) }, { token: token(PAIR_TEXT, SECOND) }]);
    expect(reads.size).toBe(1);
  });
});

describe("carryOver: Inspa's own in-place edit keeps the selection (#1586)", () => {
  it("the Inspector changes the selected element's prop: still the selection, with the new text's token; Undo's text too", async () => {
    const held = holdLocation(root, SECOND);
    await carrying(held, () => editJsxProp(root, { src: SECOND, name: "title", value: { kind: "string", value: "RENAMED" } }));
    const after = read(PAIR);
    expect(after).toContain(`<Tile title="RENAMED" />`);
    expect(proveHeld(held)).toEqual({ token: token(after, SECOND) });
    // Back to the text it was selected in (Undo): that text was proven too.
    write(PAIR, PAIR_TEXT);
    expect(proveHeld(held)).toEqual({ token: token(PAIR_TEXT, SECOND) });
  });

  it("an in-place edit of an element before it moves nothing in front of it only if the text before is unchanged: an edit above is not carried", async () => {
    const held = holdLocation(root, B);
    // Changing the first Tile's title changes the text before plain b: the column of everything after on its line is the same,
    // but nothing proves that from the two texts alone, by the rule `tokensAfter` uses.
    await carrying(held, () => editJsxProp(root, { src: `${PAIR}:6:7`, name: "title", value: { kind: "string", value: "X" } }));
    expect(proveHeld(held)).toEqual({ why: "rev" });
  });

  it("a delete is not in place: the identical next sibling at the same place is not taken for the deleted element", async () => {
    const first = `${TWINS}:4:7`;
    const held = holdLocation(root, first);
    await carrying(held, () => editJsxStructure(root, { op: "delete", srcs: [first] }));
    expect(read(TWINS).split("\n")[3]).toContain(`${LI}same</li>`); // the other twin is at 4:7 now
    expect(proveHeld(held)).toEqual({ why: "rev" });
  });

  it("a write to another file, or from a text the location was never proven in, carries nothing", () => {
    const held = holdLocation(root, SECOND);
    const after = PAIR_TEXT.replace("second card", "2");
    carryOver(held, { file: TWINS, abs: path.join(root, TWINS), before: TWINS_TEXT, after: TWINS_TEXT, elementsKept: true });
    carryOver(held, { file: PAIR, abs: path.join(root, PAIR), before: `// other\n${PAIR_TEXT}`, after, elementsKept: true });
    carryOver(held, { file: PAIR, abs: path.join(root, PAIR), before: PAIR_TEXT, after, elementsKept: false });
    write(PAIR, after);
    expect(proveHeld(held)).toEqual({ why: "rev" });
    carryOver(held, { file: PAIR, abs: path.join(root, PAIR), before: PAIR_TEXT, after, elementsKept: true });
    expect(proveHeld(held)).toEqual({ token: token(after, SECOND) });
  });
});
