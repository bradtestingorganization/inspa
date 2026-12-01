/** Overlay protocol: calls no fixture answered (DA-6, master doc › Architecture 3 · Data without a backend). */

import { z } from "zod";
import { VersionSchema } from "./version.js";

/** What the data service worker posts to its page for an unanswered call (`GAP_EVENT` of `@inspa/data`; a test keeps them equal). */
export const DATA_GAP_EVENT = "inspa:data-gap";
/** The most gaps one message lists. */
export const DATA_GAPS_MAX = 50;

/** One call the frame made that no fixture answers. */
export const DataGapSchema = z.object({
  /** The matcher's stem: `GET api.invoices`, `gql.GetCustomers`, `trpc.invoices.list`. */
  key: z.string().min(1).max(500),
  method: z.string().min(1).max(16),
  /** Path and query, the origin stripped. */
  path: z.string().max(2000),
  /** The empty answer the worker gave is a list. */
  list: z.boolean(),
  /** Only a Live URL can answer it (Firebase, WebSockets). */
  needsLive: z.boolean().optional(),
});
export type DataGap = z.infer<typeof DataGapSchema>;

/**
 * App → UI: every call this page load made that no fixture answered, first seen first (a full list each time, so the
 * editor replaces what it had). Posted when a new one is seen, to the origin that said `inspa:hello`. A page load
 * starts over with `inspa:ready`.
 */
export const DataGapsMessageSchema = z.object({
  type: z.literal("inspa:data-gaps"),
  version: VersionSchema,
  gaps: z.array(DataGapSchema).max(DATA_GAPS_MAX),
});
export type DataGapsMessage = z.infer<typeof DataGapsMessageSchema>;

/** This family's messages by direction: `./index.ts` builds `OverlayToUiMessage` from this. */
export const DataGapsToUiMessageSchema = DataGapsMessageSchema;
export type DataGapsToUiMessage = z.infer<typeof DataGapsToUiMessageSchema>;
