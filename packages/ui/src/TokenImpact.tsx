import { useEffect, useState } from "react";
import { type ContrastImpact, type PairChange, usageSummary, usageSummaryLabel } from "./tokenEditImpact.js";
import type { TokenRef } from "./tokenUsage.js";

type Usage = { kind: "loading" } | { kind: "ok"; label: string } | { kind: "error"; message: string };

export interface TokenImpactProps {
  name: string;
  /** The token's uses in code (`GET /api/tokens/usage`); without it, no usage line. */
  loadRefs?: (name: string) => Promise<{ refs: TokenRef[]; truncated: boolean }>;
  /** The contrast pairs the edit flips (colour tokens); null for other tokens or no change yet. */
  impact: ContrastImpact | null;
}

function PairList({ pairs, label, testid }: { pairs: PairChange[]; label: string; testid: string }) {
  return (
    <ul className="ip-token-impact-pairs" aria-label={label} data-testid={testid}>
      {pairs.map((p) => (
        <li key={`${p.fg}|${p.bg}`}>
          <span className="ip-token-impact-pair">
            {p.fg} on {p.bg}
          </span>{" "}
          <span className="ip-token-impact-ratio">
            {p.before.toFixed(2)} → {p.after.toFixed(2)}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Token edit impact (#751): how widely the token is used, and which text/background pairs change WCAG AA grade. */
export function TokenImpact({ name, loadRefs, impact }: TokenImpactProps) {
  const [usage, setUsage] = useState<Usage | null>(null);
  useEffect(() => {
    if (!loadRefs) {
      setUsage(null);
      return;
    }
    let live = true;
    setUsage({ kind: "loading" });
    loadRefs(name).then(
      (r) => live && setUsage({ kind: "ok", label: usageSummaryLabel(usageSummary(r.refs, r.truncated)) }),
      (e: unknown) => live && setUsage({ kind: "error", message: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [name, loadRefs]);

  const failing = impact?.newlyFailing ?? [];
  const passing = impact?.newlyPassing ?? [];
  if (!usage && !failing.length && !passing.length) return null;
  return (
    <div className="ip-token-impact" data-testid="token-impact">
      {usage && (
        <p className="ip-tokens-note" data-testid="token-impact-usage">
          {usage.kind === "loading" && "Counting uses…"}
          {usage.kind === "ok" && usage.label}
          {usage.kind === "error" && `Couldn't count uses: ${usage.message}`}
        </p>
      )}
      {failing.length > 0 && (
        <div role="status">
          <p className="ip-tokens-note ip-tokens-note--error">
            {failing.length === 1 ? "1 text/background pair newly fails" : `${failing.length} text/background pairs newly fail`} WCAG AA (4.5:1):
          </p>
          <PairList pairs={failing} label="Newly failing pairs" testid="token-impact-failing" />
        </div>
      )}
      {passing.length > 0 && (
        <div>
          <p className="ip-tokens-note">
            {passing.length === 1 ? "1 pair now passes" : `${passing.length} pairs now pass`} WCAG AA:
          </p>
          <PairList pairs={passing} label="Newly passing pairs" testid="token-impact-passing" />
        </div>
      )}
    </div>
  );
}
