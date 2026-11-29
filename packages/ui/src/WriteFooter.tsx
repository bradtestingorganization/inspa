/**
 * The Design panel's footer (#149; master doc › C04 Inspect): where a direct edit on the selected element goes.
 * "Writes to StatusPill.tsx as Tailwind classes. No agent, one undo." Simple (`useDepthFlags().filePaths` false)
 * names the element instead of the file: "Writes to Status pill’s code. No agent, one undo." Nothing is drawn when
 * the target isn't known (`writeTarget` null).
 *
 * `WriteFooter` works the target out from what the editor already knows (Tailwind or not, the element's own rule,
 * whether it is agent only) plus the project's styling from `GET /api/config`, read once per API.
 */
import { useEffect, useState } from "react";
import type { InspaApi } from "./api.js";
import { agentOnlyLine, type AgentOnly } from "./DirectChip.js";
import { useDepthFlags } from "./modes/index.js";
import { writeFooterText, writeTarget, type WriteTarget } from "./writeTarget.js";

/** The footer for a known target. */
export function WriteFooterView({ target, name }: { target: WriteTarget | null; name: string }) {
  const { filePaths } = useDepthFlags();
  if (!target) return null;
  const { where, how, tail } = writeFooterText(target, { filePaths, name });
  const why = target.agentOnly ? `${agentOnlyLine(target.agentOnly)} Changes to it go to your agent.` : undefined;
  return (
    <p className="ip-tokens-note ip-write-foot" data-testid="write-footer" {...(why ? { title: why } : {})}>
      Writes to{" "}
      {filePaths ? (
        <code title={target.file} data-testid="write-footer-file">
          {where}
        </code>
      ) : (
        where
      )}
      {how}. {tail}
    </p>
  );
}

const stylingSeen = new WeakMap<object, string | null>();

/** The project's styling as `GET /api/config` says it (`Plain CSS`), or null when it doesn't (or not yet). */
export function useProjectStyling(api: Pick<InspaApi, "getConfig">): string | null {
  const [styling, setStyling] = useState<string | null>(() => stylingSeen.get(api) ?? null);
  useEffect(() => {
    if (stylingSeen.has(api)) {
      setStyling(stylingSeen.get(api) ?? null);
      return;
    }
    let live = true;
    Promise.resolve()
      .then(() => api.getConfig())
      .then(
        (c) => {
          stylingSeen.set(api, c.styling ?? null);
          if (live) setStyling(c.styling ?? null);
        },
        () => undefined,
      );
    return () => {
      live = false;
    };
  }, [api]);
  return styling;
}

export interface WriteFooterProps {
  api: Pick<InspaApi, "getConfig">;
  /** The selected element's source; null = nothing (or several) selected. */
  src: string | null;
  /** The project is styled with Tailwind (`GET /api/tailwind`): the Inspector writes classes. */
  tailwind: boolean;
  /** The element's own stylesheet rule (`GET /api/breakpoints`), when found. */
  rule: { file: string } | null | undefined;
  /** The element has no direct-write path (#1493). */
  agentOnly: AgentOnly | null;
  componentView: boolean;
  /** The element's plain name, for Simple (`selectionName(sel, false)`). */
  name: string;
}

export function WriteFooter({ api, src, tailwind, rule, agentOnly, componentView, name }: WriteFooterProps) {
  const projectStyling = useProjectStyling(api);
  return <WriteFooterView target={writeTarget({ src, tailwind, rule, agentOnly, projectStyling, componentView })} name={name} />;
}
