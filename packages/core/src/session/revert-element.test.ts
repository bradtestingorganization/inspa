import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cssImports, matchLines, planRevertElement, RevertElementError, revertElementOnDisk, revertElementSource, revertStepPrompt } from "./revert-element.js";
import { checkpoint, createSession, diff } from "./session.js";

const FILE = "src/Page.tsx";
const BASE = `import "./Page.css";

export function Page() {
  return (
    <main className="page">
      <h1 className="page__title">Invoices</h1>
      <p className="page__lede">All your invoices.</p>
      <button className="page__cta">New invoice</button>
    </main>
  );
}
`;

const CSS = `.page {
  padding: 16px;
}

.page__title {
  font-size: 24px;
}

.page__title:hover {
  color: red;
}

.page__lede {
  color: gray;
}

.page .page__cta {
  margin: 0;
}
`;

const at = (code: string, needle: string) => {
  const i = code.indexOf(needle);
  if (i < 0) throw new Error(`missing ${needle}`);
  const before = code.slice(0, i).split("\n");
  return { line: before.length, column: before[before.length - 1]!.length + 1 };
};

function refusal(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof RevertElementError) return e.reason;
    throw e;
  }
  throw new Error("expected a refusal");
}

describe("matchLines", () => {
  it("maps unchanged lines and leaves changed / added ones at -1", () => {
    expect([...matchLines(["a", "b", "c"], ["a", "x", "b", "c"])]).toEqual([0, -1, 1, 2]);
    expect([...matchLines(["a", "b", "c"], ["a", "B", "c"])]).toEqual([0, -1, 2]);
  });
});

describe("cssImports", () => {
  it("lists relative CSS imports, root-relative", () => {
    expect(cssImports(`import "./Page.css";\nimport s from "../x/Card.module.css";\nimport "pkg/a.css";\nimport { a } from "./a.js";`, "src/billing/Page.tsx")).toEqual([
      "src/billing/Page.css",
      "src/x/Card.module.css",
    ]);
  });
});

describe("revertElementSource", () => {
  it("restores a changed element and keeps a neighbour's edit", () => {
    const current = BASE.replace(">Invoices<", ">Bills<").replace("All your invoices.", "Everything you billed.");
    const r = revertElementSource({ file: FILE, current, base: BASE, ...at(current, "<h1") });
    expect(r.changed).toBe(true);
    expect(r.tag).toBe("h1");
    expect(r.code).toBe(BASE.replace("All your invoices.", "Everything you billed."));
  });

  it("restores the whole element when its first line changed (an attribute)", () => {
    const current = BASE.replace(`<button className="page__cta">New invoice</button>`, `<button className="page__cta" disabled>\n        Create invoice\n      </button>`).replace(">Invoices<", ">Bills<");
    const r = revertElementSource({ file: FILE, current, base: BASE, ...at(current, "<button") });
    expect(r.code).toBe(BASE.replace(">Invoices<", ">Bills<"));
  });

  it("reports an unchanged element as unchanged and writes the same text", () => {
    const current = BASE.replace(">Invoices<", ">Bills<");
    const r = revertElementSource({ file: FILE, current, base: BASE, ...at(current, "<p ") });
    expect(r.changed).toBe(false);
    expect(r.code).toBe(current);
  });

  it("refuses an element added in the session", () => {
    const current = BASE.replace(`      <button`, `      <aside>New!</aside>\n      <button`);
    expect(refusal(() => revertElementSource({ file: FILE, current, base: BASE, ...at(current, "<aside") }))).toBe("new");
    expect(refusal(() => revertElementSource({ file: FILE, current, base: null, ...at(current, "<aside") }))).toBe("new");
  });

  it("refuses a location with no element", () => {
    expect(refusal(() => revertElementSource({ file: FILE, current: BASE, base: BASE, line: 1, column: 1 }))).toBe("not-found");
  });

  it("restores, removes and re-adds the CSS rules the element owns, and leaves shared ones", () => {
    const current = BASE.replace(">Invoices<", ">Bills<").replace(`className="page__cta"`, `className="page__cta page__cta--big"`);
    const curCss = CSS.replace("font-size: 24px;", "font-size: 32px;")
      .replace(".page__title:hover {\n  color: red;\n}\n\n", "")
      .replace(".page {\n  padding: 16px;\n}", ".page {\n  padding: 24px;\n}")
      .replace(".page__lede {\n  color: gray;\n}", ".page__lede {\n  color: black;\n}")
      .concat(".page__title::after {\n  content: '!';\n}\n");
    const r = revertElementSource({ file: FILE, current, base: BASE, ...at(current, "<h1"), css: [{ file: "src/Page.css", current: curCss, base: CSS }] });
    expect(r.code).toBe(BASE.replace(`className="page__cta"`, `className="page__cta page__cta--big"`));
    // The h1's own rules are back; .page (shared) and .page__lede (the <p>'s) keep their edits.
    expect(r.css["src/Page.css"]).toBe(
      CSS.replace(".page {\n  padding: 16px;\n}", ".page {\n  padding: 24px;\n}")
        .replace(".page__lede {\n  color: gray;\n}", ".page__lede {\n  color: black;\n}")
        .replace(".page__title:hover {\n  color: red;\n}\n\n", "")
        .concat("\n.page__title:hover {\n  color: red;\n}\n"),
    );
    expect(r.cssChanges.map((c) => `${c.change} ${c.selector}`).sort()).toEqual(["re-added .page__title:hover", "removed .page__title::after", "restored .page__title"]);
  });

  it("restores a rule inside an @media block", () => {
    const css = `.page__title {\n  color: red;\n}\n\n@media (min-width: 600px) {\n  .page__title {\n    font-size: 30px;\n  }\n}\n`;
    const cur = css.replace("30px", "40px");
    const r = revertElementSource({ file: FILE, current: BASE, base: BASE, ...at(BASE, "<h1"), css: [{ file: "src/Page.css", current: cur, base: css }] });
    expect(r.changed).toBe(true);
    expect(r.jsxChanged).toBe(false);
    expect(r.css["src/Page.css"]).toBe(css);
  });

  it("names the step", () => {
    expect(revertStepPrompt("Button")).toBe("Reset <Button> to session start");
  });
});

describe("revertElementOnDisk (session)", () => {
  let root = "";
  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it("resets one element as the session's base and leaves the other edit in the session diff", async () => {
    root = mkdtempSync(join(tmpdir(), "inspa-revert-"));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
    git("init", "-q");
    git("config", "user.email", "t@t");
    git("config", "user.name", "t");
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, FILE), BASE);
    writeFileSync(join(root, "src/Page.css"), CSS);
    git("add", "-A");
    git("commit", "-qm", "init");
    const s = await createSession(root, { name: "t" });
    const edited = BASE.replace(">Invoices<", ">Bills<").replace("All your invoices.", "Everything.");
    writeFileSync(join(root, FILE), edited);
    writeFileSync(join(root, "src/Page.css"), CSS.replace("24px", "40px"));
    await checkpoint(s, { kind: "text", prompt: "edit" });

    const target = `${FILE}:${at(edited, "<h1").line}:${at(edited, "<h1").column}`;
    const plan = await planRevertElement(root, s, target);
    expect(plan).toMatchObject({ tag: "h1", changed: true, files: [FILE, "src/Page.css"] });
    expect(readFileSync(join(root, FILE), "utf8")).toBe(edited);

    const r = await revertElementOnDisk(root, s, target);
    expect(r.diffs).toHaveLength(2);
    expect(readFileSync(join(root, FILE), "utf8")).toBe(BASE.replace("All your invoices.", "Everything."));
    expect(readFileSync(join(root, "src/Page.css"), "utf8")).toBe(CSS);
    await checkpoint(s, { kind: "revert", prompt: revertStepPrompt(r.tag), src: r.src });
    const d = await diff(s, 0, s.cur);
    expect(d.map((f) => f.file)).toEqual([FILE]);
    expect(d[0]!.diff).toContain("Everything.");
    expect(d[0]!.diff).not.toContain("Bills");
    expect((await planRevertElement(root, s, target)).changed).toBe(false);
  });
});
