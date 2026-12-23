/**
 * Stand-ins for the `claude` and `codex` programs, for tests of signing in: shell scripts that answer the same commands
 * with the same words, and keep what they know as empty files in `dir`. `finish(id)` is the person finishing in the
 * browser. Claude Code also takes the code "good". Every start is noted in `runs()`.
 */
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type FakeId = "claude" | "codex";
export const FAKE_PAGE = { claude: "https://claude.example.test/oauth/authorize?x=1", codex: "https://auth.example.test/oauth/authorize?x=2" };

const wait = (id: FakeId) => `while [ ! -f "$d/${id}-finish" ]; do sleep 0.05; done; rm -f "$d/${id}-finish"; : > "$d/${id}-in"`;

const scripts = (dir: string): Record<FakeId, string> => ({
  claude: `#!/bin/sh
d="${dir}"
echo "claude $*" >> "$d/runs"
case "$1 $2" in
"auth status")
  if [ -f "$d/claude-old" ]; then echo "error: unknown command 'auth'" >&2; exit 1; fi
  if [ -f "$d/claude-in" ]; then echo '{ "loggedIn": true, "authMethod": "claude.ai", "email": "ana@example.com" }'; exit 0; fi
  echo '{ "loggedIn": false, "authMethod": "none" }'; exit 1 ;;
"auth login")
  echo "Opening browser to sign in…"
  if [ -f "$d/claude-breaks" ]; then echo "Couldn't log in: No internet connection."; exit 1; fi
  echo "If the browser didn't open, visit:"
  echo "${FAKE_PAGE.claude}"
  if [ -f "$d/claude-code" ]; then
    printf 'Paste code here if prompted > '
    read -r code
    if [ "$code" = good ]; then : > "$d/claude-in"; echo "Login successful."; exit 0; fi
    echo "Couldn't log in: That code wasn't accepted ($code)."; exit 1
  fi
  ${wait("claude")} ;;
"auth logout") rm -f "$d/claude-in" ;;
*) echo "stub claude: not a real agent" >&2; exit 3 ;;
esac
`,
  codex: `#!/bin/sh
d="${dir}"
echo "codex $*" >> "$d/runs"
case "$1 $2" in
"login status")
  if [ -f "$d/codex-in" ]; then echo "Logged in using ChatGPT" >&2; exit 0; fi
  echo "Not logged in" >&2; exit 1 ;;
"login --with-api-key") cat > "$d/codex-key"; : > "$d/codex-in" ;;
"login ")
  echo "Starting local login server on http://localhost:1455." >&2
  echo "If your browser did not open, navigate to this URL to authenticate:" >&2
  echo "" >&2
  echo "${FAKE_PAGE.codex}" >&2
  ${wait("codex")} ;;
"logout ") rm -f "$d/codex-in" ;;
*) echo "stub codex: not a real agent" >&2; exit 3 ;;
esac
`,
});

export interface FakeAgents {
  /** Goes on PATH. */
  bin: string;
  /** The installer script that adds Codex, as OpenAI's would. */
  codexInstaller: string;
  put(id: FakeId): void;
  remove(id: FakeId): void;
  /** `claude-in`, `claude-code`, `claude-breaks`, `claude-old`, `codex-in`. */
  set(name: string, on?: boolean): void;
  has(name: string): boolean;
  finish(id: FakeId): void;
  runs(): string[];
}

export function fakeAgents(dir: string, have: readonly FakeId[] = ["claude", "codex"]): FakeAgents {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  appendFileSync(join(dir, "runs"), "");
  const code = scripts(dir);
  const fakes: FakeAgents = {
    bin,
    codexInstaller: `#!/bin/sh\n[ "$CODEX_NON_INTERACTIVE" = 1 ] || exit 1\ncat > "${bin}/codex" <<'EOS'\n${code.codex}EOS\nchmod +x "${bin}/codex"\n`,
    put(id) {
      writeFileSync(join(bin, id), code[id]);
      chmodSync(join(bin, id), 0o755);
    },
    remove: (id) => rmSync(join(bin, id), { force: true }),
    set: (name, on = true) => (on ? writeFileSync(join(dir, name), "") : rmSync(join(dir, name), { force: true })),
    has: (name) => existsSync(join(dir, name)),
    finish: (id) => writeFileSync(join(dir, `${id}-finish`), ""),
    runs: () => readFileSync(join(dir, "runs"), "utf8").split("\n").filter(Boolean),
  };
  have.forEach((id) => fakes.put(id));
  return fakes;
}
