import { describe, expect, it } from "vitest";
import { relativeToRoot } from "../paths.js";
import { createMapLoader, sourceMappingUrlOf, textOfDataUrl } from "./maps.js";
import { viteRecordings } from "../test/recordings.mjs";
import { decodeSourceMap, originalPosition } from "./sourcemap.js";
import { frameOfStack, type StackFrame } from "./stack.js";

const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64");

describe("the spike's recordings", () => {
  const recordings = viteRecordings().filter((r) => Object.keys(r.scripts).length > 0);

  it("covers Vite 6, 7 and 8 with esbuild, oxc and SWC", () => {
    expect(recordings.map((r) => r.name)).toEqual(expect.arrayContaining(["vite6-esbuild", "vite7-esbuild", "vite8-oxc", "vite8-swc"]));
  });

  for (const recording of recordings) {
    it(`${recording.name}: 20 of 20 stacks map to the location the build plugin stamps`, async () => {
      const loader = createMapLoader(async (url) => {
        const script = recording.scripts[url];
        return { ok: script !== undefined, text: async () => script?.text ?? "" };
      });
      const located: Record<string, string> = {};
      const expected: Record<string, string> = {};
      for (const [mark, { where }] of Object.entries(recording.expected)) {
        expected[mark] = where;
        const frame = frameOfStack(recording.stacks[mark]) as StackFrame;
        const map = await loader.load(frame.url);
        const at = map && originalPosition(map, frame.line, frame.column);
        located[mark] = at ? `${relativeToRoot(at.source, "/Users/dev/app")}:${at.line}:${at.column}` : "none";
      }
      expect(Object.keys(expected)).toHaveLength(20);
      expect(located).toEqual(expected);
    });
  }
});

describe("decodeSourceMap / originalPosition", () => {
  // Generated line 1: columns 0, 4 and 9 map to a.ts 1:1, 1:5 and 2:3. Line 2 has nothing. Line 3: column 2 maps to b.ts 1:1.
  const map = { version: 3, sources: ["a.ts", "../lib/b.ts"], mappings: "AAAA,IAAI,KACF;;ECDF" };

  it("maps a 1-based line and column to the last mapping at or before it", () => {
    const decoded = decodeSourceMap(map, "http://localhost:5173/src/a.ts?t=1")!;
    expect(decoded.sources).toEqual(["http://localhost:5173/src/a.ts", "http://localhost:5173/lib/b.ts"]);
    expect(originalPosition(decoded, 1, 1)).toMatchObject({ source: "http://localhost:5173/src/a.ts", line: 1, column: 1 });
    expect(originalPosition(decoded, 1, 5)).toMatchObject({ source: "http://localhost:5173/src/a.ts", line: 1, column: 5 });
    expect(originalPosition(decoded, 1, 9)).toMatchObject({ source: "http://localhost:5173/src/a.ts", line: 1, column: 5 });
    expect(originalPosition(decoded, 1, 10)).toMatchObject({ source: "http://localhost:5173/src/a.ts", line: 2, column: 3 });
    expect(originalPosition(decoded, 1, 500)).toMatchObject({ source: "http://localhost:5173/src/a.ts", line: 2, column: 3 });
    expect(originalPosition(decoded, 3, 3)).toMatchObject({ source: "http://localhost:5173/lib/b.ts", line: 1, column: 1 });
  });

  it("has no position where the map has no mapping", () => {
    const decoded = decodeSourceMap(JSON.stringify(map))!;
    expect(decoded.sources).toEqual(["a.ts", "../lib/b.ts"]);
    expect(originalPosition(decoded, 2, 1)).toBeNull(); // a line without mappings
    expect(originalPosition(decoded, 3, 2)).toBeNull(); // before the line's first mapping
    expect(originalPosition(decoded, 99, 1)).toBeNull();
    expect(originalPosition(decoded, 0, 1)).toBeNull();
    expect(originalPosition(decoded, 1, 0)).toBeNull();
  });

  it("applies sourceRoot, and reads a sectioned (index) map with its offsets", () => {
    expect(decodeSourceMap({ ...map, sourceRoot: "/@fs/Users/dev/app/src" }, "http://localhost:5173/x.js")!.sources[0]).toBe(
      "http://localhost:5173/@fs/Users/dev/app/src/a.ts",
    );
    const sectioned = decodeSourceMap({
      version: 3,
      sections: [
        { offset: { line: 0, column: 0 }, map: { version: 3, sources: ["one.ts"], mappings: "AAAA" } },
        { offset: { line: 4, column: 10 }, map: { version: 3, sources: ["two.ts"], mappings: "AAAA;AACA" } },
      ],
    })!;
    expect(originalPosition(sectioned, 1, 1)).toMatchObject({ source: "one.ts", line: 1, column: 1 });
    expect(originalPosition(sectioned, 5, 11)).toMatchObject({ source: "two.ts", line: 1, column: 1 });
    expect(originalPosition(sectioned, 5, 10)).toBeNull();
    expect(originalPosition(sectioned, 6, 1)).toMatchObject({ source: "two.ts", line: 2, column: 1 });
  });

  it("gives null for anything that is not a well-formed map", () => {
    for (const bad of [
      null,
      7,
      "not json",
      "[]",
      {},
      { sources: ["a.ts"] },
      { mappings: "AAAA" },
      { sources: ["a.ts"], mappings: "AA!A" },
      { sources: ["a.ts"], mappings: "AAé" },
      { sources: ["a.ts"], mappings: "ACAA" },
      { sources: ["a.ts"], mappings: "AAAA,g" },
      { sections: [{ map: map }] },
    ]) {
      expect([bad, decodeSourceMap(bad)]).toEqual([bad, null]);
    }
  });
});

describe("loading a module's map", () => {
  const map = JSON.stringify({ version: 3, sources: ["A.tsx"], mappings: "AAAA" });

  it("finds the last sourceMappingURL comment", () => {
    expect(sourceMappingUrlOf(`a();\n//# sourceMappingURL=a.js.map\n`)).toBe("a.js.map");
    expect(sourceMappingUrlOf(`const s = "//# sourceMappingURL=no.map";\n//# sourceMappingURL=yes.map`)).toBe("yes.map");
    expect(sourceMappingUrlOf(`a{}\n/*# sourceMappingURL=a.css.map */`)).toBe("a.css.map");
    expect(sourceMappingUrlOf(`//@ sourceMappingURL=old.map`)).toBe("old.map");
    expect(sourceMappingUrlOf(`const sourceMappingURL=1;`)).toBeNull();
    expect(sourceMappingUrlOf(``)).toBeNull();
  });

  it("reads base64 and percent-encoded data: URLs, with multi-byte text", () => {
    expect(textOfDataUrl(`data:application/json;base64,${b64('{"a":"é→"}')}`)).toBe('{"a":"é→"}');
    expect(textOfDataUrl(`data:application/json;charset=utf-8,${encodeURIComponent('{"a":"é"}')}`)).toBe('{"a":"é"}');
    expect(textOfDataUrl("data:application/json;base64,***")).toBeNull();
    expect(textOfDataUrl("a.js.map")).toBeNull();
  });

  it("reads an inline map with one request, and a map file with two, resolved against the script", async () => {
    const asked: string[] = [];
    const files: Record<string, string> = {
      "http://h/src/A.tsx": `x();\n//# sourceMappingURL=data:application/json;base64,${b64(map)}`,
      "http://h/assets/b.js": `y();\n//# sourceMappingURL=maps/b.js.map`,
      "http://h/assets/maps/b.js.map": JSON.stringify({ version: 3, sources: ["../../src/B.tsx"], mappings: "AAAA" }),
      "http://h/plain.js": `z();`,
    };
    const loader = createMapLoader(async (url) => (asked.push(url), { ok: url in files, text: async () => files[url] ?? "" }));
    expect((await loader.load("http://h/src/A.tsx"))!.sources).toEqual(["http://h/src/A.tsx"]);
    expect((await loader.load("http://h/assets/b.js"))!.sources).toEqual(["http://h/src/B.tsx"]);
    expect(await loader.load("http://h/plain.js")).toBeNull();
    expect(await loader.load("http://h/missing.js")).toBeNull();
    expect(asked).toEqual(["http://h/src/A.tsx", "http://h/assets/b.js", "http://h/assets/maps/b.js.map", "http://h/plain.js", "http://h/missing.js"]);
  });

  it("asks once per exact URL: a hot-updated module (?t=) gets its own map", async () => {
    const asked: string[] = [];
    const loader = createMapLoader(async (url) => {
      asked.push(url);
      const line = url.includes("?t=") ? "AACA" : "AAAA"; // the JSX moved down one line
      return {
        ok: true,
        text: async () => `x();\n//# sourceMappingURL=data:application/json;base64,${b64(JSON.stringify({ version: 3, sources: ["A.tsx"], mappings: line }))}`,
      };
    });
    const [first, again, updated] = await Promise.all([
      loader.load("http://h/src/A.tsx"),
      loader.load("http://h/src/A.tsx"),
      loader.load("http://h/src/A.tsx?t=2"),
    ]);
    expect(again).toBe(first);
    expect(asked).toEqual(["http://h/src/A.tsx", "http://h/src/A.tsx?t=2"]);
    expect(originalPosition(first!, 1, 1)).toMatchObject({ source: "http://h/src/A.tsx", line: 1, column: 1 });
    expect(originalPosition(updated!, 1, 1)).toMatchObject({ source: "http://h/src/A.tsx", line: 2, column: 1 });
  });

  it("never throws: a failing fetch, a URL that is not http(s), a broken map", async () => {
    const loader = createMapLoader(async (url) => {
      if (url.includes("boom")) throw new Error("network");
      return { ok: true, text: async () => `x();\n//# sourceMappingURL=data:application/json;base64,${b64("{not json")}` };
    });
    expect(await loader.load("http://h/boom.js")).toBeNull();
    expect(await loader.load("http://h/broken.js")).toBeNull();
    expect(await loader.load("webpack-internal:///(app-pages-browser)/./src/A.jsx")).toBeNull();
    expect(await loader.load("<anonymous>")).toBeNull();
  });
});
