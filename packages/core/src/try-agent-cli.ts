/**
 * CLI for try-agent. From `product/`:
 *   npm run try-agent -w packages/core -- --prompt "make it denser" [--file F --line N] [--keep]
 * `INSPA_AGENT` picks the adapter (default `claude`; `fake` runs offline).
 */
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { claudeHint, tryAgent, type TryAgentOptions } from "./try-agent.js";

export const USAGE = `Usage: npm run try-agent -w packages/core -- --prompt "<change>" [--file <path>] [--line <n>] [--keep] [--agent claude|fake]

Copies examples/invoices to a temp dir, runs the agent on one element, prints its
events and the git diff, then deletes the copy. The real demo is never edited.

  --prompt   what to change (required)
  --file     target file in the demo (default src/billing/InvoiceTable.tsx)
  --line     1-based target line (default: first line starting with a JSX tag)
  --keep     keep the temp copy and print its path
  --agent    adapter to use (default: $INSPA_AGENT, then claude)`;

export function parseTryAgentArgs(argv: string[]): TryAgentOptions | "help" {
  const { values } = parseArgs({
    args: argv,
    options: {
      prompt: { type: "string", short: "p" },
      file: { type: "string", short: "f" },
      line: { type: "string", short: "l" },
      agent: { type: "string" },
      keep: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
    strict: true,
  });
  if (values.help) return "help";
  if (!values.prompt?.trim()) throw new Error("--prompt is required");
  const opts: TryAgentOptions = { prompt: values.prompt, keep: values.keep ?? false };
  if (values.file) opts.file = values.file;
  if (values.agent) opts.agentName = values.agent;
  if (values.line !== undefined) {
    const n = Number(values.line);
    if (!Number.isInteger(n) || n < 1) throw new Error(`--line must be a positive integer, got ${values.line}`);
    opts.line = n;
  }
  return opts;
}

/** Runs the CLI and returns the exit code. `overrides` lets tests inject an agent/output. */
export async function main(
  argv: string[],
  overrides: Partial<TryAgentOptions> & { error?: (line: string) => void } = {},
): Promise<number> {
  const { error = (l: string) => console.error(l), ...rest } = overrides;
  let opts: TryAgentOptions | "help";
  try {
    opts = parseTryAgentArgs(argv);
  } catch (err) {
    error(`${(err as Error).message}\n\n${USAGE}`);
    return 2;
  }
  if (opts === "help") {
    (rest.log ?? console.log)(USAGE);
    return 0;
  }
  const full = { ...opts, ...rest };
  try {
    await tryAgent(full);
    return 0;
  } catch (err) {
    const name = full.agent?.name ?? (full.agentName ?? process.env.INSPA_AGENT ?? "").trim().toLowerCase();
    error(name === "" || name === "claude" ? claudeHint(err) : `try-agent failed: ${(err as Error).message}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
