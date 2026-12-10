# Harnesses for inspa: what exists, what to add

Research note, 10 Dec 2026. Question from the founder: "what harnesses can we add to make inspa better?"

"Harness" here means two things:
- **(a) Agent harnesses.** These are the runtimes inspa drives to make an edit: Claude Agent SDK, Codex, Cursor CLI, Gemini CLI, ACP agents.
- **(b) Quality harnesses around the agent.** These are the gates, sandboxes, parallelism, hooks, skills, evals and test doubles that make an edit more likely to be right.

> **Caveat on sources of truth.** CLAUDE.md says to follow `docs/architecture.md`. **That file is not in this checkout.** Nor are `packages/daemon/` or `packages/engine/`. The only description of the agent layer's target shape is the header of `packages/agents/src/index.ts:1-9`: "adapter interface, Claude, Codex, Cursor, fake; scheduler, leases, lanes". This note works from the code. Anything it says about the target architecture should be checked against the master doc.

---

## 1. What exists today

### 1.1 Adapters (agent harnesses)

| Piece | Where | Notes |
| --- | --- | --- |
| `AgentAdapter` interface | `packages/agents/src/adapter.ts:381` | Methods: `run`, plus optional `plan`, `planEdit` and `prepare` (warm). It takes a rich `EditTask` (`:124`) and `RunOptions` (`:308`), which carry `beforeWrite` (`:324`, the landing check), `ask` (`:340`, ask_designer) and `onMark`. `EditResult.announced` (`:370`) means "every write was announced before it happened". |
| Selection | `packages/core/src/agent/index.ts:11` `AGENT_NAMES = ["claude","fake","openai","cursor"]`, `getAgent` switch `:45` | `INSPA_AGENT` overrides `.inspa/settings.json`. Per-role models are `edit`, `options` and `plan`. Cloud providers (Bedrock, Vertex, Azure) live in `packages/agents/src/provider.ts`. |
| **Claude** | `packages/core/src/agent/claude.ts` (SDK `@anthropic-ai/claude-agent-sdk` 0.3.318) | `query()` with `permissionMode:"default"` (`:290`), `settingSources:["project"]` (`:292`, so project hooks load: see `project-hooks.test.ts`), `canUseTool` path guard (`:293`), a PreToolUse hook (`:299`), the Figma MCP (`:305`) and an in-process `ask_designer` MCP (`:310`). Scoped and open modes come from `packages/agents/src/mode.ts`. Warm sessions use SDK `startup()` (`claude-warm.ts`, opt-in `INSPA_WARM_AGENT=1`). This is the only adapter that can gate a call before it runs, so it is the only one guest runs are allowed on. |
| **Codex** (`openai`) | `packages/core/src/agent/openai.ts` (`@openai/codex-sdk` 0.167.0) | Runs in the `workspace-write` OS sandbox. File changes are checked against `cwd` after the fact. Guest runs are refused (`:17-22`) because "nothing can stop a guest's `cp .env src/leak.txt` before it runs". |
| **Cursor** | `packages/core/src/agent/cursor.ts` | Spawns `cursor-agent -p --output-format stream-json --sandbox enabled`. Changes are found by git snapshot diff. Guest runs are refused. |
| **Fake** | `packages/core/src/agent/fake.ts:635` | Deterministic edits (`data-inspa-edit` marker plus a background colour per variant). Env knobs: `INSPA_FAKE_DELAY_MS`, `_HOLD_FILE`, `_FAIL_FILE` (with `FAKE_FAIL_MODES` `:428`: auth, rate-limited, timeout, crash, no-change…) and `_LOCATE` (wrong-element modes for the landing check). All e2e uses it. |
| Conformance suite | `packages/core/src/agent/conformance.ts:158` `describeAgentConformance` | The same vitest cases run for every adapter through a scripted stub transport (`ConformanceScript` `:41`: writes, reply, hang, pause). |
| Replay fixtures | `packages/core/src/agent/replay.test.ts`, `fixtures/` | **Both fixtures are synthetic** (`fixtures/README.md`): they were built from docs and types, not recorded, and there is none for Claude. |
| inspa as an MCP server | `packages/cli/src/mcp/server.ts`, `tools/` | Lets outside agents (Claude Code, Cursor, Codex) use inspa's tools: `screenshot`, `check`, `page-errors`, `design-system`, `variants`, `claim_scope`… |
| Harness pack for outside agents | `packages/cli/src/init-agent.ts`, `agent-hooks.ts` | `inspa init --agent claude\|cursor\|codex` writes hooks (pre-edit, pre-shell, format, check, post-edit) and skills `inspa-ui-edit` and `inspa-a11y-review` (`HARNESS_SKILLS`, `init-agent.ts:131`). `agent-hooks.ts:17-18` says the vendor protocols were written "without network access to re-verify them". |

### 1.2 Quality harnesses already built
- **Check pass** (`packages/core/src/edit/check-pass.ts`, wired in `edit/run.ts:928`). It covers off-token values and the WCAG contrast of the diff. It has two hooks: `CheckRenderer` (`:52`) and `CheckCritic` (`:57`). A blocking finding sends the agent back **once** with findings and screenshots (`EditTask.check`). It never loops.
- **Renderer** (`packages/cli/src/check-render.ts`). It screenshots every canvas size, state, pinned state and Used-on screen. Layout shift against a baseline is *advice*. **Only a `pageerror` (an uncaught runtime error) blocks** (`:245`). Console errors and overflow are advice.
- **Critics** (`packages/core/src/critics/`). `builtinCritics()` (`registry.ts:19`) holds design-system, accessibility and copy. The check pass runs a11y and copy (`check-critics.ts:30`).
- **Guardrails** (`packages/core/src/guardrails/`): contrast, offSystem, rebuilt components, visual-only, Next client boundary, ask-first, config rules.
- **Sandboxes and parallelism.**
  - Options run in git worktrees, each with its own dev server (`variants.ts`).
  - The scheduler handles leases, lanes in worktrees, budgets and three-way landing (`agent/scheduler.ts`).
  - Guest-run sandboxing is in `packages/agents/src/guest-sandbox.ts`.
- **Option metrics** (`variants-metrics.ts`): on-system score, contrast, a11y, bundle delta and LCP delta per option.
- **Context**:
  - `.inspa/rules.md` (house rules) and `inspa/context/` files go in every prompt.
  - Tokens, components and `@mentions` go into `EditContext`.
  - Chain history is capped at about 4 KB.
- **Perf harness** (`scripts/edit-timings.mjs`). It measures latency only, and says "fake-agent numbers say nothing about a model".

### 1.3 Gaps the code shows
1. **Nothing measures model or edit quality.** There is no eval set, no scoring of real-agent output, and no way to tell whether a prompt or harness change helped.
2. **Compile and type errors don't block.**
   - A TS type error that still renders is invisible.
   - A Vite or Next error overlay is only read by the MCP `page-errors` tool (`packages/cli/src/mcp/tools/page-errors.ts:78-84`), not by the check renderer.
   - A module that fails to transform usually surfaces as a console error, which is advice. This is inferred: no e2e covers it, because `e2e/check-pass.spec.ts` has no compile-error case.
3. **Codex and Cursor can't gate writes.** So they get no guest runs and no `announced`. They also produce no structured plan output: `parsePlan` reads free text.
4. **The Claude SDK features inspa uses are a subset of what 0.3.318 ships.** Confirmed by grepping `sdk.d.ts`, these are present and unused: `outputFormat` (json_schema), `maxBudgetUsd`, `enableFileCheckpointing` with `rewindFiles()`, `forkSession`, `agents` (subagents), `sandbox`, `plugins` and `prewarm()`. Codex SDK 0.167 has `outputSchema` (`dist/index.d.ts:177`), which is also unused.
5. **The agent can't look at its own work mid-run.** inspa's `screenshot`, `check` and `page-errors` MCP tools exist, but inspa's own Claude runs only get `ask_designer`.
6. **Codex project hooks probably never run.** `init-agent.ts:42` writes the legacy `codex_hooks = true`, and Codex's docs now say "non-managed hooks must be reviewed and trusted before they run". Trust is keyed on the hook's hash, and changed hooks are skipped until re-trusted. So `.codex/hooks.json` from `inspa init` is skipped until the user runs `/hooks` and trusts it. The current docs use `[features] hooks` as the canonical key; the old key still works. [Codex hooks]

---

## 2. The landscape (late 2026)

| Harness | Programmatic surface | Pre-write gate? | Fit for inspa |
| --- | --- | --- | --- |
| **Claude Agent SDK (TS)** | `query()` and `startup()`/`prewarm()`; hooks (Pre/PostToolUse and others); `canUseTool`; `agents` (subagents); `outputFormat` json_schema; `resume`/`forkSession`; `enableFileCheckpointing` and `rewindFiles`; `maxBudgetUsd`; `sandbox`; `plugins`; filesystem skills under `.claude/skills` [SDK-TS] | **Yes**: `canUseTool` plus PreToolUse | Primary. Already deep. |
| **Codex SDK** | `new Codex().startThread({workingDirectory})`, then `run`/`runStreamed`, with per-turn `outputSchema` and `resumeThread` [Codex-SDK] | **Yes in the CLI; headless/SDK unverified (H4).** PreToolUse fires for `apply_patch`/`Edit`/`Write`, Bash and MCP, and denies with exit 2 or `permissionDecision:"deny"`. Project hooks need trust; `--dangerously-bypass-hook-trust` covers vetted one-off runs [Codex hooks] | Keep the SDK. Add the hook gate (ticket H4). |
| **Cursor CLI** | `cursor-agent -p --output-format stream-json`. Cursor 2.0/3 run up to 8 agents in worktrees, and `/best-of-n` runs one task across models [Cursor] | Hooks (`beforeShellExecution`, `beforeReadFile`), named in `cursor.ts:28` | Keep as is. |
| **Gemini CLI** | `gemini -p --output-format stream-json` (events: init, message, tool_use, tool_result, error, result) [Gemini] | Via ACP permission requests (MAY) | Through ACP, not a bespoke adapter. *Unverified:* one Gemini page says the CLI is being replaced by "Antigravity CLI" for free tiers. |
| **ACP (Agent Client Protocol, Zed)** | JSON-RPC 2.0 over a subprocess's stdio. Agent methods: `initialize`, `session/new` (cwd, `mcpServers`), `session/prompt`, `session/cancel`, `session/set_mode`… Client methods: `session/request_permission`, `fs/read_text_file`, `fs/write_text_file`, `terminal/*`. `session/update` streams chunks, tool calls (kinds read/edit/execute…, `diff` content with oldText/newText), plans and usage [ACP] | **Only MAY.** "An Agent MAY call `session/request_permission` before executing a tool call" [ACP-tools] | One adapter reaches 25–50 agents via the ACP Registry (launched 28 Jan 2026): Claude Code, Codex, Copilot CLI, OpenCode, Gemini… [ACP-registry]. Claude and Codex come through adapters (`@agentclientprotocol/claude-agent-acp`, `codex-acp`; package names *unverified*). |
| OpenAI Agents SDK | A general agent framework with no coding tools built in | n/a | Skip. inspa wants coding agents that already have file tools, not a framework to build one. |

**How design tools structure their loops:**
- **v0** uses a composite pipeline: a dynamic system prompt, "LLM Suspense" (rewriting the stream as it arrives, e.g. fixing imports), then deterministic and fine-tuned **autofixers** after streaming [v0-composite, v0-agent]. Fireworks reports 93% error-free generations (vendor figure).
- **Lovable** tries cheap checks first (logs, project tests). It uses a remote browser test only when asked to verify, or when a visual bug isn't explained by the logs [Lovable].
- **Bolt** runs in WebContainers. Its docs say it checks for errors but "can't test what it built or see the preview" [Bolt].
- **Onlook desktop** gives each project a git worktree on its own branch, with Claude Code and a ChatGPT agent behind one interface [Onlook].
- **Cursor** runs N agents on worktrees and a best-of-N across models [Cursor].
- **Figma** treats "verification as the primary task" and encodes anything an agent proves useful at into a deterministic check (talk write-up, secondary source) [Figma-talk].

**Takeaways.** inspa already has the Onlook/Cursor shape: worktrees and parallel options. It has more visual verification than most of these tools. What it lacks is v0's **deterministic compile autofix/gate** and anyone's **eval loop**.

---

## 3. Recommended harness architecture

**Keep one interface: `AgentAdapter`.** It is already the right seam: rich task in, `EditResult` out, events and marks, and `beforeWrite`/`announced` for the landing check. Do not create a second interface for ACP. ACP becomes **one more adapter**, `AcpAgent`, which is a JSON-RPC client.

**ACP vs direct SDK: the deciding constraint is the pre-write gate.**
- inspa depends on per-call gating for three things:
  - guest runs (`guest-sandbox.ts`),
  - `beforeWrite` and `announced` (the landing check, #1592/#1780),
  - scoped mode's file allow-list.
- ACP's permission request is optional for the agent, so an `AcpAgent` can promise none of these. It sits where Codex and Cursor sit today: guest runs refused, `announced` unset, changes found by git snapshot diff (reuse `cursor.ts`'s `snapshotTree`/`diffSnapshots`).
- When the agent *does* ask, `AcpAgent` should map `session/request_permission` (and `fs/write_text_file`, if the agent delegates writes to the client) onto `EditGuard.permit` and `beforeWrite`. Then a well-behaved ACP agent gets scoped-mode enforcement for free. Advertise the `fs.writeTextFile` capability so agents that honour it route writes through inspa.
- ACP also brings `diff` content (oldText/newText) and `plan` updates. These map straight onto `AgentEvent` and plan-first.

**Decision:**
1. **Claude stays on the direct SDK.** It is the default and the guest-run agent. The warm session, `canUseTool`, hooks, in-process MCP, `rewindFiles` and `outputFormat` have no ACP equivalent.
2. **Codex stays on the Codex SDK** and gains a PreToolUse hook gate (H4). That gives it `announced` and, once proven, guest runs.
3. **Cursor stays** on its CLI.
4. **Add `AcpAgent` for the long tail.** Gemini, Copilot CLI, OpenCode and any registry agent come through it, selected as `acp:<registry-id>` or as a command in settings. It costs one adapter instead of N, and the conformance suite plus replay fixtures hold it to the same contract.

**Order:** quality gates before breadth. A new adapter adds choice. The compile gate and the eval harness raise the quality of *every* adapter, and the eval harness is what tells us whether any later change helped.

---

## 4. Quality harnesses, ranked

Impact: H/M/L on designer-visible quality. Cost: S (≤1 day agent-time), M (a feature), L (multi-part).

| # | Harness | Impact | Cost | Why |
| --- | --- | --- | --- | --- |
| 1 | **Compile/type gate in the check pass**: a blocking finding when the step breaks the build or types | H | S–M | The cheapest, most common failure. v0's autofixers exist for exactly this. Today a type error lands silently and a transform error is only advice. Reuse the one-retry loop that already exists. |
| 2 | **Eval harness**: a fixed task set run against real adapters, scored by inspa's own checks | H | M | Nothing measures quality today. Without it, every item below is a guess. The scorers already exist: check pass, critics, `optionMetrics`, landing check. |
| 3 | **Recorded replay fixtures** (Claude, Codex, Cursor) | M | S | The current fixtures are synthetic, so a real format change is invisible. Recording needs a login, so it is human-assisted once per version bump. |
| 4 | **Codex pre-write gate via hooks**, plus a fix to `init --agent codex` | M | M | Gives `announced` (a precise landing check) and a path to guest runs on Codex. The `init` fix restores the Design Check for Codex users. |
| 5 | **Structured output and budget from the SDKs**: `outputFormat`/`outputSchema` for `plan`/`planEdit`, and `maxBudgetUsd` from the scheduler budget | M | S | Removes `parsePlan` failures ("falls back to a distinct take"). The budget is enforced in-process instead of after the step. |
| 6 | **Agent self-check tools mid-run**: give inspa's own runs the `screenshot`, `page-errors` and `check` MCP tools (read-only) | M | M | The Lovable pattern: the agent looks before it finishes, so the one post-run retry is used less. It costs turns and latency, so measure it with #2 first and start on open-mode runs only. |
| 7 | **Cross-model options**: option A on Claude, B on Codex, C on Cursor (best-of-N) | M | S–M | `createVariants` takes one `agent` (`variants.ts`, `CreateVariantsOptions.agent`). Per-option adapters reuse worktrees and metrics as they are. Real diversity, and side-by-side data for #2. |
| 8 | **`AcpAgent`** (generic ACP client) | M (breadth) | M | Gemini, Copilot and OpenCode users in one go. Lower than #1–#7 because it adds choice, not quality. |
| 9 | **File checkpointing for stopped runs** (`enableFileCheckpointing` + `rewindFiles`) | L–M | S | A precise, Claude-only undo of a stopped or failed run. It only tracks writes made by Claude's own tools, so it is not the adapter-neutral restore that `openai.ts:22` and `cursor.ts:29` require before guest runs (see H4). |
| 10 | **Promote layout shift and a pixel diff outside the selection to blocking** | M | S once #2 exists | `check-render.ts:22` keeps it as advice "until it is measured across real apps". #2 is that measurement. |
| 11 | **Verifier subagent** (SDK `agents`): a read-only "visual reviewer" with the screenshot tools | L–M | M | Only if #6 shows the main agent misjudges its own shots. Otherwise it just costs tokens. |

Not recommended now:
- A bespoke Gemini stream-json adapter (ACP covers it).
- The OpenAI Agents SDK.
- Fine-tuning an autofix model like v0's. Deterministic fixes plus the retry come first, and #2 would show whether more is needed.

---

## 5. Ticket drafts (feature-sized)

These are drafts only: none were filed. File them with `python3 tools/board.py`. Lanes follow `docs/ownership.md`: engine owns `packages/core`, `agents` and `cli`; editor owns `packages/ui/src`; platform owns `.github/`, `scripts/` and e2e helpers.

### H1: The check pass blocks a step that breaks the build or types (engine)
After an agent step writes, inspa checks that the changed files still compile and type-check. A failure sends the agent back once with the compiler's messages, as any blocking finding does.

- [ ] A new `CheckCritic` (or check-pass stage) runs the project's TypeScript on the step's files. Use incremental `tsc --noEmit` against the project's tsconfig, or the language service on just the changed files. Only errors **new since `before`** block; pre-existing errors are ignored.
- [ ] The check renderer reads the Vite/Next error overlay (reuse the `page-errors.ts:78-84` expression) and makes it a blocking finding with the overlay's first line.
- [ ] A project with no tsconfig, or a check over budget (e.g. 4 s), gives a non-blocking "couldn't check types" finding and never fails the step.
- [ ] Unit tests: a fixture edit adding a type error blocks; a pre-existing error doesn't; JS-only projects are skipped.
- [ ] An e2e with `INSPA_AGENT=fake`: a new `fake:type-error` prompt mode writes a type error. The step is retried once, and the step card shows the finding.
- [ ] The `editOverhead` timing regression stays within budget (`scripts/edit-timings.mjs`, fake agent).

### H2: `inspa eval` scores real agents on a fixed task set (engine), depends on nothing
A runnable harness that answers "did this change make edits better?" for any adapter or model.

- [ ] Task set: `packages/core/eval/tasks/*.json`. Each task holds an app (`examples/ledgerly`, `packages/core/test/fixtures/basic`), a selection (`file:line:col`), a prompt, and optional expectations (files that must or must not change, text that must appear, a token that must be used).
- [ ] Runner `inspa eval --agent <name> [--model] [--tasks glob] [--repeat n]`. It runs each task in a throwaway worktree through the real `runEdit` path (check pass on, retry on) and never touches the user's tree.
- [ ] Scores per task, all from existing code:
  - check-pass result and on-system score,
  - critic findings,
  - landing check (right element),
  - typecheck (H1),
  - expectation hits,
  - usage (tokens, $) and wall time.

  Output is JSON plus a Markdown table. Comparing two result files prints the deltas.
- [ ] It never runs in CI by default. With `INSPA_AGENT=fake` it runs in a vitest smoke test, which proves the harness, not a model.
- [ ] It ships with ≥20 tasks across style tweak, layout, copy, new component, multi-select and options. The README says how to add one.
- [ ] Credentials are the agent's own login, as in `edit-timings.mjs`. The harness never reads or passes a key.

### H2b: Nightly eval run and trend (platform), depends on H2
- [ ] A scheduled workflow (or a documented manual script, if CI can't hold agent logins) runs `inspa eval` for the default Claude model and posts the table to a pinned issue. If CI needs a secret a human must add, label it `needs-human`.

### H3: Recorded replay fixtures for every adapter (engine)
- [ ] Record one real edit stream each for Claude SDK (`SdkMessage` lines), Codex SDK and Cursor CLI, following `fixtures/README.md`. Mark each row **Recorded** with its exact version.
- [ ] Add a Claude replay case to `replay.test.ts`.
- [ ] Add a script that re-records with a login on a dev machine. Recording needs a human login, so label `needs-human` for the recording step only.

### H4: Codex gates every write before it runs (engine)
- [ ] First, design the callback path and write it on the ticket. A Codex hook is a separate process, so it has to reach the running run's guard and `beforeWrite`. One option is `inspa hook pre-edit --agent codex` plus a local channel, such as a per-run socket or token in the run's env.
- [ ] `OpenAIAgent` passes a PreToolUse hook (`apply_patch|Edit|Write`, `Bash`) through Codex config. The hook calls back into inspa: `EditGuard`-style path checks, `beforeWrite` with the patch's target files. It denies with exit 2 or `permissionDecision:"deny"`.
- [ ] Verify, with a recorded run, that hooks fire under the SDK's `codex exec` and how trust applies (`--dangerously-bypass-hook-trust` for inspa's own vetted hook). Record the finding on the ticket. If hooks can't be made to run headless, close as won't-do with evidence.
- [ ] When the gate is proven: `EditResult.announced = true` for Codex, and scoped mode refuses out-of-scope writes before they happen. Conformance cases for "refused before write" pass for `openai`.
- [ ] Guest runs on Codex stay refused until a stopped guest run's files can be restored. Restoring is adapter-neutral: build it on `snapshot()`/`restore()` (`packages/core/src/snapshot.ts:146`) or the scheduler's "back to its last good step" (`agent/scheduler.ts:20`), not on H9, which is Claude-only. Say so in `openai.ts:22`.

### H5: `inspa init --agent codex` hooks actually run (engine)
- [ ] Write `[features] hooks = true` (the canonical key), not `codex_hooks`.
- [ ] Tell the user to trust the project's hooks in Codex (`/hooks`), and say they are skipped until trusted and after every change.
- [ ] Re-check the Claude and Cursor hook protocols against current docs, update `agent-hooks.ts:17-18`, and add one fixture test per agent's stdin/stdout shape.

### H6: Structured plans and in-process budgets (engine)
- [ ] Claude `plan()`/`planEdit()` pass `outputFormat: {type:"json_schema", schema}`, a JSON Schema written for the shapes `parsePlan` (`plan.ts:114`) and `parseEditPlan` (`edit-plan.ts:55`) read today. Those parsers are hand-written, not zod; `@inspa/protocol` has zod for `VariantDirection` and `ApprovedEditPlanSchema`, which can be the source. Codex passes the same as `outputSchema`. Cursor keeps text parsing.
- [ ] A run with a scheduler `budget` in dollars passes `maxBudgetUsd` to Claude, with headroom. The existing post-step budget check stays as the backstop.
- [ ] Conformance: a malformed-plan case still falls back. Tests prove the schema is sent.

### H7: Options from different agents (engine), then a picker (editor, depends on H7)
- [ ] `createVariants` accepts one adapter per option: `agents: AgentAdapter[]`, or a per-index factory. Each option's `usage.provider` and the option card name the agent.
- [ ] Settings `options.agents: ["claude","openai",…]`; an unknown or unavailable agent falls back to the default with a note.
- [ ] e2e with fake agents under two names (`fake`, `fake:b`) shows two options credited to different agents.
- [ ] Editor follow-up: the ×N menu offers "Mix agents", with polish evidence per `docs/polish.md`.

### H8: `AcpAgent`: any ACP agent can run inspa edits (engine), then Settings (editor)
- [ ] A new adapter in `packages/agents` (`@agentclientprotocol/sdk` or a small JSON-RPC client). It does `initialize`, then `session/new {cwd, mcpServers}`, then `session/prompt` with `buildEditPrompt`, and maps `session/cancel` on abort.
- [ ] It maps `session/update` onto `AgentEvent`: tool calls, `diff` gives `file-changed`, plans give status, usage gives `AgentUsage`.
- [ ] Handling `session/request_permission` and `fs/write_text_file`:
  - outside `cwd` or a secret path: deny;
  - inside: call `beforeWrite`;
  - changed files come from the snapshot diff.
  - `announced` stays unset, because permission is MAY.
- [ ] Selected by `INSPA_AGENT=acp` plus `INSPA_ACP_COMMAND`, or a settings entry. `AGENT_NAMES` and `doctor` learn it. Guest runs are refused, as for Cursor.
- [ ] It passes `describeAgentConformance` with a stub JSON-RPC transport, and has one recorded replay fixture (Gemini CLI or OpenCode, version noted).
- [ ] Editor follow-up: Settings lists the ACP agent with its registry name.

### H9: Undo a stopped Claude run exactly (engine)
This is Claude-only: checkpoints track only writes made by Claude's own tools. It is not the guest-run restore for other adapters (see H4).
- [ ] Claude runs set `enableFileCheckpointing`. On stop or failure, `rewindFiles` to the run's first message restores the files. This replaces or augments the current restore, and is checked against the landing check so other people's edits survive.
- [ ] Unit tests with a stubbed `rewindFiles`, plus an e2e stop-mid-write with the fake agent's hold mode (the fake keeps today's path).

### H10: The agent can look at its work before it finishes (engine), depends on H2
- [ ] Open-mode Claude runs get inspa's read-only MCP tools `screenshot`, `page-errors` and `check`. Those tools live in `packages/cli/src/mcp/tools`, and core can't import cli. So the caller (cli) injects them through a new `RunOptions` field, the way `ask` is injected, and `ClaudeAgent` mounts them as an in-process MCP server. Guest runs never get them.
- [ ] Prompt: "after writing, look once; fix only blocking problems".
- [ ] Ships behind a setting. Turn it on by default only if H2 shows the check-pass blocking rate falls without wall-time rising more than an agreed bound. Put the numbers on the ticket.

---

## Sources
- [SDK-TS] Claude Agent SDK TypeScript reference: https://code.claude.com/docs/en/agent-sdk/typescript; overview: https://code.claude.com/docs/en/agent-sdk/overview.md. Features checked against the installed `sdk.d.ts` 0.3.318.
- [Codex-SDK] Codex SDK README (npm mirror): https://socket.dev/npm/package/@openai/codex-sdk. `outputSchema` checked in the installed 0.167.0 `dist/index.d.ts`.
- [Codex hooks] https://learn.chatgpt.com/docs/hooks (redirected from https://developers.openai.com/codex/hooks)
- [ACP] https://agentclientprotocol.com/protocol/overview ; [ACP-tools] https://agentclientprotocol.com/protocol/tool-calls ; session setup: https://agentclientprotocol.com/protocol/session-setup.md
- [ACP-registry] https://zed.dev/blog/acp-registry ; Claude Code via ACP: https://zed.dev/blog/claude-code-via-acp ; Codex in Zed: https://zed.dev/blog/codex-is-live-in-zed ; Gemini first: https://zed.dev/blog/bring-your-own-agent-to-zed
- [Gemini] Headless mode: https://www.geminicli.com/docs/cli/headless
- [Cursor] 2.0 changelog: https://cursor.com/en-US/changelog/2-0 ; worktrees: https://cursor.com/docs/configuration/worktrees ; best-of-n: https://forum.cursor.com/t/cursor-3-worktrees-best-of-n/156507
- [v0-composite] https://vercel.com/blog/v0-composite-model-family ; [v0-agent] https://vercel.com/blog/how-we-made-v0-an-effective-coding-agent ; Fireworks case study (vendor figures): https://fireworks.ai/blog/vercel
- [Lovable] https://docs.lovable.dev/features/browser-testing ; https://docs.lovable.dev/features/agent-mode
- [Bolt] https://support.bolt.new/troubleshooting/guide ; https://raw.githubusercontent.com/stackblitz/bolt.new/main/README.md
- [Onlook] https://docs.onlook.com/developers/architecture
- [Figma-talk] (secondary) https://www.startuphub.ai/ai-news/artificial-intelligence/2026/figma-s-coding-agents-playbook-without-garbage.md ; Figma agent security: https://www.figma.com/blog/how-we-secure-figmas-multiplayer-agent-platform/
