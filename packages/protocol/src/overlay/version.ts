/** The overlay protocol's version. Every message carries it; see `./index.ts` for the rules. */

import { z } from "zod";

export const PROTOCOL_VERSION = 1 as const;

/** The `version` field of every message. */
export const VersionSchema = z.literal(PROTOCOL_VERSION);
