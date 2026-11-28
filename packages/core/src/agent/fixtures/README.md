# Agent adapter replay fixtures (#1084)

One event stream per provider,
fed through each adapter's injected transport by `../replay.test.ts` (Codex: the `OpenAIAgentOptions.codex` stub; Cursor: the `CursorAgentOptions.spawn` stub),
so a change in the SDK/CLI output format shows up as a diff to one file here.
One JSON object per line; `__CWD__` is replaced with the test's project folder.

| File | Provider | Version | Provenance |
| --- | --- | --- | --- |
| `codex-sdk-0.167.0-edit.jsonl` | `@openai/codex-sdk` `Thread.runStreamed()` events | SDK 0.167.0 (the version in `package-lock.json`) | **Synthetic**: built from the SDK's published `dist/index.d.ts` types, not recorded (no Codex login was available). |
| `cursor-cli-stream-json-edit.jsonl` | `cursor-agent -p --output-format stream-json` lines | Cursor CLI, version unknown | **Synthetic**: built from Cursor's CLI docs (cursor.com/docs/cli/reference/output-format), not recorded (no Cursor login was available). The `result` line's `usage` appears only in some CLI versions. |

To re-record from a real run (and then mark the row **Recorded** with the exact version): Codex:
in a scratch project,
run a small edit with `new Codex().startThread({ workingDirectory, sandboxMode: "workspace-write", skipGitRepoCheck: true }).runStreamed("...")` and write each event as `JSON.stringify(ev)` on its own line.
Cursor: run `cursor-agent -p --output-format stream-json --force --workspace "$PWD" "..." > out.jsonl` and note `cursor-agent --version`.
In both, replace the project's absolute path with `__CWD__`, trim long outputs, keep the final reply's `Headline:` line, and update the assertions in `replay.test.ts` to the new summary, files and token counts.
