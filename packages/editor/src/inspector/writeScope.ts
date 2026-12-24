/**
 * Where an edit writes (IN-3, #547), worked out in one place: the scope chip shows it and the Design tab's writes use
 * it, so the two never disagree. The frame's size comes from its width and the project's breakpoints (the host reads
 * `/api/breakpoints`; the Inspector provides them through {@link BreakpointsContext}), its theme from the frame, and
 * the choice from the inspector store, or the frame's default.
 */
import { createContext, useContext, useMemo } from "react";
import type { Frame } from "../doc.js";
import { useSession } from "../stores.js";
import { BASE, isTailwind, namedBreakpoints, sizeAt, validScope, type Scope, type SizeAt, type Theme } from "./scope.js";
import { chosenScope, useInspector } from "./store.js";
import { cssScope, tailwindStates, type CssScope } from "./write.js";

/** The widths the project's CSS declares; undefined: Tailwind's default screens. */
export const BreakpointsContext = createContext<readonly number[] | undefined>(undefined);

/** The frame's theme: light until the theme chip (FR-6, #489) puts one on the frame. */
export function themeOf(_frame: Frame | null): Theme {
  return "light";
}

export interface WriteScope {
  size: SizeAt;
  theme: Theme;
  scope: Scope;
  tailwind: boolean;
  /** The Tailwind variants each change is written under (`["md"]`); `[""]` is the plain class. */
  states: string[];
  /** Without Tailwind: the media query and the themes `/api/style-edit` writes into. */
  css: CssScope;
}

/** An edit changes every size and this theme, unless More says otherwise. */
const EVERY_SIZE: Scope = { size: "all", theme: "only" };

const NO_SIZE: SizeAt = { name: BASE, width: 0, next: null };

/** The scope an edit in `frame` writes to. */
export function useWriteScope(frame: Frame | null): WriteScope {
  const breakpoints = useContext(BreakpointsContext);
  const styling = useSession((s) => s.facts.styling);
  const w = frame ? frame.w : null;
  const size = useMemo(() => (w === null ? NO_SIZE : sizeAt(w, namedBreakpoints(breakpoints))), [w, breakpoints]);
  const chosen = useInspector((s) => chosenScope(s, frame?.id ?? null, size.name));
  const theme = themeOf(frame);
  return useMemo(() => {
    const tailwind = isTailwind(styling);
    const scope = validScope(chosen ?? EVERY_SIZE, size, tailwind);
    return { size, theme, scope, tailwind, states: tailwindStates(scope, size, theme), css: cssScope(scope, size, theme) };
  }, [size, theme, styling, chosen]);
}
