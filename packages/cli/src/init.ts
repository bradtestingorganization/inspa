import { NEXT_PACKAGE } from "./init-next.js";
import type { CliIO } from "./index.js";
import { runInitAgent, type InitAgentOptions } from "./init-agent.js";
import { applyInitPlan, InitPlanStale, planInit, renderInitPlan, type InitPlan } from "./init-plan.js";
import { inspaHere } from "./inspa-command.js";

export { defaultCliRoot, INSTALL_COMMAND, installCommand, nextInstall, nextInstallCommand } from "./init-plan.js";
export { applyInitPlan, InitPlanStale, planInit, renderInitPlan, type InitPlan };

export { NEXT_PACKAGE };

/** Why a Next.js app is asked to install anything, when a Vite app usually is not. One sentence, also in https://inspa.app/docs/cli.html. */
export const NEXT_NEEDS_INTEGRATION =
  "A Next.js app needs this integration for now: Inspa cannot yet find an element's source in a running Next.js app without it (in a Vite app it usually can, so there the plugin is optional).";

const indented = (lines: string): string => lines.replace(/^/gm, "  ");

/** The install command(s) of a plan, indented, with the sentence about them when there is one. */
function installBlock(plan: InitPlan): string {
  return `${indented(plan.install ?? "")}\n${plan.installNote ? `\n${plan.installNote}\n` : ""}`;
}

/**
 * `inspa init` in a Next.js app with no next.config yet: print the manual steps (`withInspa`
 * in a new config, `<InspaScript />` in the layout). When a next.config exists, the plan
 * (init-plan.ts) edits it and the layout instead.
 */
function printNextSteps(io: CliIO, plan: InitPlan): number {
  io.out(
    `This looks like a Next.js app, but it has no next.config for inspa init to edit; add Inspa by hand:\n\n` +
      `1. Install the Next.js integration:\n\n${installBlock(plan)}\n` +
      `2. Create next.config.mjs and wrap your config in withInspa:\n\n` +
      `  import { withInspa } from "${NEXT_PACKAGE}";\n\n` +
      `  export default withInspa({\n    // your existing Next.js config\n  });\n\n` +
      `   (CommonJS: \`const { withInspa } = require("${NEXT_PACKAGE}"); module.exports = withInspa({ ... });\`)\n\n` +
      `3. Load the overlay: run \`${inspaHere("init")}\` again once the config exists, and it adds \`<InspaScript />\` to your root layout (App Router) or pages/_app (Pages Router).\n\n` +
      `4. Run \`${inspaHere()}\` from this folder.\n\n` +
      `${NEXT_NEEDS_INTEGRATION}\n` +
      `Next.js support is in preview; see packages/next/README.md for details.\n`,
  );
  return 0;
}

/** The question was not answered: input ended (Ctrl+D, a closed pipe) before a line was entered. */
export class NoAnswer extends Error {
  constructor() {
    super("no answer (the input ended)");
  }
}

/**
 * Ask a yes/no question on the terminal. Anything but y / yes is a no. Rejects with `NoAnswer`
 * when the input ends before an answer, so that is never taken for a yes or a plain no.
 */
export async function askYesNo(
  question: string,
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
): Promise<boolean> {
  const { createInterface } = await import("node:readline");
  const rl = createInterface({ input, output });
  return new Promise<boolean>((done, fail) => {
    let answered = false;
    rl.once("close", () => {
      if (!answered) fail(new NoAnswer());
    });
    rl.question(question, (answer) => {
      answered = true;
      rl.close();
      done(/^y(es)?$/i.test(answer.trim()));
    });
  });
}

/** How `inspa init` is run. With `agent`, the coding agent is set up too (init-agent.ts). */
export interface InitOptions extends Partial<InitAgentOptions> {
  /** `--dry-run`: print the diff, write nothing. Exit 1 when there is a change to make, 0 when there is none. */
  dryRun?: boolean | undefined;
}

/**
 * `inspa init`: add the Inspa Vite plugin to the vite.config in `cwd` (or wrap its next.config
 * in `withInspa` and add `<InspaScript />` to its root layout or custom App). The change is planned first (`planInit`, init-plan.ts), printed as a unified
 * diff and written only after a yes: `yes` answers up front, `confirm` asks, and with neither
 * (a script, CI) nothing is written and the exit code is 1. `dryRun` stops after the diff.
 *
 * With `agent` (#594), also wire the Inspa MCP server, hooks and skills into that coding agent
 * (its own diff and question); then a missing vite.config is only a note. With `agent.remove`
 * (#1380) only the agent set-up is taken out; the config stays.
 *
 * Resolves with the exit code: 0 done, nothing to do, or declined; 1 not written (no config, a
 * config it can't edit, no way to ask, no answer because the input ended, or a dry run that found a change to make).
 */
export async function runInit(io: CliIO, cwd: string = process.cwd(), cliRoot?: string, opts: InitOptions = {}): Promise<number> {
  try {
    return await runInitSteps(io, cwd, cliRoot, opts);
  } catch (e) {
    if (!(e instanceof NoAnswer)) throw e;
    io.err(`\ninspa init: ${e.message}, so nothing more was changed. Run it again and answer y, or pass --yes.\n`);
    return 1;
  }
}

async function runInitSteps(io: CliIO, cwd: string, cliRoot: string | undefined, opts: InitOptions): Promise<number> {
  const plan = () => planInit(cwd, { cliRoot });
  if (!opts.agent) return runInitConfig(io, plan(), opts);
  const agent: InitAgentOptions = { ...opts, agent: opts.agent };
  if (opts.remove) return runInitAgent(io, cwd, agent);
  const p = plan();
  let configCode = 0;
  if (p.status === "no-config" && p.target === "none") {
    io.out(`No vite.config in ${cwd}; skipping the Vite plugin step (run \`inspa init\` in your app's folder for it).\n\n`);
  } else if (p.status !== "already") {
    // Already set up: `--agent` skips the config step silently.
    configCode = await runInitConfig(io, p, opts);
    io.out("\n");
  }
  return Math.max(configCode, await runInitAgent(io, cwd, agent));
}

/** The config half of `inspa init`: show the plan, ask, write. */
async function runInitConfig(io: CliIO, plan: InitPlan, opts: InitOptions): Promise<number> {
  const name = plan.config?.name ?? "";
  const next = plan.target === "next";
  if (plan.status === "no-config") {
    if (next) return printNextSteps(io, plan);
    io.err(
      `inspa init: no Vite config found in ${plan.cwd}\n` +
        "Looked for vite.config.{ts,mts,cts,js,mjs,cjs} and next.config.{ts,mts,mjs,js,cjs}.\n" +
        "Run this from the root of your React + Vite app (the folder with vite.config.ts).\n" +
        "For a Next.js app, run it next to next.config.{ts,mjs,js}.\n",
    );
    return 1;
  }
  // What init won't edit, each with the lines to paste. In a Next.js app this can come after files it did write.
  const manualText = plan.manualSteps
    .map(
      (step) =>
        `inspa init: couldn't edit ${step.name} automatically: ${step.reason}\n\n` +
        // Whole sentences: https://inspa.app/docs/troubleshooting.html quotes them and its test looks for them in this file.
        `${!next ? "Add these lines by hand:" : step.name === name ? "Wrap your config by hand:" : "Add the overlay by hand:"}\n\n${step.manual}\n`,
    )
    .join("\n");
  const notes = (plan.notes ?? []).map((note) => `\n${note}`).join("");
  const why = `${notes}${next ? `\n${NEXT_NEEDS_INTEGRATION}\n` : ""}`;
  if (plan.status === "manual") {
    io.err(`${manualText}\nThen install ${next ? "it" : "the plugin"}:\n\n${installBlock(plan)}${why}`);
    return 1;
  }
  const installHint = `\nIf you haven't yet, install ${next ? "it" : "the plugin"}:\n\n${installBlock(plan)}${why}`;
  if (plan.status === "already") {
    io.out(`${name} already uses ${next ? "withInspa, and the overlay is loaded" : "the Inspa plugin"}; nothing to change.\n${installHint}`);
    return 0;
  }

  const n = plan.files.length;
  io.out(`inspa init would change ${n === 1 ? plan.files[0]!.name : `${n} files`}:\n\n${renderInitPlan(plan, io.color ?? false)}\n`);
  if (opts.dryRun) {
    if (manualText) io.err(`${manualText}\n`);
    io.out(`Dry run: nothing was written. Run \`inspa init\` to make ${n === 1 ? "this change" : "these changes"}.\n`);
    return 1;
  }
  if (!opts.yes) {
    if (!opts.confirm) {
      io.err("inspa init: nothing was changed. This needs a yes: run it in a terminal to be asked, or pass --yes.\n");
      return 1;
    }
    if (!(await opts.confirm(`Write ${n === 1 ? "this change" : "these changes"}? [y/N] `))) {
      io.out("Nothing was changed.\n");
      return 0;
    }
  }
  try {
    applyInitPlan(plan);
  } catch (e) {
    if (!(e instanceof InitPlanStale)) throw e;
    io.err(`inspa init: ${e.message}, so nothing was written. Run it again to see the new diff.\n`);
    return 1;
  }
  for (const f of plan.files) io.out(`${f.create ? "Created" : "Updated"} ${f.name}:\n${f.edits.map((e) => `  - ${e}\n`).join("")}`);
  if (manualText) io.err(`\n${manualText}`);
  io.out(installHint);
  if (next) io.out(`\nThen run \`${inspaHere()}\` from this folder.\n`);
  if (!next) {
    io.out(
      `\nOptional: if a query parameter shows your app's empty/error states (e.g. ?state=empty), declare them so the\n` +
        `Inspector's Data row can switch between them:\n\n  inspa({ dataStates: { query: "state", values: ["empty", "error"] } })\n`,
    );
  }
  // Written, but a step is left to do by hand: not a finished set-up.
  return manualText ? 1 : 0;
}
