/**
 * The composer's scope pills for several selected elements (#1368): "These instances" (each
 * element at its own place) or "Their components" (each distinct shared component once, at its
 * definition, so every use changes). Shown when at least one selected element is an instance of
 * a shared component. The single-element pills ("This instance" / "The <Button> component") are
 * in App.tsx.
 */
import { componentsCount, componentsNote, componentsSummary, type MultiScope, type UsesByComponent } from "./multiScope.js";
import type { Selection } from "./protocol.js";
import "./multi.css";

export interface MultiScopeChoiceProps {
  /** Every selected element, oldest first. */
  all: readonly Selection[];
  scope: MultiScope;
  usesBy: UsesByComponent;
  disabled?: boolean;
  onChange: (scope: MultiScope) => void;
}

export function MultiScopeChoice({ all, scope, usesBy, disabled = false, onChange }: MultiScopeChoiceProps) {
  const summary = componentsSummary(all, usesBy);
  if (!summary.components) return null;
  return (
    <>
      <fieldset className="ip-scope" data-testid="scope-choice" data-multi="" disabled={disabled}>
        <legend className="ip-scope-legend">Edit</legend>
        <label className="ip-scope-option" title="Change each selected element where it is used, and nothing else">
          <input type="radio" name="ip-multi-scope" value="instances" checked={scope === "instances"} onChange={() => onChange("instances")} />
          These instances
        </label>
        <label className="ip-scope-option" title="Change each selected component itself, once: every use of it changes">
          <input type="radio" name="ip-multi-scope" value="components" checked={scope === "components"} onChange={() => onChange("components")} />
          Their components{" "}
          <span className="ip-scope-uses" data-testid="scope-components-count">
            ({componentsCount(summary)})
          </span>
        </label>
      </fieldset>
      {scope === "components" && (
        <p className="ip-multi-scope-note" data-testid="scope-components-note">
          {componentsNote(all, usesBy)}
        </p>
      )}
    </>
  );
}
