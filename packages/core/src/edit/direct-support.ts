/**
 * Direct write (#1373), asked ahead of time (#1493): could Inspa write a change to this
 * element itself, or can only the agent change it?
 *
 *   directWriteSupport(root, "src/Card.tsx:4:7", { tailwind: false })
 *     → { direct: true, via: "css-rule" }
 *     → { direct: false, via: "css-rule", reason: "shared", why: ".card styles other elements too, …" }
 *
 * This is not a second reading of the element: it runs the checks the two direct edits run
 * before they look at the property (`checkTailwindTarget` in a Tailwind project, else
 * `checkStyleRuleTarget`), and a refusal here is the refusal the edit itself would give, with
 * its reason and its sentence. `direct: true` means the element has a direct-write path; one
 * change can still be refused for its own property and go to the agent then.
 *
 * `not-found` (the file moved on, or isn't JSX) comes back as `direct: null`: nothing is known.
 */
import { checkStyleRuleTarget } from "./own-class.js";
import { StyleRuleError } from "./style-rule.js";
import { checkTailwindTarget, TailwindEditError } from "./tailwind.js";
import { readResolved, resolveSource } from "../source-resolve.js";

export type DirectSupport =
  | { direct: true; via: "tailwind" | "css-rule" }
  | { direct: false; via: "tailwind" | "css-rule"; reason: string; why: string }
  | { direct: null; via: "tailwind" | "css-rule" };

/** Throws only for a `src` that isn't a source location. */
export async function directWriteSupport(root: string, src: string, opts: { tailwind: boolean }): Promise<DirectSupport> {
  const via = opts.tailwind ? "tailwind" : "css-rule";
  const loc = resolveSource(root, src);
  try {
    if (opts.tailwind) {
      let code: string;
      try {
        code = await readResolved(loc);
      } catch {
        return { direct: null, via };
      }
      checkTailwindTarget(code, loc.file, loc.line, loc.column ?? 1);
    } else {
      await checkStyleRuleTarget(root, src);
    }
    return { direct: true, via };
  } catch (e) {
    if (!(e instanceof StyleRuleError) && !(e instanceof TailwindEditError)) throw e;
    if (e.reason === "not-found") return { direct: null, via };
    return { direct: false, via, reason: e.reason, why: e.message };
  }
}
