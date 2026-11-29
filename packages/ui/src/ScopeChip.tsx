import { useEffect, useState } from "react";
import type { ScopeBreakpoint, SizeScope } from "./breakpointScope.js";
import { Badge, Button } from "./kit/index.js";
import { breakpointName, scopeChipLabel, scopeChipTitle } from "./scopeChipModel.js";
import type { Token } from "./tokens.js";

/** Scroll the Design tab's "Apply at" row (BreakpointScopeRow) into view and focus its current choice. */
export function openApplyAt(root: ParentNode = document): boolean {
  const row = root.querySelector<HTMLElement>('[data-testid="breakpoint-scope"]');
  if (!row) return false;
  if (typeof row.scrollIntoView === "function") row.scrollIntoView({ block: "nearest" });
  (row.querySelector<HTMLElement>('button[aria-pressed="true"]') ?? row.querySelector<HTMLElement>("button"))?.focus();
  return true;
}

/**
 * Scope chip (#237): which breakpoint and theme an edit on the selection is made at ("md · dark",
 * "All sizes · all themes"), in the Design head beside the selection's name. With the "Apply at"
 * row on screen (the canvas narrower than desktop), clicking it goes to that row.
 */
export function ScopeChip({
  scope,
  breakpoint,
  theme,
  simple = false,
  loadTokens,
}: {
  scope: SizeScope;
  /** "This size and below"'s breakpoint; null when the canvas is desktop-wide (no Apply at row). */
  breakpoint: ScopeBreakpoint | null;
  /** The theme forced on the canvas (`useThemes`), or null for none. */
  theme: string | null;
  simple?: boolean;
  /** The project's tokens, for the breakpoint's name (`--breakpoint-md` → "md"). */
  loadTokens?: () => Promise<{ tokens: Token[] }>;
}) {
  const [tokens, setTokens] = useState<Token[]>([]);
  const named = !!breakpoint?.from;
  useEffect(() => {
    if (!named || !loadTokens) return;
    let live = true;
    loadTokens().then(
      (r) => live && setTokens(r.tokens),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [named, loadTokens]);
  const bp = breakpoint ? { width: breakpoint.width, name: breakpointName(breakpoint, tokens) } : null;
  const label = scopeChipLabel(scope, bp, theme, { simple });
  const title = scopeChipTitle(scope, bp, theme, { simple });
  // A block wrapper, so the chip keeps its own width in the head's column.
  return (
    <div className="ip-scope-chip-row">
      {breakpoint ? (
        <Button variant="secondary" size="sm" className="ip-scope-chip" data-testid="scope-chip" data-scope={scope} title={title} aria-label={`Edits apply at: ${label}`} onClick={() => openApplyAt()}>
          {label}
        </Button>
      ) : (
        <Badge className="ip-scope-chip" data-testid="scope-chip" data-scope={scope} title={title}>
          {label}
        </Badge>
      )}
    </div>
  );
}
