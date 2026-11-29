import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EXPLORE_STARTER_KIT, exploreDesignSystem } from "./prototypes.js";

let root: string;
const write = (f: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
  writeFileSync(path.join(root, f), text);
};
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-explore-"));
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("exploreDesignSystem (#448)", () => {
  it("starts from the repo's components and tokens when it has a component library, with no routes", () => {
    write("src/tokens.css", ":root {\n  --color-accent: #0f6e66;\n  --space-4: 16px;\n}\n");
    write("src/components/Button.tsx", "export function Button() {\n  return <button />;\n}\n");
    write("src/components/Card.tsx", "export const Card = () => <section />;\n");
    const ds = exploreDesignSystem(root);
    expect(ds.source).toBe("repo");
    expect(ds.starterKit).toBeUndefined();
    expect(ds.components.map((c) => c.name).sort()).toEqual(["Button", "Card"]);
    expect(ds.tokens).toEqual([
      { name: "--color-accent", value: "#0f6e66", file: "src/tokens.css" },
      { name: "--space-4", value: "16px", file: "src/tokens.css" },
    ]);
  });

  it("falls back to the inspa starter kit when the repo has no components", () => {
    const empty = exploreDesignSystem(root);
    expect(empty).toEqual({ source: "starter", starterKit: EXPLORE_STARTER_KIT, components: [], tokens: [] });
    write("src/tokens.css", ":root {\n  --space-4: 16px;\n}\n");
    const tokensOnly = exploreDesignSystem(root);
    expect(tokensOnly.source).toBe("starter");
    expect(tokensOnly.tokens.map((t) => t.name)).toEqual(["--space-4"]);
  });

  it("follows inspa.config.json's components folders", () => {
    write("inspa.config.json", JSON.stringify({ components: ["lib/ui"] }));
    write("lib/ui/Badge.tsx", "export function Badge() {\n  return <span />;\n}\n");
    expect(exploreDesignSystem(root).components.map((c) => c.name)).toEqual(["Badge"]);
  });

  it("writes nothing: git status stays clean and no ref moves", () => {
    write("src/components/Button.tsx", "export function Button() {\n  return <button />;\n}\n");
    git("add", "-A");
    git("commit", "-qm", "base");
    const refs = git("for-each-ref");
    exploreDesignSystem(root);
    expect(git("status", "--porcelain", "--ignored")).toBe("");
    expect(git("for-each-ref")).toBe(refs);
  });
});
