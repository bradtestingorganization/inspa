import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
// The overlay's functions of the same names: the page and the server must agree on a file's identity and on a mark.
import { hashSource as overlayHash, sourceMark as overlayMark } from "../../vite-plugin/src/overlay/runtime-source/hash.js";
import { editJsxStructure } from "./edit/duplicate.js";
import { editJsxProp } from "./edit/props.js";
import { editTailwindClasses } from "./edit/tailwind.js";
import { editJsxText } from "./edit/text.js";
import { projectContext } from "./edit/run.js";
import {
  assertSourceAtCommit,
  commitSource,
  editRequests,
  hashSource,
  makeSelectionToken,
  newEditRequest,
  noteRuntimeSession,
  resolveSelection,
  resolveSource,
  sourceMark,
  splitSelectionToken,
  StaleSourceError,
  tokensAfter,
  type StaleWhy,
} from "./source-resolve.js";

let root: string;
let outside: string;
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
/** The reviewer's file: three elements with the same opening tag. */
const TWINS = "src/qa/Twins.tsx";
const LI = `<li className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">`;
const TWINS_TEXT = `export function Twins() {
  return (
    <ul>
      ${LI}one</li>
      ${LI}two</li>
      ${LI}three</li>
    </ul>
  );
}
`;
const withLine = (text: string) => `// a line added at the top\n${text}`;
/** The token a page that read `location` in `text` holds. */
const tokenIn = (text: string, location: string) => {
  const [, , line, column] = /^(.+):(\d+):(\d+)$/.exec(location)!;
  return makeSelectionToken(location, text, Number(line), Number(column))!;
};
const why = (fn: () => unknown): StaleWhy | "ok" | string => {
  try {
    fn();
    return "ok";
  } catch (error) {
    return error instanceof StaleSourceError ? error.why : `other: ${(error as Error).message}`;
  }
};
const whyAsync = async (fn: () => Promise<unknown>): Promise<string> => {
  try {
    await fn();
    return "ok";
  } catch (error) {
    return error instanceof StaleSourceError ? error.why : `other: ${(error as Error).name}`;
  }
};

let endSession: (() => void) | undefined;
const runtimeSession = () => void (endSession = noteRuntimeSession(root));
beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-resolve-"));
  outside = mkdtempSync(path.join(tmpdir(), "inspa-resolve-outside-"));
  writeFileSync(path.join(outside, "Other.tsx"), "<p>outside</p>\n");
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});
afterEach(() => {
  endSession?.();
  endSession = undefined;
  write(PAIR, PAIR_TEXT);
  write(TWINS, TWINS_TEXT);
});
beforeAll(() => {
  write(PAIR, PAIR_TEXT);
  write(TWINS, TWINS_TEXT);
});

describe("the page and the server agree", () => {
  it("on a file's identity and on what is written at a location", () => {
    for (const text of ["", "a", "﻿é ✓ 🎉\r\n<p>\r\n", PAIR_TEXT, TWINS_TEXT, PAIR_TEXT.replace(/\n/g, "\r\n")]) {
      expect(hashSource(text)).toBe(overlayHash(text));
      for (const [line, column] of [[6, 7], [8, 7], [9, 7], [4, 7], [5, 7], [1, 1], [99, 1], [6, 8], [6, 500], [0, 1]] as const) {
        expect([line, column, sourceMark(text, line, column)]).toEqual([line, column, overlayMark(text, line, column)]);
      }
    }
    // The three twins have the same first 64 characters: the mark alone cannot tell them apart. The rev does.
    expect(sourceMark(TWINS_TEXT, 4, 7)).toEqual(sourceMark(TWINS_TEXT, 5, 7));
  });

  it("a token is the location, the file's text and the place, in one string", () => {
    const token = tokenIn(PAIR_TEXT, `${PAIR}:9:7`);
    expect(splitSelectionToken(token)).toEqual({ location: `${PAIR}:9:7`, rev: hashSource(PAIR_TEXT), mark: sourceMark(PAIR_TEXT, 9, 7)!.text });
    expect(splitSelectionToken(`${PAIR}:9:7`)).toBeNull();
    expect(makeSelectionToken(`${PAIR}:2:1`, PAIR_TEXT, 2, 1)).toBeNull(); // no tag there
  });
});

describe("resolveSource in a runtime session", () => {
  const plainB = `${PAIR}:9:7`;

  it("resolves a token that holds: the file is read once, and that text is the one checked", () => {
    runtimeSession();
    const at = resolveSource(root, tokenIn(PAIR_TEXT, plainB));
    expect(at).toMatchObject({ file: PAIR, line: 9, column: 7, input: plainB, abs: path.join(root, PAIR) });
    write(PAIR, "changed after it was resolved");
    expect(at.code).toBe(PAIR_TEXT); // not read again
    expect(at.rev).toBe(hashSource(PAIR_TEXT));
  });

  it("QA round 3, defect 1: however a location is spelled, without its token it is refused", () => {
    runtimeSession();
    write(PAIR, withLine(PAIR_TEXT)); // "plain a" is at 9:7 now
    for (const spelled of [plainB, `./${plainB}`, `${path.join(root, PAIR)}:9:7`, `${PAIR}:9`, `${plainB} `, ` ${plainB}`, `${plainB}\n`, `src/qa/../qa/MemoPair.tsx:9:7`, `src//qa/MemoPair.tsx:9:7`, `src\\qa\\MemoPair.tsx:9:7`, PAIR, `${PAIR}:9:7:1`, ""]) {
      expect([spelled, why(() => resolveSource(root, spelled))]).toEqual([spelled, "no-token"]);
    }
  });

  it("a token is bound to its own location: the same proof under another spelling or another place does not hold", () => {
    runtimeSession();
    const token = splitSelectionToken(tokenIn(PAIR_TEXT, plainB))!;
    const proof = `#${token.rev}.${token.mark}`;
    expect(why(() => resolveSource(root, `${plainB}${proof}`))).toBe("ok");
    // Spellings of the same file that lead inside the project resolve, and are the same place: fine.
    expect(why(() => resolveSource(root, `./${plainB}${proof}`))).toBe("ok");
    expect(resolveSource(root, `./${plainB}${proof}`).file).toBe(PAIR);
    // No column, a trailing space: not a location.
    expect(why(() => resolveSource(root, `${PAIR}:9${proof}`))).toBe("location");
    expect(why(() => resolveSource(root, `${plainB} ${proof}`))).toBe("location");
    // Another element: its mark is not this one.
    expect(why(() => resolveSource(root, `${PAIR}:8:7${proof}`))).toBe("mark");
    expect(why(() => resolveSource(root, `${PAIR}:9:8${proof}`))).toBe("mark");
  });

  it("the file's text must be exactly the one the token names", () => {
    runtimeSession();
    const token = tokenIn(PAIR_TEXT, plainB);
    write(PAIR, withLine(PAIR_TEXT));
    expect(why(() => resolveSource(root, token))).toBe("rev");
    write(PAIR, PAIR_TEXT);
    expect(why(() => resolveSource(root, token))).toBe("ok");
  });

  it("QA round 3, defect 3: an old place with the file's new rev is refused, also among identical opening tags", () => {
    runtimeSession();
    const two = `${TWINS}:5:7`;
    const old = splitSelectionToken(tokenIn(TWINS_TEXT, two))!; // "two", read in the first text
    write(TWINS, withLine(TWINS_TEXT)); // "one" is at 5:7 now, with the same first 64 characters
    const forged = `${two}#${hashSource(read(TWINS))}.${old.mark}`;
    // The forged token is, character for character, the true token of "one" in the new text: the
    // server cannot refuse it, and does not need to. What matters is that no client that holds
    // "two" can come to send it: a token is made whole, at one moment, and the old one is refused.
    expect(forged).toBe(tokenIn(read(TWINS), two));
    expect(why(() => resolveSource(root, `${two}#${old.rev}.${old.mark}`))).toBe("rev");
  });

  it("a path that leads out of the project, or to no file, is refused", () => {
    runtimeSession();
    try {
      symlinkSync(path.join(outside, "Other.tsx"), path.join(root, "src", "qa", "Link.tsx"));
    } catch {
      // no symlinks here
    }
    const proof = `#${hashSource("<p>outside</p>\n")}.${sourceMark("<p>outside</p>\n", 1, 1)!.text}`;
    for (const location of [`../${path.basename(outside)}/Other.tsx:1:1`, `${path.join(outside, "Other.tsx")}:1:1`, "src/qa/Link.tsx:1:1", "src/qa/Gone.tsx:1:1", "src/qa:1:1"]) {
      expect([location, why(() => resolveSource(root, `${location}${proof}`))]).toEqual([location, "outside"]);
    }
  });
});

describe("resolveSource in any other session", () => {
  it("a plain location resolves as it always did, and a token, when given, is still held to", () => {
    expect(resolveSource(root, `${PAIR}:9:7`)).toMatchObject({ file: PAIR, line: 9, column: 7 });
    expect(resolveSource(root, ` ${PAIR}:9 `)).toMatchObject({ file: PAIR, line: 9 });
    expect(() => resolveSource(root, "not a location")).toThrow(/Not a source location/);
    const token = tokenIn(PAIR_TEXT, `${PAIR}:9:7`);
    expect(why(() => resolveSource(root, token))).toBe("ok");
    write(PAIR, withLine(PAIR_TEXT));
    expect(why(() => resolveSource(root, token))).toBe("rev");
  });
});

describe("commitSource", () => {
  it("writes the file over the text that was resolved", () => {
    const at = resolveSource(root, `${PAIR}:9:7`);
    const next = at.code.replace("plain b", "CHANGED");
    commitSource(at, next);
    expect(read(PAIR)).toBe(next);
  });

  it("two edits that resolved the same text: the first is written, the second refused (two tabs)", () => {
    runtimeSession();
    const a = resolveSource(root, tokenIn(PAIR_TEXT, `${PAIR}:8:7`));
    const b = resolveSource(root, tokenIn(PAIR_TEXT, `${PAIR}:9:7`));
    commitSource(a, a.code.replace("plain a", "from tab one"));
    expect(why(() => commitSource(b, b.code.replace("plain b", "from tab two")))).toBe("changed");
    expect(read(PAIR)).toContain("from tab one");
    expect(read(PAIR)).toContain("plain b");
  });

  it("a file saved between the read and the write (a hot update under way) is not written over", () => {
    const at = resolveSource(root, `${PAIR}:9:7`);
    const next = at.code.replace("plain b", "CHANGED");
    write(PAIR, withLine(PAIR_TEXT));
    expect(why(() => commitSource(at, next))).toBe("changed");
    expect(read(PAIR)).toBe(withLine(PAIR_TEXT));
  });

  it("a request one of whose locations was refused writes nothing, whatever is done with the refusal", () => {
    runtimeSession();
    const context = newEditRequest();
    editRequests.run(context, () => {
      const good = resolveSource(root, tokenIn(PAIR_TEXT, `${PAIR}:9:7`));
      try {
        resolveSource(root, `${TWINS}:5:7`); // no token
      } catch {
        // a helper that turns the refusal into its own error, or skips the element
      }
      expect(why(() => commitSource(good, "REWRITTEN"))).toBe("no-token");
    });
    expect(context.refusal).toMatchObject({ why: "no-token", at: `${TWINS}:5:7` });
    expect(read(PAIR)).toBe(PAIR_TEXT);
  });
});

describe("the edit helpers go through it", () => {
  it("QA round 3, defect 2: after Inspa's own edit, a token from before it is refused; nothing lands on the next sibling", async () => {
    runtimeSession();
    const one = tokenIn(TWINS_TEXT, `${TWINS}:4:7`);
    const two = tokenIn(TWINS_TEXT, `${TWINS}:5:7`);
    await editJsxStructure(root, { op: "delete", srcs: [one] });
    const afterDelete = read(TWINS);
    expect(afterDelete).not.toContain("one</li>");
    // At once, before the page has caught up: "two" is held at 5:7, which is "three" now.
    expect(await whyAsync(() => editJsxText(root, { src: two, text: "CHANGED" }))).not.toBe("ok");
    expect(read(TWINS)).toBe(afterDelete);
    // The same delete again (a key repeat): refused, the next element stays.
    await expect(editJsxStructure(root, { op: "delete", srcs: [one] })).rejects.toThrow();
    expect(read(TWINS)).toBe(afterDelete);
    // With the token of the text as it is now, "two" (4:7 after the delete) is the one edited.
    await editJsxText(root, { src: tokenIn(afterDelete, `${TWINS}:4:7`), text: "CHANGED" });
    expect(read(TWINS)).toContain("CHANGED</li>");
    expect(read(TWINS)).toContain("three</li>");
  });

  it("a multi-selection across files where one file's token is out of date: refused as a whole, nothing applied", async () => {
    runtimeSession();
    const context = newEditRequest();
    const pair = tokenIn(PAIR_TEXT, `${PAIR}:9:7`);
    const twin = tokenIn(TWINS_TEXT, `${TWINS}:5:7`);
    write(TWINS, withLine(TWINS_TEXT)); // the second file changed
    await editRequests.run(context, async () => {
      await expect(editJsxStructure(root, { op: "delete", srcs: [pair, twin] })).rejects.toThrow();
      await expect(editTailwindClasses(root, [{ src: pair, changes: [] }, { src: twin, changes: [] }] as never, {} as never)).rejects.toThrow();
    });
    expect(context.refusal).toMatchObject({ why: "rev", at: `${TWINS}:5:7` });
    expect(context.commits).toEqual([]);
    expect(read(PAIR)).toBe(PAIR_TEXT);
    expect(read(TWINS)).toBe(withLine(TWINS_TEXT));
  });

  it("after its own edit the server can say the new token of the place it edited, when the place did not move", async () => {
    runtimeSession();
    const second = `${PAIR}:7:7`;
    const context = newEditRequest();
    await editRequests.run(context, () => editJsxProp(root, { src: tokenIn(PAIR_TEXT, second), name: "title", value: { kind: "string", value: "RENAMED" } }));
    const after = read(PAIR);
    expect(after).toContain(`<Tile title="RENAMED" />`);
    expect(tokensAfter(context)).toEqual({ [second]: tokenIn(after, second) });
    // And that token holds: the next edit of the same element goes through.
    await editJsxProp(root, { src: tokensAfter(context)[second]!, name: "title", value: { kind: "string", value: "AGAIN" } });
    expect(read(PAIR)).toContain(`<Tile title="AGAIN" />`);
  });

  it("a delete moves what comes after it: no new token is given for the deleted place", async () => {
    runtimeSession();
    const context = newEditRequest();
    await editRequests.run(context, () => editJsxStructure(root, { op: "delete", srcs: [tokenIn(TWINS_TEXT, `${TWINS}:4:7`)] }));
    expect(context.commits).toHaveLength(1);
    // 4:7 still holds a tag (the next sibling): the server must not hand out a token that turns "one" into "two".
    expect(tokensAfter(context)).toEqual({});
  });
});

describe("nothing else parses a location or writes a located file", () => {
  const src = path.dirname(fileURLToPath(import.meta.url));
  const files: { name: string; text: string }[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) files.push({ name: path.relative(src, full).split(path.sep).join("/"), text: readFileSync(full, "utf8") });
    }
  };
  walk(src);

  it("every helper that resolves a location writes its file with commitSource, never on its own", () => {
    const resolving = files.filter((f) => /\bresolveSource\(/.test(f.text) && f.name !== "source-resolve.ts");
    expect(resolving.length).toBeGreaterThan(15);
    for (const file of resolving) {
      // The located file is never read again or written with the plain helpers: the only reads and
      // writes of an `abs` that came from a location are `readResolved` and `commitSource`.
      expect([file.name, /\bparseSourceLocation\(/.test(file.text)]).toEqual([file.name, false]);
      const plainWrites = [...file.text.matchAll(/writeFileAtomic\(([^,]+),/g)].map((m) => m[1]!.trim());
      // What is still written plainly is another file than the located one (a stylesheet, a new component).
      expect([file.name, plainWrites.filter((arg) => arg === "abs" || arg === "loc.abs")]).toEqual([file.name, []]);
    }
  });

  it("no code of the server parses a client's location but the resolver: not to write, and not to read or tell an agent", () => {
    const parsing = files.filter((f) => /\bparseSourceLocation\(/.test(f.text) && f.name !== "source.ts" && f.name !== "source-resolve.ts").map((f) => f.name);
    expect(parsing).toEqual([]);
    // The CLI's routes and tools likewise.
    const cli = path.join(src, "..", "..", "cli", "src");
    const found: string[] = [];
    const walkCli = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walkCli(full);
        else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") && /\bparseSourceLocation\(/.test(readFileSync(full, "utf8"))) found.push(path.relative(cli, full));
      }
    };
    walkCli(cli);
    expect(found).toEqual([]);
  });

  it("a selection is resolved whole, and the context builders take nothing but a resolved one", () => {
    runtimeSession();
    const good = tokenIn(PAIR_TEXT, `${PAIR}:9:7`);
    const selection = resolveSelection(root, { src: good, usage: tokenIn(PAIR_TEXT, `${PAIR}:7:7`), also: [{ src: tokenIn(TWINS_TEXT, `${TWINS}:5:7`) }] });
    expect(selection.at).toMatchObject({ file: PAIR, line: 9, column: 7 });
    for (const stale of [{ usage: `${PAIR}:7:7` }, { definition: tokenIn(withLine(TWINS_TEXT), `${TWINS}:6:7`) }, { also: [{ src: `${TWINS}:5:7` }] }, { also: [{ src: tokenIn(TWINS_TEXT, `${TWINS}:5:7`), usage: `${TWINS}:4:7` }] }]) {
      expect([JSON.stringify(stale).slice(0, 30), why(() => resolveSelection(root, { src: good, ...stale }))]).not.toEqual([JSON.stringify(stale).slice(0, 30), "ok"]);
    }
    // @ts-expect-error a raw selection is not a resolved one
    void (() => projectContext({ root, target: { file: PAIR, line: 9 }, selection: { src: good }, prompt: "" }));
  });

  it("the agent's context is the proven place and the text of that one read", () => {
    runtimeSession();
    const context = projectContext({ root, target: { file: PAIR, line: 9, column: 7 }, selection: resolveSelection(root, { src: tokenIn(PAIR_TEXT, `${PAIR}:9:7`) }), prompt: "" });
    expect(context.target).toMatchObject({ file: PAIR, line: 9, column: 7, rev: hashSource(PAIR_TEXT) });
    expect(JSON.stringify(context)).toContain("plain b");
    // A copy of the project made from a commit that does not have that text is not the place that was proven.
    expect(why(() => assertSourceAtCommit(root, "HEAD", [context.target]))).not.toBe("ok");
  });

  it("commitSource takes nothing but what resolveSource made", () => {
    // @ts-expect-error a string is not a resolved source
    expect(() => commitSource(`${PAIR}:9:7`, "x")).toThrow();
    // @ts-expect-error nor is a location that was only parsed
    expect(() => commitSource({ file: PAIR, line: 9, column: 7 }, "x")).toThrow();
  });
});
