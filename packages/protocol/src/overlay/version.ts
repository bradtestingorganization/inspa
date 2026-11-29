/** The overlay protocol's version. Every message carries it; see `./index.ts` for the rules. */

import { z } from "zod";
import { PROTOCOL_VERSION } from "./constants.js";

/** The `version` field of every message. */
export const VersionSchema = z.literal(PROTOCOL_VERSION);
