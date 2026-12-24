import type { IncomingMessage, ServerResponse } from "node:http";
import { createEditApi, type EditApiOptions } from "./edit-api.js";
import { createReplaceTextApi } from "./replace-text-api.js";
import { createSwapApi } from "./swap-api.js";
import { createSlotApi } from "./slot-api.js";
import { createReplaceImageApi } from "./replace-image-api.js";
import { createAddVariantApi } from "./add-variant-api.js";
import { createRevertElementApi } from "./revert-element-api.js";
import { createSelectionColoursApi } from "./selection-colours-api.js";
import { createTokenRenameApi } from "./token-rename-api.js";
import { createStyleEditApi } from "./style-edit-api.js";
import { createLibraryApi } from "./library-api.js";
import { createSkillsApi } from "./skills-api.js";
import { createMcpServersApi } from "./mcp-servers-api.js";
import { createRemoveApi } from "./remove-api.js";
import { createMotionApi } from "./motion-api.js";
import { createTailwindApi } from "./tailwind-api.js";
import { createNewTokenApi } from "./token-new-api.js";
import { createIconsApi } from "./icons-api.js";
import { createSetAttrApi } from "./set-attr-api.js";
import { createIntentionalApi } from "./intentional-api.js";
import { createProposalsApi } from "./proposals-api.js";
import { createSystemApi } from "./system-api.js";
import { createBlankDraftApi } from "./prototypes.js";
import { createSketchDraftsApi } from "./sketch-drafts-api.js";
import { createExploreDraftsApi } from "./explore-drafts-api.js";
import { createDraftSceneApi } from "./draft-scene-api.js";
import { createDecisionsApi } from "./decisions-api.js";
import { createRouteWireApi } from "./route-wire-api.js";
import { createTextEditApi } from "./edit-routes/text-edit.js";
import { createPropEditApi } from "./edit-routes/prop-edit.js";
import { createInsertMoveApi } from "./edit-routes/insert-move.js";
import { createWrapApi } from "./edit-routes/wrap.js";
import { createDetachApi } from "./edit-routes/detach.js";
import { createAssetsApi } from "./edit-routes/assets.js";
import { createTokensEditApi } from "./edit-routes/tokens.js";
import { createUsagesApi } from "./edit-routes/usages.js";
import { createUndoApi } from "./edit-routes/undo.js";
import { guardEditRoutes } from "./source-rev.js";

/** A route handler: returns true when it handled (answered) the request. */
export type EditRoute = (req: IncomingMessage, res: ServerResponse, path: string) => boolean;

/** Builds one group of edit-API routes from the server's `edit` options. */
export type EditRouteFactory = (opts: EditApiOptions) => EditRoute;

/**
 * Registry of deterministic-edit tool routes (#552). `startServer` builds every factory from
 * `opts.edit` (only when editing is enabled) and tries them in this order.
 *
 * The routes split out of edit-api.ts (#957) live in `edit-routes/` and share its busy flag, undo
 * point and history through `editState(opts)` (edit-routes/shared.ts).
 *
 * ADDING A TOOL: put its routes in their own `packages/cli/src/<tool>-api.ts` exporting a
 * `create<Tool>Api(opts: EditApiOptions)` factory, import it above, and append ONE line at the
 * end of this array; don't edit server.ts. Two PRs that each append here merge cleanly: this file
 * is `merge=union` in product/.gitattributes (both sides' added lines are kept), and the test
 * checks there are no duplicates. Keep it to imports and one-line entries so union stays safe.
 * Routes that need other options (export-image, canvas-shot) stay wired in server.ts.
 */
export const EDIT_ROUTES: readonly EditRouteFactory[] = [
  createEditApi, // POST /api/edit, cancel, /api/prototypes, the thread
  createTextEditApi, // GET /api/text, POST /api/text-edit (#236)
  createPropEditApi, // GET /api/props, POST /api/prop-edit (#212), POST /api/link (#437)
  createInsertMoveApi, // insert (#339), move (#340), structure (#381), create-component (#408)
  createWrapApi, // wrap (#367), unwrap (#491)
  createAssetsApi, // /api/assets (#296), /api/fonts (#341)
  createTokensEditApi, // make-token (#409), tokens/value (#423)
  createUsagesApi, // GET /api/usages (#118)
  createUndoApi, // POST /api/undo (#205)
  createReplaceTextApi, // Find and replace text (#402)
  createSwapApi, // Swap component (#405)
  createReplaceImageApi, // Replace image (#410)
  createAddVariantApi, // Add variant (#455)
  createRevertElementApi, // Reset element to session start (#470)
  createSelectionColoursApi, // Selection colours (#515)
  createTokenRenameApi, // Rename a token (#454)
  createTailwindApi, // Tailwind class edits (#732)
  createStyleEditApi, // Direct write into the element's own CSS rule (#1373)
  createMotionApi, // Motion in source: GET/POST /api/motion (MO-2, #1533)
  createNewTokenApi, // New token from the Tokens tab (#494)
  createIconsApi, // Icon picker (#473)
  createSetAttrApi, // Add label (#505)
  createDetachApi, // POST /api/detach: detach instance (#495)
  createIntentionalApi, // Mark as intentional (#1376)
  createSlotApi, // Slots: GET /api/slots, POST /api/slot-edit (audit gap #2)
  createProposalsApi, // Component proposals in Scratch: /api/proposals (Ink)
  createSystemApi, // Design system health and one-click fixes: /api/system/audit, /api/system/fix
  createBlankDraftApi, // Blank-canvas drafts: /api/drafts/blank, /api/drafts/<name>/arrangement (#227)
  createSketchDraftsApi, // "Make this" on sketch marks: /api/sketch-drafts (#449)
  createExploreDraftsApi, // Explore drafts on refs/inspa/explore: /api/explore-drafts (#656)
  createDecisionsApi, // Decision memory: GET /api/decisions (#657)
  createRouteWireApi, // Add a route to the app's router: POST /api/routes/add (SR-5, #1141)
  createLibraryApi, // The project's own library: /api/library/*
  createSkillsApi, // The project's skills: /api/skills/*
  createMcpServersApi, // The MCP servers added to the chat: /api/mcp-servers/*
  createRemoveApi, // Delete a page, a prototype or a component: /api/remove
  createDraftSceneApi, // A draft's drawing in its canvas document: /api/draft-scene (#1150)
];

/**
 * Instantiate every registered edit route and return one handler that tries each in order.
 * Each request runs in an edit-request context (#1422, ./source-rev.ts): the selection tokens its
 * locations came with are bound to them there, and core's one resolver (`resolveSource`), which
 * every helper that writes by location uses, holds each location to the file on disk. A route
 * added to the registry is inside it without doing anything.
 */
export function createEditRoutes(opts: EditApiOptions, factories: readonly EditRouteFactory[] = EDIT_ROUTES): EditRoute {
  return guardEditRoutes(factories.map((make) => make(opts)));
}
