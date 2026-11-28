/**
 * Multi-select scope (#1368): with several elements selected, what the edit changes.
 *
 *  - **These instances**: every element at its own place; a shared component's instance at its
 *    call site (what a multi-selection always did, `multiTarget`).
 *  - **Their components**: every distinct shared component among the selected instances, edited
 *    once at its definition (so every use of it changes), however many of its instances are
 *    selected. Elements that are not instances of a shared component are edited in place.
 *
 * The target builder is pure; `useComponentUses` counts each component's uses for the pill's
 * label and the agent's context.
 */
import { useEffect, useState } from "react";
import { alsoTarget, editTarget, multiTarget, type AlsoTarget, type MultiEditSelection, type Selection } from "./protocol.js";

export type MultiScope = "instances" | "components";

/** One distinct shared component among the selected elements. */
export interface SelectedComponent {
  /** The component's name, e.g. `Button`. */
  component: string;
  /** Where it is defined (`file:line:col`): what "Their components" edits. */
  src: string;
  /** How many of the selected elements are instances of it. */
  instances: number;
}

const fileOf = (src: string) => /^(.+?):\d+(?::\d+)?$/.exec(src.trim())?.[1] ?? src.trim();

/** A selected element that is an instance of a shared component (the overlay knows its call site). */
export function isInstance(sel: Pick<Selection, "usage">): boolean {
  return !!sel.usage;
}

/** The distinct shared components among the selected elements, in selection order. */
export function selectedComponents(all: readonly Selection[]): SelectedComponent[] {
  const out: SelectedComponent[] = [];
  for (const s of all) {
    if (!isInstance(s)) continue;
    const hit = out.find((c) => c.src === s.src);
    if (hit) hit.instances++;
    else out.push({ component: s.component, src: s.src, instances: 1 });
  }
  return out;
}

/** Uses of each component in the app, by component name (absent while it is being counted). */
export type UsesByComponent = Readonly<Record<string, number | undefined>>;

/** What the "Their components" pill says: how many definitions change and how many uses that reaches. */
export interface ComponentsSummary {
  components: number;
  /** The uses of all of them together; undefined until every one is counted. */
  uses: number | undefined;
  /** Selected elements that are not component instances: edited in place either way. */
  plain: number;
}

export function componentsSummary(all: readonly Selection[], usesBy: UsesByComponent = {}): ComponentsSummary {
  const comps = selectedComponents(all);
  const counts = comps.map((c) => usesBy[c.component]);
  const uses = counts.every((n): n is number => typeof n === "number") && counts.length ? counts.reduce((a, b) => a + b, 0) : undefined;
  return { components: comps.length, uses, plain: all.filter((s) => !isInstance(s)).length };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** `2 components, 6 uses` (`2 components` while the uses are being counted). */
export function componentsCount(s: ComponentsSummary): string {
  return s.uses === undefined ? plural(s.components, "component") : `${plural(s.components, "component")}, ${plural(s.uses, "use")}`;
}

/** The line under the pills when "Their components" is chosen: what changes, in words. */
export function componentsNote(all: readonly Selection[], usesBy: UsesByComponent = {}): string {
  const comps = selectedComponents(all);
  const s = componentsSummary(all, usesBy);
  const names = comps.map((c) => `<${c.component}>`).join(", ");
  const one = comps.length === 1;
  const reach =
    s.uses === undefined ? `every use of ${one ? "it" : "them"} changes` : `${plural(s.uses, "use")} in your app change${s.uses === 1 ? "s" : ""}`;
  const once = one ? `Changes ${names} once, in its own file: ${reach}.` : `Changes ${names} once each, in their own files: ${reach}.`;
  return s.plain ? `${once} The ${plural(s.plain, "other element")} ${s.plain === 1 ? "is" : "are"} changed in place.` : once;
}

/**
 * The selection `POST /api/edit` gets for several elements with the chosen scope.
 *
 * `instances`: `multiTarget` (each element at its own call site).
 * `components`: each distinct component definition once, with `scope: "component"` and its use
 * count, and every other element in place. A component is the primary when there is one (the
 * last selected element's, if that is an instance), so a preview across usages has a component
 * to show. Two instances of one component and nothing else is a plain one-component edit.
 */
export function multiScopeTarget(all: readonly Selection[], scope: MultiScope, usesBy: UsesByComponent = {}): MultiEditSelection | null {
  if (scope === "instances" || !all.some(isInstance)) return multiTarget(all);
  const last = all[all.length - 1]!;
  const first = isInstance(last) ? last : [...all].reverse().find(isInstance)!;
  const primary = editTarget(first, "component", usesBy[first.component]);
  const seen = new Set([primary.src]);
  const also: AlsoTarget[] = [];
  // Newest first after the primary, so the element the designer clicked last stays near the top.
  for (const s of [...all].reverse()) {
    if (isInstance(s)) {
      if (seen.has(s.src)) continue;
      seen.add(s.src);
      const uses = usesBy[s.component];
      also.push({ src: s.src, component: s.component, usage: s.usage!, scope: "component", ...(typeof uses === "number" ? { uses } : {}) });
    } else {
      const a = alsoTarget(s);
      if (seen.has(a.src)) continue;
      seen.add(a.src);
      also.push(a);
    }
  }
  return also.length ? { ...primary, also } : primary;
}

/** The components an edit changes at their definitions, the primary's first (what a preview across usages covers). */
export function targetComponents(target: Pick<MultiEditSelection, "component" | "scope" | "also">): string[] {
  const names = [
    ...(target.scope === "component" && target.component ? [target.component] : []),
    ...(target.also ?? []).flatMap((a) => (a.scope === "component" && a.component ? [a.component] : [])),
  ];
  return [...new Set(names)];
}

/** The distinct source files an edit's targets are in. */
export function targetFiles(target: Pick<MultiEditSelection, "src" | "also">): string[] {
  return [...new Set([target.src, ...(target.also ?? []).map((a) => a.src)].map(fileOf))];
}

/**
 * Why options cannot be made for this multi-selection, or null when they can: options run each
 * in a copy of the project, one edit per option, so every selected element must be in one file.
 */
export function multiOptionsBlocked(target: Pick<MultiEditSelection, "src" | "also"> | null): string | null {
  if (!target) return null;
  const files = targetFiles(target);
  if (files.length < 2) return null;
  return `Options need every selected element in one file; these are in ${files.length} files (${files.map((f) => f.split("/").pop()).join(", ")})`;
}

/**
 * Count the uses of each named component (`GET /api/usages`), for the pill's label. Answers what
 * is known so far; a component that cannot be counted stays absent.
 */
export function useComponentUses(usages: ((component: string) => Promise<number>) | undefined, components: readonly string[]): UsesByComponent {
  const key = [...new Set(components)].sort().join("\n");
  const [state, setState] = useState<{ key: string; uses: Record<string, number> }>({ key: "", uses: {} });
  useEffect(() => {
    if (!key || !usages) return;
    let live = true;
    const uses: Record<string, number> = {};
    setState({ key, uses });
    for (const name of key.split("\n")) {
      usages(name).then(
        (n) => {
          if (!live) return;
          uses[name] = n;
          setState({ key, uses: { ...uses } });
        },
        () => undefined,
      );
    }
    return () => {
      live = false;
    };
  }, [usages, key]);
  return state.key === key ? state.uses : EMPTY;
}

const EMPTY: UsesByComponent = Object.freeze({});
