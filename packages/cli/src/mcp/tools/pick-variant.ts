/**
 * MCP tool `pick_option` (#1082; was `pick_variant`, renamed to the master doc's set in #143 with no alias kept,
 * its input schema from `@inspa/protocol`): "take B" from inside the agent, closing the loop the
 * `make_options` tool opens. Applies one option branch `inspa/<slug>-<letter>` to the working
 * tree exactly like the board's "Continue with this option" (`continueWithVariant`: a 3-way
 * apply as a `variant` step of the design session, refusing cleanly on clashing edits), then
 * removes the set's option worktrees and branches (all of them, or only the picked one with
 * `keepOthers: true`). No MCP SDK import, so it is unit-testable by calling `tool.run` directly.
 *
 * The options are rebuilt from git (`variantSetFromBranch`), since this process never held
 * them. The step goes into the newest design session that starts from HEAD (what `npx inspa`
 * resumes), else a new one. An option the Ask first rules stop (#142, #848: more than `maxFiles` files, a new
 * dependency, or with Visual only on (#239) a change to behaviour) is held for the designer's approval instead
 * (`holdOption`): the answer carries `needsApproval` and no step. One that changes a locked element is refused (#143). A board running at the same time still shows its own copy of the
 * options until it is reloaded.
 */
import {
  continueWithVariant,
  createSession,
  askFirstNote,
  holdOption,
  listSessions,
  optionAskFirst,
  readAgentControls,
  SessionConflictError,
  variantSetFromBranch,
  type NeedsApproval,
  type Session,
  type VariantSet,
} from "@inspa/core";
import { execFile } from "node:child_process";
import { lockedChangeRefusal, locksTouchedBetween } from "../locks.js";
import { protocolTool } from "../protocol-tool.js";
import { clip } from "../quote.js";
import type { McpTool, McpToolResult } from "../types.js";

const error = (text: string): McpToolResult => ({ isError: true, content: [{ type: "text", text }] });

function head(root: string): Promise<string | undefined> {
  return new Promise((ok) => execFile("git", ["rev-parse", "--verify", "HEAD^{commit}"], { cwd: root }, (err, out) => ok(err ? undefined : out.trim())));
}

/** The session `npx inspa` would resume (newest one starting from HEAD), else a new one. */
async function sessionFor(root: string): Promise<Session> {
  const h = await head(root);
  const when = (x: Session) => (x.activeAt && x.activeAt > x.createdAt ? x.activeAt : x.createdAt);
  const found = (await listSessions(root).catch(() => [] as Session[]))
    .filter((x) => x.base === h)
    .sort((a, b) => when(a).localeCompare(when(b)))
    .pop();
  return found ?? createSession(root, { name: "Design session" });
}

export const tool: McpTool = protocolTool({
  name: "pick_option",
  description:
    "Keep one of the options the make_options tool made: apply its branch (inspa/<slug>-<letter>) to the working tree " +
    "as a step of the Inspa design session, then delete the set's option branches and worktrees. " +
    "Refuses (and changes nothing) when the working tree has edits that clash with the option.",
  async run(args, ctx) {
    const { branch, keepOthers } = args;
    if (!branch.trim()) return error("`branch` must be an option branch `inspa/<slug>-<letter>`.");

    let set: VariantSet;
    try {
      set = await variantSetFromBranch(ctx.root, branch.trim());
    } catch (e) {
      return error(`${clip((e as Error).message)} Pass one of the branches make_options reported.`);
    }
    const { variant, variants } = set;
    if (!variant.changedFiles.length) return error(`Option ${variant.letter.toUpperCase()} (${variant.branch}) didn't change any files: nothing to apply.`);

    // Guardrails (#143): an option that changes a locked element never lands, held or not; checked before a session starts.
    const controls = readAgentControls(ctx.root);
    const locked = await locksTouchedBetween(ctx.root, variant.baseCommit, variant.branch, variant.changedFiles, controls.locks);
    if (locked.length) {
      return error(
        lockedChangeRefusal(`Option ${variant.letter.toUpperCase()} (${variant.branch}) changes`, locked, "Nothing was applied; pick another option."),
      );
    }

    let session: Session;
    try {
      session = await sessionFor(ctx.root);
    } catch (e) {
      return error(`Couldn't start a design session: ${clip((e as Error).message)}`);
    }

    const cleaned = keepOthers ? [variant] : variants;
    const prompt = variant.summary || `option ${variant.letter.toUpperCase()}`;
    // Ask first (#142, #848) and Visual only (#239): an option the rules stop is held for the designer's approval, as
    // an agent run is: more than `maxFiles` files, a new dependency, or a change to behaviour with Visual only on.
    let held: NeedsApproval | undefined;
    let note = "";
    try {
      const asked = await optionAskFirst(ctx.root, variant, controls);
      if (asked.verdict.needsApproval) {
        note = askFirstNote(asked.verdict, asked.change, controls.approval);
        held = await holdOption({ session, variant, variants: cleaned, prompt, rules: controls.approval, ...asked });
      } else {
        await continueWithVariant({ session, variant, variants: cleaned, prompt });
      }
    } catch (e) {
      if (e instanceof SessionConflictError) {
        return {
          isError: true,
          content: [
            { type: "text", text: `${clip(e.message)}\nClashing files:\n${e.files.map((f) => `- ${f}`).join("\n")}` },
            { type: "text", text: JSON.stringify({ ok: false, reason: "conflict", files: e.files }, null, 2) },
          ],
        };
      }
      return error(`Couldn't apply ${variant.branch}: ${clip((e as Error).message)}`);
    }

    const removed = cleaned.map((v) => v.branch);
    const kept = variants.filter((v) => !removed.includes(v.branch)).map((v) => v.branch);
    if (held) {
      const lines = [
        `Held option ${variant.letter.toUpperCase()} (${variant.branch}) for the designer's approval, under the same Ask first rules as an agent run. ${note}`,
        `The working tree is unchanged. Once approved in Inspa (run ${held.id}), it lands as a step of the session.`,
        `Removed ${removed.join(", ")}.`,
        ...(kept.length ? [`Kept ${kept.join(", ")}.`] : []),
      ];
      return {
        content: [
          { type: "text", text: lines.join("\n") },
          {
            type: "text",
            text: JSON.stringify({ ok: true, branch: variant.branch, files: variant.changedFiles, needsApproval: held, removed, kept }, null, 2),
          },
        ],
      };
    }
    const lines = [
      `Applied option ${variant.letter.toUpperCase()} (${variant.branch}) to the working tree as step ${session.cur} of the Inspa session: ${variant.changedFiles.join(", ")}.`,
      `Removed ${removed.join(", ")}.`,
      ...(kept.length ? [`Kept ${kept.join(", ")}.`] : []),
    ];
    return {
      content: [
        { type: "text", text: lines.join("\n") },
        { type: "text", text: JSON.stringify({ ok: true, branch: variant.branch, files: variant.changedFiles, step: session.cur, removed, kept }, null, 2) },
      ],
    };
  },
});
