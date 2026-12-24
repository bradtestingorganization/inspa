// #656 part 2: undoing Make it real puts the explore draft back on the ref (FR-19), and a starter draft's kit
// goes into the app's source on Make it real onto a route (P0-12).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createExploreDraft,
  EXPLORE_MADE_DIR,
  exploreRef,
  listExploreDrafts,
  makeExploreDraftReal,
  reconcileMadeReal,
  starterKitHome,
} from "./explore-drafts.js";
import { checkpoint, createSession, dropStep, redo, stepDiff, goBackTo, undo, type Session } from "./session/session.js";

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

let root: string;
let s: Session;

const write = (f: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
  writeFileSync(path.join(root, f), text);
};
const ids = async () => (await listExploreDrafts(root, s.id)).map((r) => r.id).sort();
const notes = () => sh(root, "ls-tree", "--name-only", `${exploreRef(s.id)}`, "--", `${EXPLORE_MADE_DIR}/`);

/** What "make this" keeps from the starter kit (#499): a take, its stylesheet, and the kit beside it. */
const starterFiles = {
  "A.tsx": `import "./kit/tokens.css";\nimport { Button } from "./kit/Button";\nimport { Card } from "./kit/Card";\nimport styles from "./A.module.css";\n\nexport default function Plans() {\n  return <main className={styles.root}><Card>Plans</Card><Button>Go</Button></main>;\n}\n`,
  "A.module.css": ".root { display: grid; gap: var(--space-4); }\n",
  "kit/tokens.css": ":root { --space-4: 16px; }\n",
  "kit/Button.tsx": `import "./tokens.css";\nexport function Button(p: { children?: unknown }) { return <button>{p.children as string}</button>; }\n`,
  "kit/Card.tsx": "export function Card(p: { children?: unknown }) { return <section>{p.children as string}</section>; }\n",
};

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-explore-made-"));
  execFileSync("git", ["init", "--quiet", "-b", "main", root]);
  sh(root, "config", "user.email", "designer@example.com");
  sh(root, "config", "user.name", "Dee Signer");
  sh(root, "config", "commit.gpgsign", "false");
  write(".gitignore", ".inspa/\n");
  write("src/pages/Home.tsx", "export default () => null;\n");
  sh(root, "add", ".");
  sh(root, "commit", "--quiet", "-m", "init");
  s = await createSession(root, { name: "Explore" });
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("undoing Make it real (#656, FR-19)", () => {
  it("Undo puts the explore draft back on the ref; Redo clears it again", async () => {
    await createExploreDraft(root, s.id, { name: "plans", intent: { asked: "make this: plans" }, files: { "A.tsx": "export default () => null;\n" } });
    await createExploreDraft(root, s.id, { name: "pricing", intent: { asked: "make this: pricing" }, files: { "A.tsx": "export default () => null;\n" } });
    const made = await makeExploreDraftReal(s, "plans");
    expect(made.cleared).toBe(true);
    expect(await ids()).toEqual(["pricing"]);
    expect(await reconcileMadeReal(s)).toEqual({ restored: [], cleared: [] });

    await undo(s);
    expect(existsSync(path.join(root, "inspa/drafts/plans"))).toBe(false);
    expect(await reconcileMadeReal(s)).toEqual({ restored: ["plans"], cleared: [] });
    expect(await ids()).toEqual(["plans", "pricing"]);
    // Calling it again changes nothing.
    expect(await reconcileMadeReal(s)).toEqual({ restored: [], cleared: [] });

    await redo(s);
    expect(existsSync(path.join(root, "inspa/drafts/plans/A.tsx"))).toBe(true);
    expect(await reconcileMadeReal(s)).toEqual({ restored: [], cleared: ["plans"] });
    expect(await ids()).toEqual(["pricing"]);
    // Nothing of it reached the working tree's status beyond the draft itself.
    expect(sh(root, "status", "--porcelain", "--untracked-files=all", "--", "inspa/drafts").split("\n").sort()).toEqual([
      "?? inspa/drafts/plans/A.tsx",
      "?? inspa/drafts/plans/intent.md",
    ]);
  });

  it("a new step after Undo keeps the draft on the ref, and going back to Make it real takes it off again", async () => {
    await createExploreDraft(root, s.id, { name: "plans", intent: { asked: "make this: plans" }, files: { "A.tsx": "export default () => null;\n" } });
    await makeExploreDraftReal(s, "plans");
    await undo(s);
    write("src/pages/Home.tsx", "export default () => 1;\n");
    await checkpoint(s, { kind: "manual", summary: "an edit" });
    expect(await reconcileMadeReal(s)).toEqual({ restored: ["plans"], cleared: [] });
    expect(await ids()).toEqual(["plans"]);
    await goBackTo(s, 1);
    expect(await reconcileMadeReal(s)).toEqual({ restored: [], cleared: ["plans"] });
    expect(await ids()).toEqual([]);
  });

  it("dropping the Make it real step from History puts the draft back too", async () => {
    await createExploreDraft(root, s.id, { name: "plans", intent: { asked: "make this: plans" }, files: { "A.tsx": "export default () => null;\n" } });
    await makeExploreDraftReal(s, "plans");
    await dropStep(s, 1);
    expect(existsSync(path.join(root, "inspa/drafts/plans/A.tsx"))).toBe(false);
    expect((await reconcileMadeReal(s)).restored).toEqual(["plans"]);
    expect(await ids()).toEqual(["plans"]);
  });

  it("never touches a later explore draft that took the same name", async () => {
    await createExploreDraft(root, s.id, { name: "plans", intent: { asked: "make this: plans" }, files: { "A.tsx": "export default () => null;\n" } });
    await makeExploreDraftReal(s, "plans");
    const later = await createExploreDraft(root, s.id, { name: "plans", intent: { asked: "make this: plans again" }, files: { "A.tsx": "x" } });
    expect(later.id).toBe("plans");
    expect(await reconcileMadeReal(s)).toEqual({ restored: [], cleared: [] });
    expect((await listExploreDrafts(root, s.id)).map((r) => r.intent.asked)).toEqual(["make this: plans again"]);
  });
});

describe("a starter draft onto a route (#656, P0-12)", () => {
  it("writes the take as a page, its stylesheet beside it and the kit once into src/components/kit/", async () => {
    await createExploreDraft(root, s.id, { name: "plans", intent: { asked: "make this: plans" }, files: starterFiles });
    const made = await makeExploreDraftReal(s, "plans", { to: "route" });
    expect(starterKitHome(root)).toBe("src/components/kit");
    expect(made.files).toEqual([
      "src/components/kit/Button.tsx",
      "src/components/kit/Card.tsx",
      "src/components/kit/tokens.css",
      "src/pages/Plans.module.css",
      "src/pages/Plans.tsx",
    ]);
    const page = readFileSync(path.join(root, "src/pages/Plans.tsx"), "utf8");
    expect(page).toContain(`import "../components/kit/tokens.css";`);
    expect(page).toContain(`import { Button } from "../components/kit/Button";`);
    expect(page).toContain(`import { Card } from "../components/kit/Card";`);
    expect(page).toContain(`import styles from "./Plans.module.css";`);
    expect(readFileSync(path.join(root, "src/components/kit/Button.tsx"), "utf8")).toBe(starterFiles["kit/Button.tsx"]);
    expect(existsSync(path.join(root, "inspa"))).toBe(false);
    expect((await stepDiff(s, 1)).map((d) => d.file).sort()).toEqual(made.files);

    // A second starter page reuses the kit already in the app (written once, never overwritten).
    write("src/components/kit/Button.tsx", "// the team's own Button now\nexport function Button() { return null; }\n");
    await checkpoint(s, { kind: "manual", summary: "edit the kit" });
    await createExploreDraft(root, s.id, { name: "pricing", intent: { asked: "make this: pricing" }, files: starterFiles });
    const second = await makeExploreDraftReal(s, "pricing", { to: "route" });
    expect(second.files).toEqual(["src/pages/Pricing.module.css", "src/pages/Pricing.tsx"]);
    expect(readFileSync(path.join(root, "src/components/kit/Button.tsx"), "utf8")).toContain("the team's own Button");

    // Undo takes the page, its stylesheet and (for the first) the kit back out, and the draft back to the ref.
    await undo(s);
    await undo(s);
    await undo(s);
    expect(existsSync(path.join(root, "src/pages/Plans.tsx"))).toBe(false);
    expect(existsSync(path.join(root, "src/components/kit"))).toBe(false);
    expect((await reconcileMadeReal(s)).restored.sort()).toEqual(["plans", "pricing"]);
  });

  it("an app without src/ gets the kit in components/kit/", async () => {
    rmSync(path.join(root, "src"), { recursive: true, force: true });
    await checkpoint(s, { kind: "manual", summary: "no src" });
    await createExploreDraft(root, s.id, { name: "plans", intent: { asked: "make this: plans" }, files: starterFiles });
    const made = await makeExploreDraftReal(s, "plans", { to: "route" });
    expect(made.files).toContain("components/kit/Button.tsx");
    expect(made.page!.file).toBe("pages/Plans.tsx");
    expect(readFileSync(path.join(root, "pages/Plans.tsx"), "utf8")).toContain(`from "../components/kit/Button"`);
  });

  it("a page stylesheet that is there already is never overwritten, and nothing is written", async () => {
    write("src/pages/Plans.module.css", ".mine {}\n");
    await checkpoint(s, { kind: "manual", summary: "css" });
    await createExploreDraft(root, s.id, { name: "plans", intent: { asked: "make this: plans" }, files: starterFiles });
    await expect(makeExploreDraftReal(s, "plans", { to: "route" })).rejects.toMatchObject({ code: "taken" });
    expect(existsSync(path.join(root, "src/components/kit"))).toBe(false);
    expect(await listExploreDrafts(root, s.id)).toHaveLength(1);
  });
});

describe("Make it real speaks the repo's tokens (DX-10, #1538)", () => {
  const TOKENS = ":root {\n  --brand-500: #4f46e5;\n  --space-2: 8px;\n  --space-4: 16px;\n  --radius-lg: 16px;\n}\n";
  const take =
    'export default function Plans() {\n  return <main style={{ color: "#5047e6", padding: "15px", borderRadius: 17 }}>\n    <p style={{ background: "#ff3366" }}>Plans</p>\n  </main>;\n}\n';

  it("snaps near-token values in the written draft and lists each one it could not snap", async () => {
    write("src/tokens.css", TOKENS);
    await createExploreDraft(root, s.id, { name: "plans", intent: { asked: "make this: plans" }, files: { "A.tsx": take } });
    const made = await makeExploreDraftReal(s, "plans");
    const written = readFileSync(path.join(root, "inspa/drafts/plans/A.tsx"), "utf8");
    expect(written).toContain('color: "var(--brand-500)"');
    expect(written).toContain('padding: "var(--space-4)"');
    expect(written).toContain('borderRadius: "var(--radius-lg)"');
    expect(written).toContain('background: "#ff3366"');
    expect(made.offToken.snapped.map((v) => [v.value, v.token])).toEqual([
      ["#5047e6", "--brand-500"],
      ["15px", "--space-4"],
      ["17", "--radius-lg"],
    ]);
    expect(made.offToken.left).toEqual([expect.objectContaining({ file: "A.tsx", line: 3, kind: "color", value: "#ff3366" })]);
  });

  it("snaps a take made real onto a route too", async () => {
    write("src/tokens.css", TOKENS);
    await createExploreDraft(root, s.id, { name: "plans", intent: { asked: "make this: plans" }, files: { "A.tsx": take } });
    const made = await makeExploreDraftReal(s, "plans", { to: "route", file: "src/pages/Plans.tsx", route: "/plans" });
    const page = readFileSync(path.join(root, "src/pages/Plans.tsx"), "utf8");
    expect(page).toContain("var(--brand-500)");
    expect(made.offToken.left).toHaveLength(1);
  });
});
