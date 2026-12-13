# Undo and history: one timeline the user trusts

**Question.** Undo and history across the agent and direct edits: one timeline the user trusts. What do Figma, Cursor and v0 do?

**Short answer.** inspa already has the hardest part: every agent run, direct edit, pick and outside edit is a git-backed step in one session (`packages/core/src/session/session.ts`), and History shows them as one timeline of turns (V3-10). The trust problem sits on top of that. **⌘Z reaches at least six different undo stacks with three different meanings, and which one it hits depends on listener order and "pending" flags, not on what the user did last.** On top of that, the session's own Undo is a pointer move. The next edit after it silently destroys the undone steps, which breaks V3-10's own rule that "nothing is ever rewritten".

Recommendation: make the session **append-only**, so ⌘Z always adds an Undo turn. Put **one ⌘Z dispatcher** in the editor that undoes the newest thing *this person* did, whichever stack it lives in. Have hand edits **recorded, not refused**. That gives inspa something none of the compared tools has: one history covering agent edits, direct edits and the user's own IDE edits, where undo can never lose work.

---

## 1. What exists today

### 1.1 The session timeline (engine)

- **Storage.** Each step is a git commit of the whole working tree under a private ref `refs/inspa/sessions/<id>`. HEAD, the index and branches are never touched (`packages/core/src/session/session.ts:1-23`). Metadata lives in `.inspa/sessions/<id>.json`. Sessions survive restarts and can be forked and switched (`packages/cli/src/session-state.ts:1-40`).
- **Step kinds.** `prompt`, `inspector`, `text`, `move`, `tokens`, `insert`, `swap`, `duplicate`, `delete`, `component`, `variant`, `manual`, `revert`, `pick` (`session.ts:41-56`). Agent runs and direct edits land in the same list.
- **Moves.** `undo`, `redo` and `goto n` move the pointer `cur` and rewrite only the files that differ (`session-state.ts:19-21`).
  - **`revert {n | steps}`** reverse-applies earlier steps as **one new step** and keeps the later steps (`session-state.ts:23-26`).
  - **`drop n`** rebuilds every later step without `n` (`session.ts:973-985`).
- **Redo tail.** A new checkpoint after an undo **drops the redo tail**. `checkpoint()` slices `s.checkpoints` to `cur + 1` and moves the ref to the new commit (`session.ts:692-707`). After that, no ref or metadata reaches the undone commits, so they are gone at the next `git gc`. `checkpointAs` and `recordPick` share this behaviour (`session.ts:764`, `session.ts:1113`).
- **Hand edits** (the user saves a file in their own editor):
  - Before every inspa write, about 28 routes call `handEditedFiles()` and, when it finds any, record a `manual` step "Edits made outside Inspa". Examples: `edit-routes/prop-edit.ts:82`, `edit-routes/text-edit.ts`, `edit-api.ts`. The check is copy-pasted per route, with no shared helper.
  - Outside agents record edits through MCP `record_step` → `POST /api/session/checkpoint` (`session-state.ts:760-790`).
  - **Undo, redo, goto, revert and drop do not record first.** When a hand edit touches an affected file they refuse with 409 `conflict` (`session-state.ts:571`, `:604`, `:867`; `session.ts:445`). The user's ⌘Z then fails, with a message telling them to sort out the files themselves.
- **Agent context.** Chain editing keeps a separate in-memory `EditHistory` of recent prompts for the agent (`packages/agents/src/history.ts:94-128`), rebuilt from the session after every move. That part is fine.

### 1.2 Every place ⌘Z or an Undo button lands (editor)

| # | Stack | What it undoes | How ⌘Z reaches it | Semantics |
|---|---|---|---|---|
| A | Session pointer | the last step (code) | `keys.ts:174` → `commands.undo` → `sessionHost.ts:51` `act("undo")` | **pointer move** (redo kept until the next edit, then lost) |
| B | History "Undo turn" (#1165) | the newest turn still in the files | capture listener `HistoryPanel.tsx:470`, mounted only while History is open (`inspector/Inspector.tsx:232`) | **new `revert` step** (append-only) |
| C | Canvas drawing (Yjs) | the newest stroke or shape this machine drew | `scene/CanvasDraw.tsx:525`, taken **whenever the drawing undo stack is non-empty** | Y.UndoManager per origin (`scene/yscene.ts:280`) |
| D | Frame resize | the last resize, while that size still holds | capture listener `frames/resizeUndo.ts:67` | local restore |
| E | Arrange by flow | the last arrange, while pending | capture listener `flow/useArrange.ts:114` | local restore |
| F | Toast-only undos | frame delete (`frames/FrameDeleteKey.tsx:36`), flow delete (`panels/FlowsPanel.tsx:126`), flow step removal (`flow/removeStep.ts:19`), size chip (`frames/SizeChip.tsx:263`), explore throw-away with a 10 s window (`packages/ui/src/editor2/hostDrafts.ts:513`) | **not reachable by ⌘Z** at all | one-shot callbacks |
| G | Change list "Undo this change" | one change or a group | button (`packages/ui/src/ChangeUndo.tsx:20-36`) | `goto` when it is the newest run, otherwise `revert` |
| H | Text being typed | characters | native contenteditable or input | browser |

Each of these stacks is reasonable on its own. Together they break the user's mental model of undo:

1. **⌘Z means different things depending on whether History is open.** With History open it adds an Undo turn (B: append-only, visible, comes with a toast that has Undo). With History closed it moves the pointer (A: invisible, and lost after the next edit). V3-10's Keys table says ⌘Z "Undo the last turn (adds an Undo turn), same as the toast's Undo", with no condition. #1165 implemented that only inside History ("Outside History, ⌘Z is unchanged").
2. **Priority instead of recency.** Draw a box, then ask the agent for a change, then press ⌘Z: C wins, because the drawing stack is non-empty. The box disappears and the agent's newer change stays. Pressing ⌘Z again keeps eating drawings until that stack is empty, and only then reaches the code. D and E win whenever their pending flag is set, however old they are compared with the newest code step. Registration order decides between capture listeners D, E and B.
3. **Undo then edit loses work silently.** Undo twice with A, then make one inspector tweak: the two undone steps are cut from the session and their commits become unreachable. History no longer shows them, and Redo can't bring them back. This is the one case where inspa loses work without asking, and it is the most common undo pattern there is.
4. **Undo is refused when the user also edits code.** This is a tool for designers and engineers working on a real repo, so saving a file in VS Code mid-session is normal. ⌘Z then answers "conflict" instead of recording the hand edit as a step and undoing the newest inspa step.
5. **Toast-only undos expire.** Deleting a frame or a flow can be undone only while the toast is visible. After that, nothing reaches it: not ⌘Z, not History.
6. **`drop` rewrites history** (`session.ts:973`). Nothing in editor 2 calls it now (the change list and History use `revert`), but the endpoint stays and contradicts the rule.

### 1.3 What the master doc says, and where it is silent

- **V3-10, History and changes:**
  - "Restore and Undo are always a new step."
  - "Nothing is ever rewritten."
  - ⌘Z adds an Undo turn.
  - Kinds: prompt, direct edit, pick, restore, undo.
  - T-HI-04: "no turn is ever removed or edited".
- **E12 SF-10** (kept for its rules): "Every step is a commit on the session branch … Revert is one new step, never a rewrite."
- **Decisions, "Picks in History" (1 Dec):** each pick is a History step.
- **Silent:**
  - whether canvas-only actions (drawing, frame resize and arrange, flows, deleted frames) belong on the History timeline or only on ⌘Z;
  - what ⌘Z does when the newest action was a drawing but History shows a code turn;
  - hand edits, which appear in no V3-10 state;
  - the redo-tail loss;
  - `drop`.

  Product should settle these (§5).

---

## 2. What other tools do

| Tool | Undo model | Agent vs direct edits | Hand edits | Lost work? |
|---|---|---|---|---|
| **Figma** | Per-user undo stacks in multiplayer: you undo only your own changes. Principle: "if you undo a lot, copy something, and redo back to the present (a common operation), the document should not change". Done by having "an undo operation modify redo history at the time of the undo, and likewise a redo operation modify undo history at the time of the redo". Separate Version history of named and autosaved versions; restoring one adds a new version. | n/a (Figma AI edits enter the same per-user stack) | n/a | No: redo is computed at undo time, and version restore is append-only |
| **Cursor** | Chat "checkpoints": automatic local snapshots of agent edits, with Restore Checkpoint on a past message. The docs say checkpoints are not version control. | **Agent edits only.** Per Cursor staff, restore reverts only files the agent's edit tool wrote. Terminal commands, subagents and manual edits are left as they are. | ignored | Yes: forum reports that "Restore checkpoint permanently destroys change history" and that restores fail on long chats |
| **Claude Code** | Checkpoint per user prompt, `/rewind` (or Esc Esc), restores code and/or the conversation. Kept with the session, cleaned up after about 30 days. | Only edits made by its file-edit tools. Bash changes and (usually) subagent edits are not tracked. | ignored | Rewind is a pointer move. The docs tell users to keep using git for permanent history. |
| **v0** | Each generation is a version. Restore an earlier one from the chat (↩) or with the `POST /chats/{id}/versions/{vid}/restore` API, then deploy. | agent only (the code editor edits create versions too) | n/a (hosted) | Community reports of broken numbering after a restore |
| **Lovable** | History panel. Revert restores the whole project to a version and **adds a new edit card**, "so nothing gets lost". Bookmark known-good versions. Very old versions can be previewed but not restored. | agent and code edits | via GitHub sync only | No; reverts code only, not database data |

What to take from this:

- **Figma:** per-person stacks, plus undo that never makes redo-to-present lossy.
- **Lovable and Figma versions:** a restore is a new entry, never a truncation. Users rely on it.
- **Cursor and Claude Code:** the agent-only scope is their known weak spot. Hand edits and shell changes fall outside the checkpoint, and users get burnt by it (forum threads). inspa already commits the whole tree, so it can cover hand edits too, which none of them do.
- **Previewing the past** without moving the files (Lovable preview, V3-10 scrub) is shipped in inspa and fine as it is.

---

## 3. Options

### Option 1: keep the pointer model and only unify the ⌘Z routing
Cheapest. It fixes recency (§1.2 #2) but leaves the redo-tail loss, the History-open/closed split and the hand-edit refusals. **Rejected:** the loss of work is the core trust issue.

### Option 2: append-only session plus one ⌘Z dispatcher (recommended)
- **Engine.** Keep the session append-only:
  - ⌘Z = `revert` of the newest live turn by this person, recorded as a new `undo` step (B's logic, which already exists).
  - ⌘⇧Z = revert of that undo step, which brings the change back as a new step.
  - `undo`, `redo` and `goto` remain as API verbs for viewing only, or become reverts. Either way, nothing reachable is ever cut.
  - Undone and abandoned steps stay in the timeline marked `reverted`, which `HistoryChange.status` already models (`packages/protocol/src/history-turns.ts:31`).
  - Every history action first records pending hand edits as a `manual` step (one shared helper replaces the 28 copies), so ⌘Z never answers `conflict` because the user saved a file.
- **Editor.** One `undoRouter`:
  - Every stack registers `{ at, who, undo, redo, label }` entries: session turns, scene transactions, resize, arrange, frame and flow deletes, draft throw-aways.
  - ⌘Z pops the newest entry **by time** that belongs to this person.
  - Toast Undo buttons call the same entry, so they keep working after the toast is gone.
  - Text fields keep native undo.
- **Cost.** Revert is a 3-way patch, so the cost is about one git apply per ⌘Z. Today's pointer move is cheaper, but reverts already run in the History path, and #1165's e2e shows them fast enough. Watch the 100 ms budget in the speed question.
- **Risk.** A revert can conflict when a later step touched the same lines (`revert` 409). The dispatcher only reverts the *newest* live turn, which no later step builds on, so conflicts only come from hand edits. Recording those first (above) removes that cause too.

### Option 3: put canvas-only actions on the History timeline too
Drawing strokes, resizes and arranges would become History turns. It is more uniform, but it floods History with low-value cards (a nudge is a transaction) and mixes workspace layout (`.inspa/`) with code. **Not now.** Option 2's dispatcher gives ⌘Z recency across both kinds without putting canvas actions in History. Revisit after the collaboration research (per-person canvas stacks already exist in Yjs).

---

## 4. Recommendation

Adopt **Option 2**, in this order:

1. **Engine: never cut history.** A new step after an undo keeps the undone steps: append them as `reverted`, or keep the redo tail reachable under the ref and in the metadata so History can show it. `drop` becomes a revert or is deleted. Add the shared `recordHandEdits(session)` helper and call it at the start of every history action and write.
2. **Editor: one ⌘Z.** An `undoRouter` module in `packages/editor` that every stack registers into, ordered by time and filtered to the local person. `keys.ts` calls it. The five capture listeners (`HistoryPanel.tsx:470`, `resizeUndo.ts:67`, `useArrange.ts:114`, `CanvasDraw.tsx:525`, and A in `keys.ts`) are removed. ⌘Z outside History adds an Undo turn, exactly as inside it (V3-10 Keys).
3. **Editor: toasts point into the router.** A toast's Undo is the same entry as ⌘Z, so frame and flow deletes stay undoable after the toast fades, up to a cap, e.g. the newest 50 entries.
4. **Hand edits visible.** A "manual" turn reads "Your edits in VS Code · 2 files" (name the editor when it can be detected, otherwise "outside inspa") with the diff, so the timeline the user trusts includes their own work.

Why this order: (1) removes the only real data loss, (2) is the fix the user feels, and (3) and (4) are polish on top of (2).

---

## 5. Questions for product (the master doc is silent)

1. **Canvas-only actions in History?** Recommended: no. They are on ⌘Z through the router but are not History turns. V3-10 should say so in its Kinds row.
2. **Redo after an Undo turn.** Recommended: ⌘⇧Z reverts the newest Undo turn (a new "Redo" turn, or the Undo card marked as taken back). Add a "redo" kind, or extend Undo's card to show "taken back".
3. **Hand edits as a kind.** Recommended: add "Your edits" (manual) to V3-10 Kinds with a short state drawing; today it is undocumented.
4. **`drop`.** Recommended: remove it from the API. Nothing in editor 2 uses it and it contradicts "nothing is ever rewritten".

---

## 6. Risks

- **Revert cost on big repos:** one patch apply per ⌘Z. Measure it against the speed budget once it is built (the speed research question is next in the queue).
- **Ordering by time across processes:** session steps carry server `at` and the canvas carries client time. Use a single monotonic sequence assigned by the editor when an entry registers, not wall clocks.
- **Multiplayer (Cloud):** per-person filtering assumes `author.person` on steps (it exists, #141) and a Yjs origin per person (it exists). Undoing your turn when a teammate's later turn touched the same lines gives a revert conflict. Show it as "Maya changed this after you · Open History", never as a silent overwrite.
- **Ref growth:** keeping undone commits reachable grows `refs/inspa/sessions/*`. Session discard already deletes them, and sessions are per-branch and short-lived, so this is acceptable.

---

## 7. Proposed tickets

**T1. Session history is append-only: an edit after an undo keeps the undone steps** (engine, P1)
- `checkpoint`, `checkpointAs` and `recordPick` no longer slice the redo tail. Undone steps stay reachable from `refs/inspa/sessions/<id>` and stay listed in `GET /api/session/history` with status `reverted`.
- `POST /api/session/drop` is removed, or answers as a `revert`. The unit test and the session-state docs are updated.
- Acceptance:
  - Test: two prompt steps, undo, undo, an inspector edit. History lists all 3 entries (two `reverted`), and `git cat-file -e` succeeds on both undone commits after `git gc --prune=now`.
  - e2e with the fake agent: undo then edit, then open History. The undone turn is visible, and Restore to it brings its file content back.
- Source: master doc › V3-10 › Done when ("Restore and Undo always add a turn"), T-HI-04.

**T2. History actions record hand edits first instead of refusing** (engine, P1)
- One `recordHandEdits(session, summary?)` in core replaces the ~28 copies of `if ((await handEditedFiles(session)).length) await checkpoint(... "Edits made outside Inspa")` in `packages/cli`.
- `undo`, `redo`, `goto`, `revert` and the History Undo turn call it before they move.
- Acceptance:
  - e2e: a fake prompt edits `App.tsx`, the test writes a different line of `App.tsx` from disk, ⌘Z. The answer is 200, not 409.
  - History shows a manual turn "Edits made outside Inspa" above the Undo turn.
  - The file holds the hand edit without the agent's change.
  - Same-line case: when the hand edit and the agent's change overlap, the revert's conflict names the file and nothing changes. That conflict is real and is the only one allowed.

**T3. One ⌘Z: the newest thing you did, whichever stack holds it** (editor, P1, depends on T1)
- New `packages/editor/src/undoRouter.ts`: `register({ seq, who, label, undo, redo })` and `undoNewest()`.
- The session (via the existing `undoLastTurnPlan`), the canvas scene, frame resize, arrange, frame delete and flow delete register into it.
- `keys.ts` routes ⌘Z and ⌘⇧Z to it. The capture listeners in `HistoryPanel.tsx`, `resizeUndo.ts`, `useArrange.ts` and `CanvasDraw.tsx` are removed.
- ⌘Z with History closed adds an Undo turn, the same as with History open (V3-10 Keys).
- Acceptance, as e2e with the fake agent:
  - (a) Draw a rectangle, run a prompt, ⌘Z: the prompt's change is undone and the rectangle stays. ⌘Z again: the rectangle goes.
  - (b) Resize a frame, run a prompt, ⌘Z: the prompt is undone and the frame keeps its new size.
  - (c) History closed, ⌘Z after a prompt: History (opened afterwards) shows an Undo turn.
  - (d) ⌘⇧Z brings the change back.
  - (e) In a text field ⌘Z stays native.
- Polish evidence: the toast after each case.

**T4. A toast's Undo keeps working after the toast is gone** (editor, P2, depends on T3)
- Frame delete, flow delete, flow step removal, size chip and draft throw-away register router entries, so ⌘Z undoes them in time order after the toast fades. The cap is the newest 50 entries.
- Acceptance: e2e. Delete a frame, wait past the toast's time, ⌘Z: the frame is back. Unit test for the router's cap and its ordering.

**T5. Your own edits as a History turn** (editor, P2, depends on T2)
- A `manual` step with no agent renders as "Your edits outside inspa · N files", with the files and the diff in the opened change. An outside agent's `record_step` keeps its agent name.
- Acceptance:
  - turns.test.ts groups a manual step as its own turn kind.
  - e2e: a hand edit, then an inspector edit. History shows both turns in order with the right labels.
  - Screenshot in light and dark.
- Source: needs a V3-10 Kinds row (§5 Q3). Product specs this first.

---

## Sources

- Figma, "How Figma's multiplayer technology works" (undo principle, quoted): https://www.figma.com/blog/how-figmas-multiplayer-technology-works/
- Figma widget docs, per-user undo/redo stacks: https://developers.figma.com/docs/widgets/undo-redo
- Liveblocks, "How to build undo/redo in a multiplayer environment": https://liveblocks.io/blog/how-to-build-undo-redo-in-a-multiplayer-environment
- Cursor checkpoints docs: https://docs.cursor.com/agent/chat/checkpoints (now redirects to https://cursor.com/docs)
- Cursor forum, restore scope and limits: https://forum.cursor.com/t/the-changes-are-not-rolled-back-after-clicking-the-restore-checkpoint-button/176899 ; "Restore Checkpoint permanently destroys change history": https://forum.cursor.com/t/restore-checkpoint-permanently-destroys-change-history/129652
- Claude Code checkpointing: https://code.claude.com/docs/en/checkpointing ; Agent SDK file checkpointing: https://code.claude.com/docs/en/agent-sdk/file-checkpointing
- v0 versions: https://v0.app/docs/versions ; restore API: https://v0.app/docs/api/v1/reference/chats/restore-version
- Lovable history: https://docs.lovable.dev/features/projects/history ; https://lovable.dev/blog/versioning-with-lovable-two-point-zero
- inspa master doc › V3-10 History and changes, E12 SF-10, Decisions (Picks in History)
