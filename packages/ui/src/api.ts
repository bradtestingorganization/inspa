/**
 * The UI's API client, as a barrel (#542). The code lives in `./api/<feature>.ts`:
 * add a new client call (its types, parser, `XxxApi` method and implementation) to the
 * matching feature module, or a new `api/<feature>.ts` wired into `api/client.ts`.
 * Don't add code here: this file only re-exports, so parallel PRs don't collide on it.
 */
export { ApiError, STALE_SOURCE } from "./api/http.js";
export * from "./api/client.js";
export * from "./api/setup.js";
export * from "./api/edit.js";
export * from "./api/session.js";
export * from "./api/notes.js";
export * from "./api/prototypes.js";
export * from "./api/tokens.js";
export * from "./api/styles.js";
export * from "./api/labels.js";
export * from "./api/assets.js";
export * from "./api/components.js";
export * from "./api/text.js";
export * from "./api/props.js";
export * from "./api/structure.js";
export * from "./api/images.js";
export * from "./api/canvas.js";
export * from "./api/recipes.js";
export * from "./api/tailwind.js";
export * from "./api/settings.js";
export * from "./api/controls.js";
export * from "./api/icons.js";
export * from "./api/tickets.js";
export * from "./api/proposals.js";
export * from "./api/static-handoff.js";
export * from "./api/workspaces.js";
