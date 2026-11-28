import type { Plugin, ResolvedConfig } from "vite";
import { describe, expect, it } from "vitest";
import inspa from "../src/index.js";
import { makeSelectionToken } from "@inspa/core";
import { hashSource, sourceMark } from "../src/overlay/runtime-source/hash.js";
import { PLUGIN_MARKS, PLUGIN_REVS, pluginMarkOf, pluginRevOf } from "../src/overlay/runtime-source/plugin-revs.js";

const root = "/project";
const CODE = "export const App = () => <h1>one</h1>;\n";

type Hooks = Plugin & { configResolved: (c: Partial<ResolvedConfig>) => void; transform: (code: string, id: string) => { code: string } | null };

function transformed(command: "serve" | "build", opts = {}): string | undefined {
  const plugin = inspa({ enabled: true, ...opts }) as Hooks;
  plugin.configResolved({ root, command });
  return plugin.transform(CODE, `${root}/src/App.tsx`)?.code;
}

describe("a stamped module records the text it was compiled from (#1586) and its stamps' marks (#1754)", () => {
  it("on the dev server: one statement at the end, with the file as the stamps name it and the hash of the source", () => {
    const code = transformed("serve")!;
    expect(code).toContain('data-inspa-src="src/App.tsx:1:26"');
    // Run as the module would: the page then knows the text, and the mark of each stamp in it (#1754).
    const win: Record<string, unknown> = {};
    new Function("window", code.trimEnd().split("\n").at(-1)!)(win);
    expect(win[PLUGIN_REVS]).toEqual({ "src/App.tsx": hashSource(CODE) });
    const mark = sourceMark(CODE, 1, 26)!;
    expect(win[PLUGIN_MARKS]).toEqual({ "src/App.tsx": { [`r${hashSource(CODE)}`]: { "1:26": [mark.tag, mark.text] } } });
    expect(mark.tag).toBe("h1");
  });

  it("the stamps are what they were: only the statement at the end is added", () => {
    const code = transformed("serve")!;
    expect(code.slice(0, code.lastIndexOf("\n;if (typeof window"))).toBe(transformed("build"));
  });

  it("the token the page makes from them is the server's for the same place (#1754)", () => {
    const code = transformed("serve")!;
    const win: Record<string, unknown> = {};
    new Function("window", code.trimEnd().split("\n").at(-1)!)(win);
    const rev = pluginRevOf(win as unknown as Window, "src/App.tsx")!;
    const page = `src/App.tsx:1:26#${rev}.${pluginMarkOf(win as unknown as Window, "src/App.tsx", rev, 1, 26)!.text}`;
    expect(page).toBe(makeSelectionToken("src/App.tsx:1:26", CODE, 1, 26));
    expect(pluginMarkOf(win as unknown as Window, "src/App.tsx", rev, 1, 1)).toBeUndefined();
    expect(pluginMarkOf(win as unknown as Window, "src/App.tsx", "0000000000000000", 1, 26)).toBeUndefined();
  });

  it("not in a build (a preview build is stamped, but nothing hot-updates there)", () => {
    expect(transformed("build")).not.toContain(PLUGIN_REVS);
  });
});
