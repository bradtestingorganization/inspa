/**
 * `inspa open <github pull request url>` (#1670): start the launcher in the browser on that pull request.
 *
 *     inspa open https://github.com/acme/site/pull/12 [--port <port>] [--no-open]
 *
 * It is `inspa desktop` with the browser sent to `/?pull=1&owner=…&repo=…&pr=…`: the launcher page asks GitHub
 * what the pull request is, shows the confirmation (repo, branch, author, FORK or not, "runs this project's code"),
 * and only Open downloads, installs and starts anything (packages/ui/src/launcher/screens/open-pull/, #1668).
 * The URL gives the repository and the number only; the branch and commit are GitHub's.
 */
import type { CliIO } from "../index.js";
import { runDesktop, type DesktopDeps } from "./index.js";

export const OPEN_HELP = `Usage: inspa open <pull request url> [options]

Open a GitHub pull request's branch in Inspa: starts the Inspa launcher in your browser,
shows who made the pull request and where it comes from, and once you press Open,
downloads the repository (or uses your copy), gets the branch in a folder of its own,
installs, starts the app and opens the editor.

  inspa open https://github.com/acme/site/pull/12

Options:
  -p, --port <port>  Port for the launcher (default 0: any free port)
      --no-open      Don't open the browser, just print the URL
  -h, --help         Show this help
`;

export interface PullRef {
  owner: string;
  repo: string;
  pr: number;
}

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
// Not hidden and not an option, as the launcher (`parseFullName`), the desktop app (deep_link.rs `is_repo`) and Cloud
// (pages/open-in-inspa.ts) refuse both (#1744).
const REPO = /^(?![.-])[A-Za-z0-9._-]{1,100}$/;

/**
 * An argument as it may be printed back: without control characters, ANSI escapes' ESC, or the invisible
 * direction and zero-width marks (a pasted argument must not reach the terminal as anything but text).
 */
export const printable = (s: string) => s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "");

/** `https://github.com/<owner>/<repo>/pull/<n>` (and its `/files`, `/commits` pages), else an Error in words. */
export function parsePullUrl(raw: string): PullRef {
  const refuse = () => new Error(`"${printable(raw).slice(0, 200)}" is not a GitHub pull request address. It looks like https://github.com/owner/repo/pull/12`);
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw refuse();
  }
  if (u.protocol !== "https:" || u.hostname !== "github.com" || u.port || u.username || u.password) throw refuse();
  const m = /^\/([^/]+)\/([^/]+)\/pull\/(\d{1,9})(?:\/(?:files|commits|checks|changes)?)?\/?$/.exec(u.pathname);
  if (m && OWNER.test(m[1]!) && /^[.-]/.test(m[2]!)) {
    // A pull request address in shape, but a repository name Inspa never opens: say which and why, not "not an address".
    const name = printable(m[2]!).slice(0, 100);
    throw new Error(`"${printable(raw).slice(0, 200)}" names the repository "${name}", which starts with "${name[0]}": Inspa does not open a repository whose name starts with "-" or "." (it could be read as a command option or a hidden folder).`);
  }
  if (!m || !OWNER.test(m[1]!) || !REPO.test(m[2]!) || m[2]!.endsWith(".git") || Number(m[3]) < 1) throw refuse();
  return { owner: m[1]!, repo: m[2]!, pr: Number(m[3]) };
}

/** The launcher page's address for a pull request. */
export function pullPage(launcherUrl: string, ref: PullRef): string {
  const u = new URL(launcherUrl);
  u.search = new URLSearchParams({ pull: "1", owner: ref.owner, repo: ref.repo, pr: String(ref.pr) }).toString();
  return u.href;
}

export interface OpenOptions {
  url: string | null;
  /** Passed on to `inspa desktop`. */
  desktopArgs: string[];
  help: boolean;
}

/** Parse `inspa open`'s arguments. Throws an Error with the reason on bad input. */
export function parseOpenArgs(argv: readonly string[]): OpenOptions {
  const opts: OpenOptions = { url: null, desktopArgs: [], help: false };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i]!;
    const eq = raw.startsWith("--") ? raw.indexOf("=") : -1;
    const name = eq > 0 ? raw.slice(0, eq) : raw;
    // `case` labels are what the docs drift tests read (cli-docs.test.ts and commands-drift.test.mjs, next to the docs in Inspa Cloud).
    switch (name) {
      case "-h":
      case "--help":
        opts.help = true;
        break;
      case "--no-open":
        opts.desktopArgs.push("--no-open");
        break;
      case "-p":
      case "--port": {
        // Checked here, so a bad or missing port is answered with this command's help, not `inspa desktop`'s,
        // and a following option (`--port --no-open`) is not taken for the value.
        const v = eq > 0 ? raw.slice(eq + 1) : argv[i + 1];
        if (v === undefined || !/^\d{1,5}$/.test(v) || Number(v) > 65535) {
          throw new Error(`--port needs a number from 0 to 65535${v === undefined || v.startsWith("-") ? "" : ` (got "${printable(v).slice(0, 40)}")`}`);
        }
        if (eq <= 0) i++;
        opts.desktopArgs.push("--port", v);
        break;
      }
      default:
        if (name.startsWith("-")) throw new Error(`Unknown option: ${printable(name).slice(0, 80)}`);
        if (opts.url !== null) throw new Error(`Unexpected argument: ${printable(name).slice(0, 200)}`);
        opts.url = raw;
    }
  }
  return opts;
}

/** Run `inspa open`. Resolves with the exit code after Ctrl+C, or at once on bad arguments. */
export async function runOpen(argv: readonly string[], io: CliIO, deps: DesktopDeps & { openBrowser?: (url: string) => void } = {}): Promise<number> {
  let opts: OpenOptions;
  try {
    opts = parseOpenArgs(argv);
  } catch (e) {
    io.err(`${(e as Error).message}\n\n${OPEN_HELP}`);
    return 1;
  }
  if (opts.help) {
    io.out(OPEN_HELP);
    return 0;
  }
  if (!opts.url) {
    io.err(`inspa open needs one pull request address.\n\n${OPEN_HELP}`);
    return 1;
  }
  let ref: PullRef;
  try {
    ref = parsePullUrl(opts.url);
  } catch (e) {
    io.err(`inspa: ${(e as Error).message}\n`);
    return 1;
  }
  const noOpen = opts.desktopArgs.includes("--no-open");
  const { openBrowser: open, onStart, ...more } = deps;
  const browse = open ?? (await import("../index.js")).openBrowser;
  return runDesktop(opts.desktopArgs, io, {
    ...more,
    // runDesktop skips this with --no-open; then the page's address is printed instead.
    openBrowser: (url) => browse(pullPage(url, ref)),
    onStart: (launcher) => {
      const page = pullPage(launcher.url, ref);
      io.out(noOpen ? `Open this in your browser: ${page}\n` : `Opening ${ref.owner}/${ref.repo} pull request #${ref.pr}: ${page}\n`);
      onStart?.(launcher);
    },
  });
}
