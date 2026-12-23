/** Overlay protocol: request holds (loading / error / network states). */

import { z } from "zod";
import { REQUEST_HOLD_MODES } from "./constants.js";
import { VersionSchema } from "./version.js";

/**
 * Forced request states (#307): the overlay holds the page's same-origin `fetch`
 * calls (Loading) or answers them with an error (Request error: a 500, or a
 * network error), so a designer can see and design those states with no app
 * changes. The state lives in the app's URL as `?__inspa_requests=<mode>`
 * (plus `__inspa_requests_match=<filter>`), so it survives a reload, is
 * recorded on every session step's route, and step screenshots are shot in it.
 * The UI switches it with `inspa:request-hold`; the overlay reloads the page
 * so its data is fetched again (switching Loading off just releases the held
 * requests) and reports `inspa:requests` whenever the count changes.
 */
export const RequestHoldModeSchema = z.enum(REQUEST_HOLD_MODES);
export type RequestHoldMode = z.infer<typeof RequestHoldModeSchema>;

export const RequestHoldSchema = z.object({
  /** `loading`: hold until switched off. `error`: answer with a 500. `network`: fail like a dropped connection. */
  mode: RequestHoldModeSchema,
  /** Only requests whose URL contains this (or matches it as a glob with `*`). Empty/absent: all same-origin requests. */
  match: z.string().optional(),
});
export type RequestHold = z.infer<typeof RequestHoldSchema>;

/** UI → app (#307): force (or with null, stop forcing) a request state on the page. */
export const RequestHoldMessageSchema = z.object({
  type: z.literal("inspa:request-hold"),
  version: VersionSchema,
  hold: RequestHoldSchema.nullable(),
});
export type RequestHoldMessage = z.infer<typeof RequestHoldMessageSchema>;

/** App → UI (#307): the forced request state, how many requests it holds right now, and the requests seen on this page. */
export const RequestsMessageSchema = z.object({
  type: z.literal("inspa:requests"),
  version: VersionSchema,
  hold: RequestHoldSchema.nullable(),
  held: z.number(),
  /** Same-origin request paths (path + query) this page made, newest last, at most 20: suggestions for the filter. */
  seen: z.array(z.string()),
  /** How many requests the forced state has held or failed on this page; absent while none is forced. */
  caught: z.number().optional(),
});
export type RequestsMessage = z.infer<typeof RequestsMessageSchema>;

/** This family's messages by direction: `./index.ts` builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export const RequestsToUiMessageSchema = RequestsMessageSchema;
export type RequestsToUiMessage = z.infer<typeof RequestsToUiMessageSchema>;
export const RequestsToOverlayMessageSchema = RequestHoldMessageSchema;
export type RequestsToOverlayMessage = z.infer<typeof RequestsToOverlayMessageSchema>;
