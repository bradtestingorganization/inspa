/** The frame URL's state parameter: `FRAME_STATE_PARAM` of `@inspa/protocol/overlay/constants`, copied so the worker never imports the protocol for it (a test keeps them equal). */
export const FRAME_STATE = "__inspa_state";
/** The daemon's fixtures endpoint for the worker, and the header that carries the session token (DA-1). */
export const FIXTURES_PATH = "/__inspa/data/fixtures";
export const TOKEN_HEADER = "x-inspa-token";
/** The worker's script (the token is `?t=`); the overlay registers it with scope `/`. */
export const WORKER_PATH = "/__inspa/data/sw.js";
/** The worker's report of an unanswered call, posted to the page (the overlay relays it as `inspa:data-gaps`). */
export const GAP_EVENT = "inspa:data-gap";
/** The daemon's pass-through to the Live URL: `?p=<path and query>`, the request's method, content type and body. */
export const LIVE_PATH = "/__inspa/data/live";
