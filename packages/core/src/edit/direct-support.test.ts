/**
 * Agent only (#1493): `directWriteSupport` answers, before anything is typed, with the checks the
 * direct write (#1373) itself runs. Table-tested on a fixture, then on the Invoices demo's own source.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { directWriteSupport, editStyleRule, StyleRuleError } from "../index.js";

const CARD_TSX = `import styles from "./Card.module.css";
import "./Card.css";

export function Card({ title, tone }: { title: string; tone: string }) {
  return (
    <section className="card">
      <h2 className="card-title">{title}</h2>
      <span className={styles.badge}>New</span>
      <footer style={{ padding: 4 }} className="card-foot">Foot</footer>
      <em>plain</em>
      <p className={\`card-note card-note--\${tone}\`}>Note</p>
      <small className="card-hint">Hint</small>
      <b className="card-row">One</b>
      <b className="card-row">Two</b>
      <i className="card-nest">Nest</i>
      <Title>Styled</Title>
      <u className={cn("card-body", tone && "is-muted")}>Body</u>
    </section>
  );
}
`;

const CARD_CSS = `.card { padding: 8px; }
.card-title { padding: 8px; }
.card-foot { padding: 8px; }
.card .card-hint { color: red; }
.card-row { padding: 8px; }
.card-nest { padding: 8px; & b { color: red; } }
.card-body { margin: 8px; }
`;

let dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
  dirs = [];
});

async function project(files: Record<string, string> = {}): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "inspa-direct-support-"));
  dirs.push(root);
  await mkdir(join(root, "src"), { recursive: true });
  const all = { "src/Card.tsx": CARD_TSX, "src/Card.css": CARD_CSS, "src/Card.module.css": ".badge { padding: 8px; }\n", ...files };
  for (const [name, text] of Object.entries(all)) await writeFile(join(root, name), text);
  return root;
}

/** `file:line:col` of the first JSX element whose opening tag starts with `open` in `text`. */
function at(file: string, text: string, open: string): string {
  const i = text.indexOf(open);
  if (i < 0) throw new Error(`${open} is not in ${file}`);
  const before = text.slice(0, i).split("\n");
  return `${file}:${before.length}:${before[before.length - 1]!.length + 1}`;
}
const card = (open: string) => at("src/Card.tsx", CARD_TSX, open);

describe("directWriteSupport (#1493)", () => {
  it.each([
    ["a plain class with its own rule", '<h2 className="card-title"', true, undefined],
    ["a class joined by cn() from plain strings", "<u className={cn(", true, undefined],
    ["a CSS module class (className read from an object)", "<span className={styles.badge}", true, undefined],
    ["inline styles written out in the page", "<footer style=", true, undefined],
    ["no className", "<em>", true, undefined],
    ["a className built in a template", "<p className={`card-note", false, "no-class"],
    ["a class styled only inside another selector", '<small className="card-hint"', true, undefined],
    ["a class two elements share", '<b className="card-row">One', true, undefined],
    ["a rule that nests others", '<i className="card-nest"', false, "ambiguous"],
    ["a component with no className (styled-components and the like)", "<Title>", false, "no-class"],
  ])("CSS rules: %s", async (_name, open, direct, reason) => {
    const root = await project();
    const got = await directWriteSupport(root, card(open), { tailwind: false });
    expect(got.direct).toBe(direct);
    expect(got.via).toBe("css-rule");
    if (got.direct === false) {
      expect(got.reason).toBe(reason);
      expect(got.why.length).toBeGreaterThan(10);
    }
  });

  it.each([
    ["a plain className", '<h2 className="card-title"', true, undefined],
    ["a DOM element with no className yet (one is added)", "<em>", true, undefined],
    ["cn() with a plain string", "<u className={cn(", true, undefined],
    ["a className read from an object", "<span className={styles.badge}", false, "expression"],
    ["a className built in a template", "<p className={`card-note", false, "expression"],
    ["a component with no className", "<Title>", false, "no-classname"],
  ])("Tailwind: %s", async (_name, open, direct, reason) => {
    const root = await project();
    const got = await directWriteSupport(root, card(open), { tailwind: true });
    expect(got.direct).toBe(direct);
    expect(got.via).toBe("tailwind");
    if (got.direct === false) expect(got.reason).toBe(reason);
  });

  it("is the edit's own answer: what it calls agent only, editStyleRule refuses with the same reason and sentence", async () => {
    const root = await project();
    for (const open of ["<p className={`card-note", '<i className="card-nest"']) {
      const got = await directWriteSupport(root, card(open), { tailwind: false });
      const refused = await editStyleRule(root, { src: card(open), changes: [{ prop: "padding", value: "12px", from: "8px" }] }, []).then(
        () => null,
        (e: unknown) => e as StyleRuleError,
      );
      expect(refused).toBeInstanceOf(StyleRuleError);
      expect(got).toMatchObject({ direct: false, reason: refused!.reason, why: refused!.message });
    }
    // And what it calls direct is written.
    const title = card('<h2 className="card-title"');
    expect((await directWriteSupport(root, title, { tailwind: false })).direct).toBe(true);
    const done = await editStyleRule(root, { src: title, changes: [{ prop: "padding", value: "12px", from: "8px" }] }, []);
    expect(done.files).toContain("src/Card.css");
  });

  it("says nothing is known when the element can't be found, and rejects a src that isn't a location", async () => {
    const root = await project();
    expect((await directWriteSupport(root, "src/Card.tsx:1:1", { tailwind: false })).direct).toBeNull();
    expect((await directWriteSupport(root, "src/Missing.tsx:3:3", { tailwind: false })).direct).toBeNull();
    expect((await directWriteSupport(root, "src/Missing.tsx:3:3", { tailwind: true })).direct).toBeNull();
    await expect(directWriteSupport(root, "nope", { tailwind: false })).rejects.toThrow();
  });
});

describe("directWriteSupport on the Invoices demo (#1493)", () => {
  const demo = fileURLToPath(new URL("../../../../examples/ledgerly/", import.meta.url));
  const support = async (file: string, open: string) => directWriteSupport(demo, at(file, await readFile(join(demo, file), "utf8"), open), { tailwind: false });

  it("the page title, a class of its own with its own rule, is direct", async () => {
    expect(await support("src/layout/PageHeader.tsx", '<h1 className="page-header__title"')).toEqual({ direct: true, via: "css-rule" });
  });

  it("an element with inline styles, the first summary total, is direct", async () => {
    expect(await support("src/billing/InvoicesPage.tsx", '<strong className="invoice-summary__value" style=')).toEqual({ direct: true, via: "css-rule" });
  });

  it.each([
    ["a shared class, which stays as it is: a summary label", "src/billing/InvoicesPage.tsx", '<span className="invoice-summary__label"'],
    ["no className: a sidebar list item", "src/layout/Sidebar.tsx", "<li key="],
    ["no rule of its own yet: the loading label", "src/billing/InvoicesPage.tsx", '<span className="invoices-loading__label"'],
  ])("direct, %s", async (_name, file, open) => {
    expect(await support(file, open)).toEqual({ direct: true, via: "css-rule" });
  });

  it.each([
    ["a className built in code: a sidebar link", "src/layout/Sidebar.tsx", "<a\n", "no-class"],
    ["a className built in a template: the status pill", "src/components/StatusPill.tsx", "<span className={`pill", "no-class"],
  ])("agent only, %s", async (_name, file, open, reason) => {
    expect(await support(file, open)).toMatchObject({ direct: false, via: "css-rule", reason });
  });
});
