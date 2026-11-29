import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { DetachError, detachInstance, detachStepPrompt, rewriteJsxDetach, type LoadSource } from "../index.js";

/** The demo app (`examples/ledgerly`), read straight from the repo. */
const DEMO = fileURLToPath(new URL("../../../../examples/ledgerly/", import.meta.url));
const demo: LoadSource = (f) => {
  try {
    return readFileSync(DEMO + f, "utf8");
  } catch {
    return undefined;
  }
};
/** The demo with some files replaced or added. */
const withFiles =
  (files: Record<string, string>): LoadSource =>
  (f) =>
    files[f] ?? demo(f);

function at(code: string, needle: string): { line: number; column: number } {
  const i = code.indexOf(needle);
  if (i < 0) throw new Error(`no ${needle}`);
  const before = code.slice(0, i).split("\n");
  return { line: before.length, column: before[before.length - 1]!.length + 1 };
}

function refusal(fn: () => unknown): DetachError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(DetachError);
    return e as DetachError;
  }
  throw new Error("expected a refusal");
}

const PAGE = "src/billing/InvoicesPage.tsx";
const TABLE = "src/billing/InvoiceTable.tsx";

describe("rewriteJsxDetach (#495) on the demo's components", () => {
  it("StatusPill with a literal status: the label map and the class template are folded, its CSS is imported", () => {
    const code = demo(TABLE)!.replace("status={inv.status}", 'status="Overdue"');
    const r = rewriteJsxDetach(code, TABLE, at(code, "<StatusPill"), demo);
    expect(r.code).toContain(`            <td>
              <span className="pill pill--overdue">Overdue</span>
            </td>`);
    expect(r.code).not.toMatch(/<StatusPill|import \{ StatusPill/);
    // The component's import gives way to its stylesheet.
    expect(r.code.startsWith(`import "../components/StatusPill.css";\nimport { formatAmount`)).toBe(true);
    expect(r).toMatchObject({ tag: "StatusPill", componentFile: "src/components/StatusPill.tsx", importRemoved: "StatusPill", dropped: [] });
    const lines = r.code.split("\n");
    expect(lines[r.line - 1]!.slice(r.column - 1).startsWith("<span")).toBe(true);
  });

  it("StateMessage: literals substituted, defaults applied, absent props folded away, a JSX prop inlined; the other usage untouched", () => {
    const code = demo(PAGE)!;
    const r = rewriteJsxDetach(code, PAGE, at(code, `<StateMessage\n            title="No invoices yet"`), demo);
    expect(r.code).toContain(`        ) : state === "empty" ? (
          <div className="state-message state-message--neutral" role="status">
            <p className="state-message__title">No invoices yet</p>
            <p className="state-message__description">Create your first invoice to start getting paid.</p>
            <div className="state-message__action"><Button>New invoice</Button></div>
          </div>
        ) : (`);
    // The error state's StateMessage still uses the component, so its import stays.
    expect(r.code).toContain(`<StateMessage\n            tone="danger"`);
    expect(r.code).toContain(`import { StateMessage } from "../components/StateMessage.js";`);
    expect(r.importRemoved).toBeUndefined();
    expect(r.importsAdded).toEqual([`import "../components/StateMessage.css";`]);
    // Button is already imported: no second import.
    expect(r.code.match(/import \{ Button \}/g)).toHaveLength(1);
  });

  it("StateMessage with tone=danger: the ternary on tone is folded", () => {
    const code = demo(PAGE)!;
    const r = rewriteJsxDetach(code, PAGE, at(code, `<StateMessage\n            tone="danger"`), demo);
    expect(r.code).toContain(`<div className="state-message state-message--danger" role="alert">`);
    expect(r.code).toContain(`<div className="state-message__action"><Button variant="secondary">Try again</Button></div>`);
  });

  it("PageHeader: a plain reference stays a reference, a fragment prop becomes children", () => {
    const code = demo(PAGE)!;
    const r = rewriteJsxDetach(code, PAGE, at(code, "<PageHeader"), demo);
    expect(r.code).toContain(`    <>
      <header className="page-header">
        <div>
          <h1 className="page-header__title">Invoices</h1>
          {subtitle && <p className="page-header__subtitle">{subtitle}</p>}
        </div>
        <div className="page-header__actions">
          <Button variant="secondary">Export</Button>
          <Button>New invoice</Button>
        </div>
      </header>
      <Card>`);
    expect(r.importRemoved).toBe("PageHeader");
    expect(r.code).toContain(`import "../layout/PageHeader.css";\nimport { InvoiceTable }`);
    expect(r.code).not.toContain("PageHeader.js");
  });

  it("children: text and elements, a component used inside gets imported with its path rewritten", () => {
    const files = {
      "src/components/Badge.tsx": `import type { ReactNode } from "react";
import { Card } from "./Card.js";
import "./Badge.css";

export function Badge({ children, tone = "info" }: { children?: ReactNode; tone?: string }) {
  return (
    <Card className={"badge badge--" + tone}>
      <strong>{children}</strong>
    </Card>
  );
}
`,
      "src/billing/Summary.tsx": `import { Badge } from "../components/Badge.js";

export function Summary() {
  return (
    <div>
      <Badge tone="paid">Paid</Badge>
      <Badge>
        <em>Due</em> soon
      </Badge>
    </div>
  );
}
`,
    };
    const load = withFiles(files);
    const code = files["src/billing/Summary.tsx"];
    const r = rewriteJsxDetach(code, "src/billing/Summary.tsx", at(code, "<Badge tone"), load);
    expect(r.code).toBe(`import { Badge } from "../components/Badge.js";
import { Card } from "../components/Card.js";
import "../components/Badge.css";

export function Summary() {
  return (
    <div>
      <Card className="badge badge--paid">
        <strong>Paid</strong>
      </Card>
      <Badge>
        <em>Due</em> soon
      </Badge>
    </div>
  );
}
`);
    const r2 = rewriteJsxDetach(code, "src/billing/Summary.tsx", at(code, "<Badge>"), load);
    expect(r2.code).toContain(`      <Card className="badge badge--info">
        <strong>
          <em>Due</em> soon
        </strong>
      </Card>`);
    // The first Badge still uses the component.
    expect(r2.code).toContain(`import { Badge } from "../components/Badge.js";`);
    expect(r2.code).toContain(`<Badge tone="paid">Paid</Badge>`);
  });

  it("props read as props.x, a key moved onto the root, unused props reported as dropped", () => {
    const files = {
      "src/components/Tag.tsx": `export default function Tag(props: { label: string; count?: number }) {
  return <span className="tag" data-count={props.count}>{props.label}</span>;
}
`,
    };
    const code = `import Tag from "../components/Tag";

export const List = () => <ul>{["a"].map((x) => <Tag key={x} label="A" title="t" />)}</ul>;
`;
    const r = rewriteJsxDetach(code, "src/billing/List.tsx", at(code, "<Tag"), withFiles(files));
    expect(r.code).toBe(`
export const List = () => <ul>{["a"].map((x) => <span key={x} className="tag">A</span>)}</ul>;
`);
    expect(r.dropped).toEqual(["title"]);
  });
});

describe("rewriteJsxDetach refusals (#495): no code change, a plain reason, the agent suggested", () => {
  const SITE = "src/billing/X.tsx";
  const site = (jsx: string, imp = `import { C } from "../components/C.js";`) => `${imp}\n\nexport function X() {\n  return <div>${jsx}</div>;\n}\n`;
  const comp = (src: string) => withFiles({ "src/components/C.tsx": src });

  it("the demo's StatusPill in the table: the status comes from data and the label map is module-local", () => {
    const code = demo(TABLE)!;
    const e = refusal(() => rewriteJsxDetach(code, TABLE, at(code, "<StatusPill"), demo));
    expect(e.reason).toBe("local");
    expect(e.message).toContain("STATUS_LABEL");
    expect(e.message).toContain("status={inv.status}");
    expect(e.message).toMatch(/Prompt the agent/);
  });

  it("spreads: the demo's Card and Button spread their rest props", () => {
    const code = demo(PAGE)!;
    expect(refusal(() => rewriteJsxDetach(code, PAGE, at(code, "<Card>"), demo)).reason).toBe("spread");
    expect(refusal(() => rewriteJsxDetach(code, PAGE, at(code, `<Button variant="secondary">Export`), demo)).reason).toBe("spread");
    const spreadSite = site(`<C {...p} />`);
    expect(refusal(() => rewriteJsxDetach(spreadSite, SITE, at(spreadSite, "<C"), comp(`export function C() { return <b />; }`))).reason).toBe("spread");
  });

  it("hooks", () => {
    const code = site(`<C />`);
    const e = refusal(() => rewriteJsxDetach(code, SITE, at(code, "<C"), comp(`import { useState } from "react";\nexport function C() {\n  const [n] = useState(0);\n  return <b>{n}</b>;\n}\n`)));
    expect(e.reason).toBe("hooks");
    expect(e.message).toContain("useState");
  });

  it("early returns and logic before the return", () => {
    const code = site(`<C on />`);
    expect(refusal(() => rewriteJsxDetach(code, SITE, at(code, "<C"), comp(`export function C({ on }: { on?: boolean }) {\n  if (!on) return null;\n  return <b />;\n}\n`))).reason).toBe("early-return");
    expect(refusal(() => rewriteJsxDetach(code, SITE, at(code, "<C"), comp(`export function C({ on }: { on?: boolean }) {\n  const x = on ? 1 : 2;\n  return <b>{x}</b>;\n}\n`))).reason).toBe("logic");
  });

  it("a prop it can't substitute safely (a call)", () => {
    const code = site(`<C label={format(1)} />`);
    const e = refusal(() => rewriteJsxDetach(code, SITE, at(code, "<C"), comp(`export function C({ label }: { label: string }) {\n  return <b>{label}</b>;\n}\n`)));
    expect(e.reason).toBe("props");
    expect(e.message).toContain("format(1)");
  });

  it("a name clash with the call site's own binding", () => {
    const code = `import { C } from "../components/C.js";\n\nconst Icon = () => null;\nexport function X() {\n  return <div><C /></div>;\n}\n`;
    const e = refusal(() => rewriteJsxDetach(code, SITE, at(code, "<C"), comp(`import { Icon } from "./Icon.js";\nexport function C() {\n  return <b><Icon /></b>;\n}\n`)));
    expect(e.reason).toBe("name-clash");
  });

  it("not a component instance, or not from the repo", () => {
    const code = site(`<C />`, `import { C } from "some-ui";`);
    expect(refusal(() => rewriteJsxDetach(code, SITE, at(code, "<div"), demo)).reason).toBe("not-instance");
    expect(refusal(() => rewriteJsxDetach(code, SITE, at(code, "<C"), demo)).reason).toBe("not-repo");
  });
});

describe("detachInstance (#495) on disk", () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("rewrites the call site's file only and reports the diff and the new src", async () => {
    dir = await mkdtemp(join(tmpdir(), "inspa-detach-"));
    await cp(join(DEMO, "src"), join(dir, "src"), { recursive: true });
    const code = await readFile(join(dir, PAGE), "utf8");
    const { line, column } = at(code, "<PageHeader");
    const before = await readFile(join(dir, "src/layout/PageHeader.tsx"), "utf8");
    const r = await detachInstance(dir, { src: `${PAGE}:${line}:${column}` });
    expect(r).toMatchObject({ file: PAGE, tag: "PageHeader", src: `${PAGE}:${line}:${column}`, importRemoved: "PageHeader" });
    expect(r.diff.diff).toContain(`+      <header className="page-header">`);
    expect(await readFile(join(dir, PAGE), "utf8")).toContain(`<h1 className="page-header__title">Invoices</h1>`);
    expect(await readFile(join(dir, "src/layout/PageHeader.tsx"), "utf8")).toBe(before);
    expect(detachStepPrompt(r.tag)).toBe("Detach <PageHeader>");
  });

  it("a refusal leaves the file as it was", async () => {
    dir = await mkdtemp(join(tmpdir(), "inspa-detach-"));
    await cp(join(DEMO, "src"), join(dir, "src"), { recursive: true });
    const code = await readFile(join(dir, PAGE), "utf8");
    const { line, column } = at(code, "<Card>");
    await expect(detachInstance(dir, { src: `${PAGE}:${line}:${column}` })).rejects.toMatchObject({ reason: "spread" });
    expect(await readFile(join(dir, PAGE), "utf8")).toBe(code);
  });
});
