import { describe, expect, it } from "vitest";
import { findCommand } from "./index.js";
import { ProposalInfoSchema, ProposalNameSchema, ProposalRefusalSchema } from "./proposals.js";
import { ErrorReplySchema } from "./command.js";

/** The answers below are shaped as cli `proposals-api.ts` and core `proposals.ts` build them. */
const cmd = (method: "GET" | "POST", path: string) => {
  const c = findCommand(method, path);
  if (!c) throw new Error(`no command for ${method} ${path}`);
  return c;
};

const TABLE = "src/billing/InvoiceTable.tsx";
const proposal = {
  name: "StatusCell",
  file: TABLE,
  line: 41,
  column: 13,
  snippet: '<td className="status">\n  <StatusPill status={inv.status} />\n</td>',
  tag: "td",
  target: "src/components/StatusCell.tsx",
  createdAt: "2026-11-28T16:59:24.000Z",
  proposalFile: "inspa/drafts/status-cell/StatusCell.tsx",
  route: "/__inspa/proposal/StatusCell",
  from: `${TABLE}:41:13`,
  props: ["inv"],
  variants: ["Default"],
  rootSrc: "inspa/drafts/status-cell/StatusCell.tsx:12:10",
};
/** As cli `draftImportWarning` builds it for a proposal whose draft imports a package the app doesn't have (#392). */
const draftImports = {
  findings: [{ file: "inspa/drafts/status-cell/StatusCell.tsx", line: 2, specifier: "left-pad", rule: "draft-imports-outside" }],
  lines: ["inspa/drafts/status-cell/StatusCell.tsx:2 left-pad (draft-imports-outside: the app has no such package)"],
  sentence: "This draft uses something the app doesn't have.",
};
const diff = { file: TABLE, status: "modified", diff: "@@ -41,3 +41,1 @@\n-<td>\n+<StatusCell inv={inv} />", added: 1, removed: 3, line: 41 };

describe("proposal commands", () => {
  it("are found by method and path", () => {
    const names: Array<["GET" | "POST" | "HEAD", string, string]> = [
      ["GET", "/api/proposals", "components.proposals"],
      ["HEAD", "/api/proposals", "components.proposals"],
      ["POST", "/api/proposals", "components.propose"],
      ["POST", "/api/proposals/rename", "components.renameProposal"],
      ["POST", "/api/proposals/discard", "components.discardProposal"],
      ["GET", "/api/proposals/matches", "components.proposalMatches"],
      ["POST", "/api/proposals/promote", "components.promoteProposal"],
    ];
    for (const [method, path, name] of names) expect(findCommand(method, path)?.name, `${method} ${path}`).toBe(name);
    expect(findCommand("GET", "/api/proposals/promote"), "405 Use POST").toBeUndefined();
    expect(findCommand("POST", "/api/proposals/matches")).toBeUndefined();
    expect(findCommand("POST", "/api/proposals/StatusCell")).toBeUndefined();
  });

  it("check a proposal name and a proposal", () => {
    expect(ProposalNameSchema.safeParse("StatusCell").success).toBe(true);
    expect(ProposalNameSchema.parse("  StatusCell ")).toBe("StatusCell");
    expect(ProposalNameSchema.safeParse("statusCell").success, "PascalCase").toBe(false);
    expect(ProposalNameSchema.safeParse("Status-Cell").success).toBe(false);
    expect(ProposalNameSchema.safeParse("").success).toBe(false);
    expect(ProposalNameSchema.safeParse("A" + "b".repeat(80)).success, "80 characters at most").toBe(false);

    expect(ProposalInfoSchema.safeParse(proposal).success).toBe(true);
    const { rootSrc: _, ...noRoot } = proposal;
    expect(ProposalInfoSchema.safeParse(noRoot).success, "no root element").toBe(true);
    expect(ProposalInfoSchema.safeParse({ ...proposal, route: "/StatusCell" }).success).toBe(false);
    expect(ProposalInfoSchema.safeParse({ ...proposal, line: 0 }).success).toBe(false);
    expect(ProposalInfoSchema.safeParse({ ...proposal, variants: "Default" }).success).toBe(false);
  });

  it("check the list and Make component", () => {
    const list = cmd("GET", "/api/proposals");
    expect(list.response.safeParse({ proposals: [] }).success).toBe(true);
    expect(list.response.safeParse({ proposals: [proposal] }).success).toBe(true);
    expect(list.response.safeParse({}).success).toBe(false);

    const create = cmd("POST", "/api/proposals");
    expect(create.request.safeParse({ src: `${TABLE}:41:13`, name: "StatusCell", route: "/" }).success).toBe(true);
    expect(create.request.safeParse({ src: `${TABLE}:41:13#4.2`, name: "StatusCell" }).success, "a stamped selection token").toBe(true);
    expect(create.request.safeParse({ src: " ", name: "StatusCell" }).success, "src is required").toBe(false);
    expect(create.request.safeParse({ src: `${TABLE}:41:13` }).success, "name is required").toBe(false);
    expect(create.request.safeParse({ src: `${TABLE}:41:13`, name: "StatusCell", route: "//evil.example" }).success).toBe(false);
    const made = { ok: true, proposal, files: [proposal.proposalFile], message: "Proposed <StatusCell> (scratch, not in the repo)", step: 1 };
    expect(create.response.safeParse(made).success).toBe(true);
    const { step: _, ...noSession } = made;
    expect(create.response.safeParse(noSession).success, "no session: no step").toBe(true);
    expect(create.response.safeParse({ ...made, ok: false }).success).toBe(false);
    expect(create.response.safeParse({ ...made, files: [] }).success).toBe(false);
  });

  it("check rename, discard and the matches", () => {
    const rename = cmd("POST", "/api/proposals/rename");
    expect(rename.request.safeParse({ name: "StatusCell", to: "InvoiceStatus" }).success).toBe(true);
    expect(rename.request.safeParse({ name: "StatusCell" }).success, "to is required").toBe(false);
    expect(rename.request.safeParse({ name: "StatusCell", to: "invoice status" }).success).toBe(false);
    const renamed = {
      ...proposal,
      name: "InvoiceStatus",
      target: "src/components/InvoiceStatus.tsx",
      proposalFile: "inspa/drafts/invoice-status/InvoiceStatus.tsx",
      route: "/__inspa/proposal/InvoiceStatus",
    };
    expect(
      rename.response.safeParse({
        ok: true,
        proposal: renamed,
        files: [renamed.proposalFile],
        message: "Renamed proposal <StatusCell> to <InvoiceStatus>",
        step: 2,
      }).success,
    ).toBe(true);

    const discard = cmd("POST", "/api/proposals/discard");
    expect(discard.request.safeParse({ name: "StatusCell" }).success).toBe(true);
    expect(discard.request.safeParse({}).success).toBe(false);
    expect(discard.response.safeParse({ ok: true, name: "StatusCell", files: [], message: "Discarded proposal <StatusCell>", step: 3 }).success).toBe(true);
    expect(discard.response.safeParse({ ok: true, name: "StatusCell", files: [proposal.proposalFile], message: "x" }).success, "scratch only: no file").toBe(
      false,
    );

    const matches = cmd("GET", "/api/proposals/matches");
    expect(matches.request.safeParse({ name: "StatusCell" }).success).toBe(true);
    expect(matches.request.safeParse({}).success).toBe(false);
    const spot = { src: "src/billing/Overdue.tsx:20:9", file: "src/billing/Overdue.tsx", line: 20, column: 9, preview: '<td className="status">' };
    expect(matches.response.safeParse({ matches: [] }).success).toBe(true);
    expect(matches.response.safeParse({ matches: [spot] }).success).toBe(true);
    expect(matches.response.safeParse({ matches: [{ ...spot, preview: "x".repeat(121) }] }).success).toBe(false);
    expect(matches.response.safeParse({ matches: Array.from({ length: 51 }, () => spot) }).success, "50 at most").toBe(false);
  });

  it("check Promote", () => {
    const promote = cmd("POST", "/api/proposals/promote");
    expect(promote.request.safeParse({ name: "StatusCell" }).success).toBe(true);
    expect(promote.request.safeParse({ name: "StatusCell", also: ["src/billing/Overdue.tsx:20:9"], route: "/invoices" }).success).toBe(true);
    expect(promote.request.safeParse({ name: "StatusCell", also: ["src/billing/Overdue.tsx"] }).success, "a spot has line and column").toBe(false);
    expect(promote.request.safeParse({ name: "StatusCell", also: "src/a.tsx:1:1" }).success).toBe(false);
    expect(promote.request.safeParse({ name: "StatusCell", also: Array.from({ length: 51 }, (_, i) => `src/a.tsx:${i + 1}:1`) }).success).toBe(false);

    const promoted = {
      ok: true,
      name: "StatusCell",
      componentFile: "src/components/StatusCell.tsx",
      file: TABLE,
      src: `${TABLE}:41:13`,
      files: [TABLE, "src/components/StatusCell.tsx"],
      spots: 1,
      tag: "td",
      diffs: [diff, { file: "src/components/StatusCell.tsx", status: "added", diff: "@@ -0,0 +1,5 @@", added: 5, removed: 0 }],
      message: "Promoted <StatusCell> to a component",
      step: 4,
    };
    expect(promote.response.safeParse(promoted).success).toBe(true);
    expect(promote.response.safeParse({ ...promoted, diffs: [] }).success, "diffs are a nicety").toBe(true);
    expect(promote.response.safeParse({ ...promoted, spots: 0 }).success).toBe(false);
    expect(promote.response.safeParse({ ...promoted, files: ["src/components/StatusCell.tsx"] }).success).toBe(false);
  });

  it("keep the draft import warning on Make component, rename and the list (#392)", () => {
    const made = {
      ok: true,
      proposal,
      files: [proposal.proposalFile],
      message: "Proposed <StatusCell>. This draft uses something the app doesn't have.",
      step: 1,
    };
    for (const [method, path] of [
      ["POST", "/api/proposals"],
      ["POST", "/api/proposals/rename"],
    ] as const) {
      const c = cmd(method, path);
      const parsed = c.response.safeParse({ ...made, draftImports });
      expect(parsed.success, path).toBe(true);
      expect((parsed.data as { draftImports?: unknown }).draftImports, `${path} keeps draftImports`).toEqual(draftImports);
      expect(c.response.safeParse(made).success, `${path} clean: no draftImports`).toBe(true);
      const badRule = { ...draftImports, findings: [{ ...draftImports.findings[0], rule: "other" }] };
      expect(c.response.safeParse({ ...made, draftImports: badRule }).success, "core's two rules only").toBe(false);
      expect(c.response.safeParse({ ...made, draftImports: { lines: [], sentence: "" } }).success, "findings are required").toBe(false);
    }
    const list = cmd("GET", "/api/proposals");
    const parsed = list.response.safeParse({ proposals: [{ ...proposal, draftImports }, proposal] });
    expect(parsed.success).toBe(true);
    const [crossing, clean] = (parsed.data as { proposals: Array<{ draftImports?: unknown }> }).proposals;
    expect(crossing?.draftImports, "the list keeps draftImports").toEqual(draftImports);
    expect(clean?.draftImports).toBeUndefined();
  });

  it("refuse with an error reply and core's reasons", () => {
    expect(ErrorReplySchema.safeParse({ ok: false, error: "There is already a proposal named StatusCell. Pick another name.", reason: "exists" }).success).toBe(
      true,
    );
    expect(ErrorReplySchema.safeParse({ ok: false, error: "Another edit is still running. Wait for it to finish.", reason: "busy" }).success).toBe(true);
    expect(ErrorReplySchema.safeParse({ error: "Use POST" }).success).toBe(true);
    for (const r of ["invalid-name", "exists", "not-found", "moved", "unsafe", "invalid"]) expect(ProposalRefusalSchema.safeParse(r).success, r).toBe(true);
    expect(ProposalRefusalSchema.safeParse("busy").success, "busy is a 409, not core's").toBe(false);
  });
});
