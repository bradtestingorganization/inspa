/**
 * The two frame-state constants the overlay's state recipe (`overlay/state-recipe.ts`) and the frame-state contract
 * (`frame-states.ts`) share (#440; master doc › Canvas screens › E04 Frames › FR-3, FR-10). They live here so that
 * `frame-states.ts` can import the recipe without the two modules importing each other.
 */

import { z } from "zod";

/** Most clicks and keys a pinned state replays to reopen its modal or drawer (wizard step 3 is three or four). */
export const MAX_PIN_STEPS = 8;

/** A state id, unique within its frame: `default`, `empty`, `pin-new-invoice`. */
export const FrameStateIdSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
