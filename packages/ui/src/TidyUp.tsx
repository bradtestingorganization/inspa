/**
 * Tidy up (#492): shown under the Inspector when a multi-selection of siblings qualifies.
 * Shows the spacing between them now ("12, 16, 10 px") and the gap token it will use (the
 * one nearest the median; the dropdown picks another). **Tidy up** writes the gap on the
 * parent and drops the margins between the siblings as one History step. Logic: `tidyModel.ts`.
 */
import { InkSelect, TokenValue } from "./InkSelect.js";
import { spacingText, type TidyPlan } from "./tidyModel.js";

export interface TidyUpProps {
  plan: TidyPlan;
  /** How many siblings are selected. */
  count: number;
  /** The parent's label, e.g. `<InvoiceList>` or `div`. */
  parentLabel?: string;
  /** Children of the parent that aren't selected: the gap spaces them too. */
  others?: number;
  /** The chosen gap token. */
  token: string;
  onToken: (name: string) => void;
  onApply: () => void;
  busy?: boolean;
}

export function TidyUp({ plan, count, parentLabel, others = 0, token, onToken, onApply, busy = false }: TidyUpProps) {
  const prop = plan.parent === "grid" ? (plan.axis === "column" ? "row-gap" : "column-gap") : "gap";
  return (
    <section className="ip-insp-group ip-tidy" data-testid="tidy-up">
      <h3>Tidy up</h3>
      <p className="ip-muted">
        Spacing between the {count} siblings now: <strong data-testid="tidy-spacings">{spacingText(plan.spacings)}</strong>
      </p>
      <div className="ip-tidy-token">
        <span>
          {prop} on {parentLabel ?? "the parent"}
        </span>
        <InkSelect
          label="Gap token"
          items={plan.tokens.map((t) => ({ value: t.name, label: t.name, detail: `${t.value}${t.name === plan.token ? " · nearest" : ""}`, mono: true }))}
          value={token}
          display={<TokenValue token={token} value={plan.tokens.find((t) => t.name === token)?.value ?? ""} />}
          onSelect={onToken}
          disabled={busy}
          testId="tidy-gap-token"
        />
      </div>
      <p className="ip-muted ip-tidy-note">
        {plan.parent === "block" ? `The parent becomes a flex ${plan.axis}; the margins` : "The margins"} between the siblings are removed.
        {others > 0 ? ` The gap also spaces the parent's ${others} other child${others === 1 ? "" : "ren"}.` : ""}
      </p>
      <button type="button" className="ip-submit" onClick={onApply} disabled={busy}>
        Tidy up
      </button>
    </section>
  );
}
