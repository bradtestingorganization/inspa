/**
 * Where an edit writes (IN-3, #547), worked out in one place: the scope chip shows it and the Design tab's writes use
 * it, so the two never disagree. The frame's size comes from its width and the project's breakpoints (the host reads
 * `/api/breakpoints`; the Inspector provides them through {@link BreakpointsContext}), its theme from the frame, and
 * the choice from the inspector store, or the frame's default.
 */
import { createContext, useContext, useMemo } from "react";
import type { Frame } from "../doc.js";
import { useAppViewports, useFrameFacts } from "../frames/facts.js";
import { useSession } from "../stores.js";
import { BASE, isTailwind, namedBreakpoints, sizeAt, validScope, type Scope, type SizeAt, type Theme } from "./scope.js";
import { chosenScope, useInspector } from "./store.js";
import { cssScope, tailwindStates, type CssScope } from "./write.js";

/** The widths the project's CSS declares; undefined: Tailwind's default screens. */
export const BreakpointsContext = createContext<readonly number[] | undefined>(undefined);

export interface WriteScope {
  size: SizeAt;
  theme: Theme;
  scope: Scope;
  /** Picked in the chip, not the default. */
  chosen: boolean;
  tailwind: boolean;
  /** The Tailwind variants each change is written under (`["md"]`); `[""]` is the plain class. */
  states: string[];
  /** Without Tailwind: the media query and the themes `/api/style-edit` writes into. */
  css: CssScope;
}

/** What a theme changes: in a dark frame, a color is the dark theme's, and a size is every theme's. */
const PAINT = /^(color|background-color|background-image|border-color|box-shadow)$/;

/** Where a write of these properties lands: the scope's, but in a dark frame with nothing chosen, only paint goes to dark. */
export function scopeFor(scope: WriteScope, props: readonly string[]): Pick<WriteScope, "states" | "css"> {
  return scope.theme === "dark" && !scope.chosen && !props.every((p) => PAINT.test(p)) ? { states: [""], css: { media: null, themes: ["light"] } } : scope;
}

/** An edit changes every size and this theme, unless More says otherwise. */
const EVERY_SIZE: Scope = { size: "all", theme: "only" };

const NO_SIZE: SizeAt = { name: BASE, width: 0, next: null };

/** The scope an edit in `frame` writes to. */
export function useWriteScope(frame: Frame | null): WriteScope {
  const breakpoints = useContext(BreakpointsContext);
  const styling = useSession((s) => s.facts.styling);
  const app = useAppViewports().breakpoints;
  const theme: Theme = useFrameFacts(frame?.id ?? "")?.theme === "dark" ? "dark" : "light";
  const w = frame ? frame.w : null;
  const size = useMemo(() => (w === null ? NO_SIZE : sizeAt(w, namedBreakpoints(breakpoints, app))), [w, breakpoints, app]);
  const chosen = useInspector((s) => chosenScope(s, frame?.id ?? null, size.name));
  return useMemo(() => {
    const tailwind = isTailwind(styling);
    const scope = validScope(chosen ?? EVERY_SIZE, size, tailwind);
    return { size, theme, scope, chosen: !!chosen, tailwind, states: tailwindStates(scope, size, theme), css: cssScope(scope, size, theme) };
  }, [size, theme, styling, chosen]);
}
