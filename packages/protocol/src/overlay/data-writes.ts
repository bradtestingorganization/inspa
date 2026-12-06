/** Overlay protocol: edited data, Reset data and Slow (DA-7, master doc › Architecture 3 · Data without a backend). */

import { z } from "zod";
import { VersionSchema } from "./version.js";

/** What the data service worker posts to its page after a write (`WRITE_EVENT` of `@inspa/data`; a test keeps them equal). */
export const DATA_WRITE_EVENT = "inspa:data-write";
/** The most collections one message carries. */
export const DATA_DIRTY_MAX_FILES = 50;

/** One edited collection: the fixture it came from (`GET api.invoices`) and its rows as they are now. */
export const DataDirtyFileSchema = z.object({ key: z.string().min(1).max(500), body: z.unknown() });
export type DataDirtyFile = z.infer<typeof DataDirtyFileSchema>;

/**
 * App → UI: the frame's data was changed by the app's own writes (POST, PUT, PATCH, DELETE are answered from an
 * in-memory copy of the fixtures). `count` writes so far this page load (0: reset); `files` the edited collections,
 * which "Save as state" writes into a state folder. Nothing is on disk until then.
 */
export const DataDirtyMessageSchema = z.object({
  type: z.literal("inspa:data-dirty"),
  version: VersionSchema,
  count: z.number().int().min(0),
  files: z.array(DataDirtyFileSchema).max(DATA_DIRTY_MAX_FILES),
});
export type DataDirtyMessage = z.infer<typeof DataDirtyMessageSchema>;

/** UI → app: drop this frame's in-memory writes (the UI then loads the frame again). */
export const DataResetMessageSchema = z.object({ type: z.literal("inspa:data-reset"), version: VersionSchema });
export type DataResetMessage = z.infer<typeof DataResetMessageSchema>;

/** UI → app: Slow on adds 1.5 s to every request the worker answers for this frame (kept for the page's session). */
export const DataSlowMessageSchema = z.object({ type: z.literal("inspa:data-slow"), version: VersionSchema, on: z.boolean() });
export type DataSlowMessage = z.infer<typeof DataSlowMessageSchema>;

export const DataWritesToUiMessageSchema = DataDirtyMessageSchema;
export const DataWritesToOverlayMessageSchema = z.discriminatedUnion("type", [DataResetMessageSchema, DataSlowMessageSchema]);
