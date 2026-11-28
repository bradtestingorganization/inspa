/**
 * MCP tool `pick_variant` (#1082): "take B" from inside the agent, closing the loop the
 * `variants` tool opens. Applies one option branch `inspa/<slug>-<letter>` to the working
 * tree exactly like the board's "Continue with this option" (`continueWithVariant`: a 3-way
 * apply as a `variant` step of the design session, refusing cleanly on clashing edits), then
 * removes the set's option worktrees and branches (all of them, or only the picked one with
 * `keepOthers: true`). No MCP SDK import, so it is unit-testable by calling `tool.run` directly.
 *
 * The options are rebuilt from git (`variantSetFromBranch`), since this process never held
 * them. The step goes into the newest design session that starts from HEAD (what `npx inspa`
 * resumes), else a new one. A board running at the same time still shows its own copy of the
 * options until it is reloaded.
 */
import {
  continueWithVariant,
  createSession,
  listSessions,
  SessionConflictError,
  variantSetFromBranch,
  type Session,
  type VariantSet,
} from "@inspa/core";
import { execFile } from "node:child_process";
import { clip } from "../quote.js";
import type { McpTool, McpToolResult } from "../types.js";

const error = (text: string): McpToolResult => ({ isError: true, content: [{ type: "text", text }] });

function head(root: string): Promise<string | undefined> {
  return new Promise((ok) =>
    execFile("git", ["rev-parse", "--verify", "HEAD^{commit}"], { cwd: root }, (err, out) => ok(err ? undefined : out.trim())),
  );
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

export const tool: McpTool = {
  name: "pick_variant",
  description:
    "Keep one of the options the `variants` tool made: apply its branch (inspa/<slug>-<letter>) to the working tree " +
    "as a step of the Inspa design session, then delete the set's option branches and worktrees. " +
    "Refuses (and changes nothing) when the working tree has edits that clash with the option.",
  inputSchema: {
    type: "object",
    properties: {
      branch: { type: "string", description: "The option's branch as the variants tool reported it, e.g. `inspa/make-it-pop-b`." },
      keepOthers: { type: "boolean", default: false, description: "Keep the other options' branches and worktrees (default: remove them)." },
    },
    required: ["branch"],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const branch = args?.branch;
    const keepOthers = args?.keepOthers ?? false;
    if (typeof branch !== "string" || !branch.trim()) return error("`branch` must be an option branch `inspa/<slug>-<letter>`.");
    if (typeof keepOthers !== "boolean") return error("`keepOthers` must be true or false.");

    let set: VariantSet;
    try {
      set = await variantSetFromBranch(ctx.root, branch.trim());
    } catch (e) {
      return error(`${clip((e as Error).message)} Pass one of the branches the variants tool reported.`);
    }
    const { variant, variants } = set;
    if (!variant.changedFiles.length) return error(`Option ${variant.letter.toUpperCase()} (${variant.branch}) didn't change any files: nothing to apply.`);

    let session: Session;
    try {
      session = await sessionFor(ctx.root);
    } catch (e) {
      return error(`Couldn't start a design session: ${clip((e as Error).message)}`);
    }

    const cleaned = keepOthers ? [variant] : variants;
    try {
      await continueWithVariant({ session, variant, variants: cleaned, prompt: variant.summary || `option ${variant.letter.toUpperCase()}` });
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
};
