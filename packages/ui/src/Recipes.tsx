import { type FormEvent, type KeyboardEvent, useState } from "react";
import type { Recipe, RecipeCheck, RecipeScope } from "./api.js";

export interface RecipesProps {
  recipes: Recipe[];
  /** The prompt as typed, for "Save as recipe". */
  prompt: string;
  /** Fill the prompt with the recipe (the designer can still edit it before sending). */
  onPick: (r: Recipe) => void;
  /** Save the current prompt under `name`; absent when the server can't save recipes. */
  onSave?: (name: string) => Promise<void>;
  disabled?: boolean;
  /**
   * What the prompt would act on right now (#1381). A recipe that expects an element is
   * unavailable until one is selected. Absent: no recipe is held back.
   */
  level?: RecipeScope;
}

/** How each scope reads on a chip (#1381). */
export const SCOPE_LABELS: Record<RecipeScope, string> = { element: "Element", screen: "Screen", session: "Session" };
/** How each check reads in a chip's description (#1381). */
export const CHECK_LABELS: Record<RecipeCheck, string> = { design: "Design check", accessibility: "Accessibility" };

/** Why a recipe can't be picked at this level, or null when it can (#1381). */
export function recipeBlocked(r: Recipe, level: RecipeScope | undefined): string | null {
  return r.scope === "element" && level !== undefined && level !== "element" ? "Select an element first" : null;
}

/**
 * One line saying what a recipe carries (#1381), e.g. "Acts on the screen. Checks after: Design
 * check, Accessibility. Built in." Empty for a plain saved prompt.
 */
export function describeRecipe(r: Recipe): string {
  const parts: string[] = [];
  if (r.scope) parts.push(`Acts on ${r.scope === "element" ? "the selected element" : r.scope === "screen" ? "the screen" : "the whole session"}.`);
  if (r.readOnly) parts.push("Reports without changing files.");
  if (r.checks?.length) parts.push(`Checks after: ${r.checks.map((c) => CHECK_LABELS[c]).join(", ")}.`);
  if (r.builtIn) parts.push("Built in.");
  return parts.join(" ");
}

/**
 * Prompt recipes (#295): the team's saved prompts as chips under the prompt input, and
 * "Save as recipe" for the current prompt. Recipes live in the repo's inspa.config.json;
 * the ones that ship with Inspa follow them behind "More recipes" (#1381), so the composer
 * stays as small as before until they are asked for. A chip names the scope its recipe
 * expects, and its description says which checks run after.
 */
export function Recipes({ recipes, prompt, onPick, onSave, disabled, level }: RecipesProps) {
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  /** The built-in recipes are folded away until asked for. */
  const [more, setMore] = useState(false);
  const builtIn = recipes.filter((r) => r.builtIn);
  const shown = more ? recipes : recipes.filter((r) => !r.builtIn);
  const canSave = !!onSave && prompt.trim().length > 0 && !disabled;
  if (!recipes.length && !onSave) return null;

  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!onSave || !name.trim() || !prompt.trim()) return;
    setSaving(true);
    setNote(null);
    try {
      await onSave(name.trim());
      setNaming(false);
      setName("");
      setNote(`Saved "${name.trim()}" to inspa.config.json`);
    } catch (err) {
      setNote(`Couldn't save the recipe: ${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  };
  // The name field sits inside the prompt form: Enter saves the recipe, not the prompt.
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void save();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setNaming(false);
    }
  };

  return (
    <div className="ip-recipes" data-testid="recipes">
      {shown.length > 0 && (
        <ul className="ip-recipe-list" aria-label="Recipes">
          {shown.map((r) => {
            const blocked = recipeBlocked(r, level);
            const about = describeRecipe(r);
            return (
              <li key={r.name}>
                <button
                  type="button"
                  className="ip-recipe"
                  title={[blocked, r.prompt, about].filter(Boolean).join("\n")}
                  onClick={() => onPick(r)}
                  disabled={disabled || !!blocked}
                  {...(about ? { "aria-description": blocked ? `${blocked}. ${about}` : about } : {})}
                  {...(r.scope ? { "data-scope": r.scope } : {})}
                  {...(r.builtIn ? { "data-built-in": "" } : {})}
                >
                  {r.name}
                  {r.scope && (
                    <span className="ip-recipe-scope" aria-hidden="true">
                      {SCOPE_LABELS[r.scope]}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {builtIn.length > 0 && (
        <button
          type="button"
          className="ip-recipe-add ip-recipe-more"
          aria-expanded={more}
          title={more ? "Hide the recipes that ship with Inspa" : `Show the ${builtIn.length} recipes that ship with Inspa`}
          onClick={() => setMore((m) => !m)}
        >
          {more ? "Fewer recipes" : "More recipes"}
        </button>
      )}
      {onSave &&
        (naming ? (
          <span className="ip-recipe-save">
            <input
              className="ip-recipe-name"
              aria-label="Recipe name"
              placeholder="Recipe name"
              value={name}
              autoFocus
              onChange={(e) => setName(e.target.value)}
              onKeyDown={onKey}
              disabled={saving}
            />
            <button type="button" onClick={() => void save()} disabled={saving || !name.trim() || !prompt.trim()}>
              {saving ? "Saving…" : "Save"}
            </button>
            <button type="button" className="ip-cancel" onClick={() => setNaming(false)} disabled={saving}>
              Cancel
            </button>
          </span>
        ) : (
          <button
            type="button"
            className="ip-recipe-add"
            onClick={() => {
              setNaming(true);
              setNote(null);
            }}
            disabled={!canSave}
            title={canSave ? "Save this prompt to inspa.config.json so the whole team can reuse it" : "Type a prompt first"}
          >
            Save as recipe
          </button>
        ))}
      {note && (
        <span className="ip-recipe-note" role="status">
          {note}
        </span>
      )}
    </div>
  );
}
