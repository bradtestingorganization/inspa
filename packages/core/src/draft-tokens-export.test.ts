/**
 * DX-10 (#1538): the draft pickers and the token-off mark run in the editor, in a browser, so `@inspa/core` serves the
 * draft scene token model and the snap as their own subpaths (`./draft-tokens`, `./draft-snap`), like `./guardrails`.
 * This pins both entries and keeps everything they load free of Node built-ins.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = dirname(fileURLToPath(import.meta.url));
const PKG = JSON.parse(readFileSync(join(SRC, "..", "package.json"), "utf8")) as {
  exports: Record<string, { types: string; import: string } | string>;
};

/** Every relative module a source file loads, followed through the tree, with each bare import it makes. */
function loadGraph(entry: string): { files: string[]; bare: string[] } {
  const files: string[] = [];
  const bare = new Set<string>();
  const walk = (file: string) => {
    if (files.includes(file)) return;
    files.push(file);
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/^\s*(?:import|export)\s[^;]*?from\s+"([^"]+)"/gm)) {
      const spec = m[1]!;
      if (/^import\s+type\s/.test(m[0].trim())) continue;
      if (spec.startsWith(".")) walk(join(dirname(file), spec.replace(/\.js$/, ".ts")));
      else bare.add(spec);
    }
  };
  walk(entry);
  return { files, bare: [...bare] };
}

describe("@inspa/core draft token subpaths", () => {
  it.each([
    ["./draft-tokens", "draft-scene-tokens"],
    ["./draft-snap", "draft-snap"],
  ])("%s points at the built %s module", (subpath, mod) => {
    expect(PKG.exports[subpath]).toEqual({ types: `./dist/${mod}.d.ts`, import: `./dist/${mod}.js` });
    expect(() => readFileSync(join(SRC, `${mod}.ts`), "utf8")).not.toThrow();
  });

  it("the draft scene token model loads no Node built-in, so the editor can import it in a browser", () => {
    const { files, bare } = loadGraph(join(SRC, "draft-scene-tokens.ts"));
    expect(files.map((f) => f.slice(SRC.length + 1)).sort()).toEqual(["draft-scene-tokens.ts", "draft-snap.ts", "guardrails/offSystem.ts", "token-themes.ts"]);
    expect(bare.filter((s) => s.startsWith("node:") || ["fs", "path", "child_process", "os"].includes(s))).toEqual([]);
  });

  it("the entries export what the pickers, the token-off mark and Make it real read", async () => {
    const tokens = await import("./draft-scene-tokens.js");
    const snap = await import("./draft-snap.js");
    expect(typeof tokens.tokenChoices).toBe("function");
    expect(typeof tokens.sceneOffTokens).toBe("function");
    expect(typeof tokens.snapSceneToTokens).toBe("function");
    expect(typeof snap.snapDraftToTokens).toBe("function");
    expect(snap.SNAP_DELTA_E).toBe(2);
    expect(snap.SNAP_PX).toBe(2);
  });
});
