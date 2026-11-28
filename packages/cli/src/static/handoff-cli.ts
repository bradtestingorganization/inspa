/**
 * `inspa handoff`: "Send to engineers" from a terminal, in an HTML/CSS project (./handoff.ts).
 *
 *     inspa handoff "New pricing page" [--to owner/repo] [--draft-pr] [--notes "…"]
 *                   [--note index.html="…"] [--no-send] [--no-screenshots] [--dry-run]
 */
import type { CommandRunner, Screenshotter } from "@inspa/core";
import { HandoffSendError, sendToEngineers, type HandoffMode } from "./handoff.js";
import { isStaticProject } from "./project.js";

export const HANDOFF_HELP = `Usage: inspa handoff "<title>" [--to owner/repo] [--draft-pr] [--notes "<text>"]
                     [--note <page.html>="<text>"] [--no-send] [--no-screenshots] [--dry-run]

Send this HTML/CSS project to your engineers. Writes a hand-off package to
handoffs/<date>-<slug>/ (HANDOFF.md, before/after screenshots of each page, the token diff,
the component inventory, tokens as JSON and Tailwind, and the pages themselves), commits it,
pushes the design repository when it is on GitHub, and then, with your own gh:
  - opens an issue in the engineers' repository that links the design commit (the default), or
  - with --draft-pr, opens a draft pull request from your fork that adds the package under
    design/handoffs/ and touches nothing else.
--to is asked once and saved in inspa-handoff.json, with the mode. Nothing is hosted.

Options:
  --to <owner/repo>     The engineers' repository
  --draft-pr            Send it as a draft pull request from a fork instead of an issue
  --issue               Send it as an issue (the default; saved, like --draft-pr)
  --notes <text>        What the engineers should know, at the top of HANDOFF.md
  --note <page>=<text>  A note for one page (repeatable)
  --no-send             Write and commit the package only
  --no-screenshots      Skip the screenshots
  --dry-run             Write the package but push nothing and print the gh commands instead
`;

export interface HandoffArgs {
  title: string;
  to?: string;
  mode?: HandoffMode;
  notes?: string;
  pageNotes: Record<string, string>;
  noSend: boolean;
  noScreenshots: boolean;
  dryRun: boolean;
  help: boolean;
}

export function parseHandoffArgs(argv: readonly string[]): HandoffArgs {
  const out: HandoffArgs = { title: "", pageNotes: {}, noSend: false, noScreenshots: false, dryRun: false, help: false };
  const value = (i: number, flag: string) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) throw new HandoffSendError(`${flag} needs a value.`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    switch (a) {
      case "--to":
        out.to = value(i++, a);
        break;
      case "--draft-pr":
        out.mode = "draft-pr";
        break;
      case "--issue":
        out.mode = "issue";
        break;
      case "--notes":
        out.notes = value(i++, a);
        break;
      case "--note": {
        const v = value(i++, a);
        const eq = v.indexOf("=");
        if (eq < 1) throw new HandoffSendError(`--note takes <page.html>=<text> (got "${v}").`);
        out.pageNotes[v.slice(0, eq)] = v.slice(eq + 1);
        break;
      }
      case "--no-send":
        out.noSend = true;
        break;
      case "--no-screenshots":
        out.noScreenshots = true;
        break;
      case "--dry-run":
        out.dryRun = true;
        break;
      case "-h":
      case "--help":
        out.help = true;
        break;
      default:
        if (a.startsWith("-")) throw new HandoffSendError(`Unknown option ${a}.`);
        out.title = out.title ? `${out.title} ${a}` : a;
    }
  }
  return out;
}

export interface HandoffCliDeps {
  run?: CommandRunner;
  screenshot?: Screenshotter | null;
  date?: string;
}

export async function runHandoff(argv: readonly string[], io: { out: (t: string) => void; err: (t: string) => void }, cwd: string, deps: HandoffCliDeps = {}): Promise<number> {
  let args: HandoffArgs;
  try {
    args = parseHandoffArgs(argv);
  } catch (e) {
    io.err(`inspa handoff: ${(e as Error).message}\n\n${HANDOFF_HELP}`);
    return 1;
  }
  if (args.help) {
    io.out(HANDOFF_HELP);
    return 0;
  }
  if (!isStaticProject(cwd)) {
    io.err("inspa handoff: this folder is not an HTML/CSS project (it needs an index.html and no dev server of its own).\n");
    return 1;
  }
  try {
    const result = await sendToEngineers(cwd, {
      title: args.title || "Design update",
      ...(args.notes ? { notes: args.notes } : {}),
      pageNotes: args.pageNotes,
      ...(args.to ? { to: args.to } : {}),
      ...(args.mode ? { mode: args.mode } : {}),
      noSend: args.noSend,
      dryRun: args.dryRun,
      ...(deps.run ? { run: deps.run } : {}),
      ...(deps.date ? { date: deps.date } : {}),
      screenshot: args.noScreenshots ? null : deps.screenshot,
      out: io.out,
    });
    if (result.pkg.screenshotsSkipped) io.out(`No screenshots: ${result.pkg.screenshotsSkipped}.\n`);
    if (result.commit) io.out(`Committed ${result.commit.slice(0, 7)}${result.pushed ? " and pushed it" : ""}.\n`);
    if (args.dryRun) for (const c of result.commands) io.out(`Would run: ${c.join(" ")}\n`);
    return 0;
  } catch (e) {
    if (e instanceof HandoffSendError) {
      io.err(`inspa handoff: ${e.message}\n`);
      return 1;
    }
    throw e;
  }
}
