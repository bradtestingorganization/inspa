/** The design workspace (#27): `inspa/`, committed with the project; `.inspa/` stays ignored. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DESIGN_README,
  DRAFTS_PATH,
  designWorkspaceDir,
  draftDir,
  ensureDesignWorkspace,
  findDesignWorkspace,
  isDraftName,
  proposalDraftFiles,
  proposalDraftName,
  screenDraftFile,
} from "./design-workspace.js";
import { ensureScratchDir } from "./scratch.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "inspa-design-ws-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("findDesignWorkspace", () => {
  it("is undefined until inspa/ exists, and never creates it", () => {
    expect(findDesignWorkspace(dir)).toBeUndefined();
    expect(existsSync(path.join(dir, "inspa"))).toBe(false);
    mkdirSync(path.join(dir, "inspa"));
    expect(findDesignWorkspace(dir)).toBe(path.join(dir, "inspa"));
  });

  it("ignores a file named inspa", () => {
    writeFileSync(path.join(dir, "inspa"), "not a folder");
    expect(findDesignWorkspace(dir)).toBeUndefined();
  });

  it("resolves a relative root", () => {
    expect(designWorkspaceDir(path.relative(process.cwd(), dir))).toBe(path.join(dir, "inspa"));
  });
});

describe("ensureDesignWorkspace", () => {
  it("creates inspa/ and inspa/drafts/ with a README stub on first use", () => {
    const ws = ensureDesignWorkspace(dir);
    expect(ws).toBe(path.join(dir, "inspa"));
    expect(existsSync(path.join(ws, "drafts"))).toBe(true);
    expect(readFileSync(path.join(ws, "README.md"), "utf8")).toBe(DESIGN_README);
    expect(findDesignWorkspace(dir)).toBe(ws);
  });

  it("never overwrites a README the team has, and is idempotent", () => {
    mkdirSync(path.join(dir, "inspa"));
    writeFileSync(path.join(dir, "inspa", "README.md"), "Our design notes.\n");
    ensureDesignWorkspace(dir);
    ensureDesignWorkspace(dir);
    expect(readFileSync(path.join(dir, "inspa", "README.md"), "utf8")).toBe("Our design notes.\n");
  });

  it("leaves what is already in the folder alone", () => {
    mkdirSync(path.join(dir, "inspa", "drafts", "welcome"), { recursive: true });
    writeFileSync(path.join(dir, "inspa", "rules.md"), "- Use tokens.\n");
    writeFileSync(path.join(dir, "inspa", "drafts", "welcome", "intent.md"), "---\ndraft: welcome\n---\n");
    ensureDesignWorkspace(dir);
    expect(readFileSync(path.join(dir, "inspa", "rules.md"), "utf8")).toBe("- Use tokens.\n");
    expect(readFileSync(path.join(dir, "inspa", "drafts", "welcome", "intent.md"), "utf8")).toContain("draft: welcome");
  });

  it("refuses when inspa is a file, without touching it", () => {
    writeFileSync(path.join(dir, "inspa"), "not a folder");
    expect(() => ensureDesignWorkspace(dir)).toThrow(/not a folder/);
    expect(readFileSync(path.join(dir, "inspa"), "utf8")).toBe("not a folder");
  });

  it("is committed: git status shows inspa/, and .inspa/ caches stay ignored", async () => {
    execFileSync("git", ["init", "--quiet", dir]);
    ensureDesignWorkspace(dir);
    writeFileSync(path.join(dir, "inspa", "canvas.json"), "{}\n");
    await ensureScratchDir(dir);
    writeFileSync(path.join(dir, ".inspa", "lock"), "{}");
    const status = execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: dir, encoding: "utf8" });
    expect(status.trim().split("\n").sort()).toEqual(["?? inspa/README.md", "?? inspa/canvas.json"]);
  });
});

describe("draft names", () => {
  it("takes lower-case slugs and refuses anything that could leave the folder", () => {
    for (const ok of ["welcome", "stat-card-dense", "a", "v2", "x".repeat(64)]) expect(isDraftName(ok)).toBe(true);
    for (const bad of ["", "-a", "a-", "Welcome", "a b", "../x", "a/b", ".", "..", "x".repeat(65), 3, undefined]) {
      expect(isDraftName(bad)).toBe(false);
    }
  });

  it("draftDir is inspa/drafts/<name> and throws on a bad name", () => {
    expect(draftDir(dir, "welcome")).toBe(path.join(dir, "inspa", "drafts", "welcome"));
    expect(() => draftDir(dir, "../../etc")).toThrow(/draft name/);
  });
});

describe("draft files for prototypes and proposals (#28)", () => {
  it("puts a prototype screen at inspa/drafts/<slug>/A.tsx", () => {
    expect(DRAFTS_PATH).toBe("inspa/drafts");
    expect(screenDraftFile("welcome")).toBe("inspa/drafts/welcome/A.tsx");
    expect(screenDraftFile("pricing-v2")).toBe("inspa/drafts/pricing-v2/A.tsx");
  });

  it("refuses a prototype slug that could leave the folder", () => {
    for (const bad of ["../x", "Welcome", "a/b", "", "-x"]) expect(() => screenDraftFile(bad)).toThrow(/Not a draft name/);
  });

  it("names a proposal's folder in kebab case, as the master doc does", () => {
    expect(proposalDraftName("StatCardDense")).toBe("stat-card-dense");
    expect(proposalDraftName("Card")).toBe("card");
    expect(proposalDraftName("HTMLBox")).toBe("html-box");
    expect(proposalDraftName("HtmlBox")).toBe("html-box");
    expect(proposalDraftName("Card2")).toBe("card2");
    expect(proposalDraftName("Card2Wide")).toBe("card2-wide");
  });

  it("has no folder for a non-PascalCase or too-long name", () => {
    for (const bad of ["card", "stat-card", "../X", "", "A_B"]) expect(proposalDraftName(bad)).toBeUndefined();
    expect(proposalDraftName("Ab".repeat(33))).toBeUndefined(); // 66 characters, a 98-character folder
    expect(() => proposalDraftFiles("card")).toThrow(/draft folder/);
  });

  it("keeps a proposal's component and sidecar together in its draft folder", () => {
    expect(proposalDraftFiles("StatCardDense")).toEqual({
      dir: "inspa/drafts/stat-card-dense",
      file: "inspa/drafts/stat-card-dense/StatCardDense.tsx",
      meta: "inspa/drafts/stat-card-dense/StatCardDense.json",
    });
  });

  it("agrees with draftDir for the same name", () => {
    expect(path.join(dir, screenDraftFile("welcome"))).toBe(path.join(draftDir(dir, "welcome"), "A.tsx"));
    expect(path.join(dir, proposalDraftFiles("StatCardDense").dir)).toBe(draftDir(dir, "stat-card-dense"));
  });
});
