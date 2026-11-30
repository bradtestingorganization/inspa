/**
 * Pinned states kept on the canvas workspace (#440; master doc › Canvas screens › E04 Frames › FR-10 Pinned state):
 * `screens[].pinned`, each `{ id, name, kind, route, recipe }`. A pin is an open modal, drawer or wizard step the
 * designer pinned with ⌘⇧S; the overlay reopens it by replaying `recipe` (`StateRecipeSchema` in `@inspa/protocol`).
 *
 * The workspace format is the drafts lane's (docs/ownership.md); this file is the one field the engine adds to it, and
 * `parseScreen` in `workspace.ts` calls {@link parsePins} with one line.
 *
 * Rules: at most {@link MAX_SCREEN_PINS} per screen; `id` is a `pin-…` state id, unique across the workspace (so a
 * shot can name the pin alone: `GET /api/canvas/shot?state=<pinId>`) and never a fixtures file's name; `name` at most
 * {@link MAX_PIN_NAME} characters, one line; `kind` `modal` or `drawer`; `route` starts with `/`. A malformed pin or a
 * repeated id is dropped, like the screen's other optional fields.
 */

import { randomBytes } from "node:crypto";
import { FrameStateIdSchema, type FrameState, type PinnedStateKind, PinnedStateKindSchema, type StateRecipe, StateRecipeSchema } from "@inspa/protocol";

/** Most pinned states one screen keeps. */
export const MAX_SCREEN_PINS = 8;
/** Longest pin name kept (the state chip shows the first 40). */
export const MAX_PIN_NAME = 120;

export interface WorkspacePin {
  id: string;
  name: string;
  kind: PinnedStateKind;
  route: string;
  recipe: StateRecipe;
}

const PIN_ID = /^pin-[a-z0-9_-]{1,60}$/;

/** Whether `id` is a pin's id (`pin-…`, a valid frame state id). */
export function isPinId(id: string): boolean {
  return PIN_ID.test(id) && FrameStateIdSchema.safeParse(id).success;
}

/** A new pin id: `pin-<slug of the name>-<6 hex>`. */
export function newPinId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `pin-${slug ? `${slug}-` : ""}${randomBytes(3).toString("hex")}`;
}

/** One pin from untrusted JSON, or null. */
export function parsePin(v: unknown): WorkspacePin | null {
  if (!v || typeof v !== "object") return null;
  const p = v as Record<string, unknown>;
  if (typeof p.id !== "string" || !isPinId(p.id)) return null;
  if (typeof p.name !== "string" || !p.name.trim() || /[\n\r]/.test(p.name)) return null;
  if (typeof p.route !== "string" || !p.route.startsWith("/") || p.route.startsWith("//")) return null;
  const kind = PinnedStateKindSchema.safeParse(p.kind ?? "modal");
  const recipe = StateRecipeSchema.safeParse(p.recipe);
  if (!kind.success || !recipe.success) return null;
  return { id: p.id, name: p.name.trim().slice(0, MAX_PIN_NAME), kind: kind.data, route: p.route, recipe: recipe.data };
}

/** A screen's `pinned` from untrusted JSON: well-formed pins, ids not in `taken` (filled as it goes), at most 8. */
export function parsePins(v: unknown, taken: Set<string> = new Set()): WorkspacePin[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: WorkspacePin[] = [];
  for (const raw of v) {
    if (out.length === MAX_SCREEN_PINS) break;
    const pin = parsePin(raw);
    if (!pin || taken.has(pin.id)) continue;
    taken.add(pin.id);
    out.push(pin);
  }
  return out.length ? out : undefined;
}

/** A pin as the frame state its report lists: it opens over `recipe.state`, or `live` when that is null. */
export function pinToFrameState(pin: WorkspacePin): FrameState {
  return {
    id: pin.id,
    name: pin.name.slice(0, 40).trim() || "Pinned",
    kind: pin.kind,
    source: { from: "pinned", base: pin.recipe.state ?? "live", recipe: pin.recipe },
  };
}
