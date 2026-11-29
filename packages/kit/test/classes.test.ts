// One kit class, one sheet (#563): a `.v-` class's base rule (the bare `.v-name { ... }` selector) is defined in one kit
// stylesheet only. The editor loads every kit sheet at once, so a name two sheets both define gets both looks: rail.css's
// 9 px Layers glyph box (.v-kind) clipped composer.css's @ list tag, which had the same name (#717, #313). The @ list's
// tag is now .v-tag and the share popover's link rows are .v-link-kind; .v-kind is the Layers glyph only. The
// inspector's empty line is .v-insp-empty, so .v-empty is FR-3's no-data card in options.css only.
import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { kit, read } from "./css";

/**
 * Names that more than one sheet defines today, each with why it is allowed. A new name is never added here without a
 * reason: rename one of the two instead.
 */
const SHARED: Record<string, string> = {
  // Pre-existing when this guard landed (#563); each still has to be checked and renamed or merged (listed on #563).
  ".v-stepn": "pre-existing: connectors.css and rail.css, to check on #563",
  ".v-acts": "pre-existing: connectors.css and inspector.css (same flex row of actions), to check on #563",
  ".v-note": "pre-existing: connectors.css (canvas sticky note) and inspector.css (muted note), to check on #563",
  ".v-av": "pre-existing: rail.css and shell.css (avatar), to check on #563",
};

/** Every bare `.v-name` selector in `src`, at any depth (inside @media and @supports too). */
function bases(src: string): Set<string> {
  const out = new Set<string>();
  for (const m of src.matchAll(/([^{};]+)\{/g))
    for (const sel of m[1].split(",")) {
      const s = sel.trim();
      if (/^\.v-[\w-]+$/.test(s)) out.add(s);
    }
  return out;
}

describe("kit class names (#563)", () => {
  const sheets = readdirSync(kit).filter((f) => f.endsWith(".css"));
  const owners = new Map<string, string[]>();
  for (const file of sheets) for (const name of bases(read(file))) owners.set(name, [...(owners.get(name) ?? []), file]);

  it("reads the kit's sheets", () => {
    expect(sheets).toEqual(expect.arrayContaining(["rail.css", "composer.css", "surfaces.css"]));
    expect(owners.get(".v-tag")).toBeDefined();
  });

  it("defines each .v- class's base rule in one sheet, outside the allow-list", () => {
    const clashes = [...owners].filter(([name, files]) => files.length > 1 && !(name in SHARED)).map(([name, files]) => `${name}: ${files.join(", ")}`);
    expect(clashes).toEqual([]);
  });

  it("keeps the allow-list honest: every allowed name still clashes", () => {
    const stale = Object.keys(SHARED).filter((name) => (owners.get(name)?.length ?? 0) < 2);
    expect(stale).toEqual([]);
  });

  it(".v-kind is the Layers glyph only (rail.css, scoped to its panel, #748); the @ list tag is .v-tag, the share link rows .v-link-kind", () => {
    expect(owners.get(".v-kind")).toBeUndefined();
    expect(sheets.filter((f) => /\.v-kind\s*\{/.test(read(f)))).toEqual(["rail.css"]);
    expect(owners.get(".v-tag")).toEqual(["composer.css"]);
    expect(owners.get(".v-link-kind")).toEqual(["surfaces.css"]);
  });

  it(".v-empty is the frame's no-data card only (options.css); the inspector's pinned-open line is .v-insp-empty", () => {
    expect(owners.get(".v-empty")).toEqual(["options.css"]);
    expect(owners.get(".v-insp-empty")).toEqual(["inspector.css"]);
  });
});
