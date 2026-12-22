/**
 * Requests checked against the command schemas of `@inspa/protocol` (#11, part 2): the router's second
 * middleware, after the session guard.
 *
 * This slice checks the reads: a `GET` (or `HEAD`) whose path is a described command has its query string
 * parsed with that command's `request` schema, and a query the schema refuses is answered here, before any
 * handler runs, with the reply the routes already give a missing parameter:
 * `400 { ok: false, error, reason: "invalid-request" }`. A request the schemas do not describe goes on as it is.
 *
 * Writes (#11, part 3) are checked for the commands on {@link CHECKED_WRITES}: the check reads the body off the Node
 * stream (up to {@link MAX_CHECKED_BODY} bytes), parses it with the command's `request` schema, and hands the same
 * bytes to the handler through `stashBody` (http.ts), so the handler's own `readBody` still applies its byte limit,
 * its JSON errors and its defaults. A body that is not JSON, or over the cap, is not judged here: the handler answers
 * it as it always has. An empty (or whitespace-only) body is judged as what its handler reads it as: `{}` for the
 * commands on {@link EMPTY_AS_OBJECT}, whose handlers save an empty body as `{}`; for the others the handler's
 * `readJsonBody` refuses it with its own `BAD_JSON_MESSAGE`, so it is left to them. This is the bridge to the end state (each area a Hono handler given the parsed
 * body): a command joins the list only once its handler reads its body through `readBody`/`readJsonBody` of
 * http.ts, since a handler that reads the stream itself would wait for a body the check has already taken.
 *
 * The query is read the way the handlers read it, `URLSearchParams.get`: the first value of a repeated name, and an
 * empty value counts as no value. The check only refuses; the handlers still read the query and body themselves.
 */
import type { IncomingMessage } from "node:http";
import {
  AnswerRunRequestSchema,
  AskRunRequestSchema,
  approveRunCommand,
  dataGenerateCommand,
  dataRegenerateCommand,
  findCommand,
  frameStatePinCommand,
  frameStateShowCommand,
  frameStateUnpinCommand,
  rejectRunCommand,
  setFixturesModeCommand,
  startFixturesRecordCommand,
  stopFixturesRecordCommand,
  ResolveRunRequestSchema,
  type Command,
  type HttpMethod,
} from "@inspa/protocol";
import type { MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { ADD_ASSET_BODY_MAX, ADD_ASSET_REFUSALS } from "./edit-routes/asset-body.js";
import { ADD_FONT_BODY_MAX, ADD_FONT_REFUSALS } from "./edit-routes/font-body.js";
import { INSERT_REFUSALS } from "./edit-routes/insert-body.js";
import { EDIT_RUN_REFUSALS } from "./edit-routes/request.js";
import { MAX_EDIT_BODY } from "./edit-routes/shared.js";
import { EXPLORE_REFUSALS } from "./explore-drafts-api.js";
import { JSON_HEADERS, type NodeEnv } from "./guard.js";
import { GUEST_REFUSALS } from "./guest-runs.js";
import { HANDOFF_REFUSALS } from "./handoff-body.js";
import { HOME_FOLDER_REFUSALS } from "./home-api.js";
import { stashBody, takeStashedBody, type StashedBody } from "./http.js";
import { PICK_TAKE_REFUSALS } from "./pick-take-body.js";
import { DRAFTS_LOCATION_REFUSALS } from "./routes/drafts-location.js";
import { REPLACE_IMAGE_BODY_MAX, REPLACE_IMAGE_REFUSALS } from "./replace-image-body.js";
import { RECIPE_REFUSALS } from "./routes/recipes.js";
import { SCRATCH_IMAGE_BODY_MAX, SCRATCH_IMAGE_REFUSALS } from "./routes/scratch-images.js";
import { SELECTION_REFUSALS } from "./selection-api.js";
import { SESSION_HANDOFF_BODY_MAX, SESSION_HANDOFF_REFUSALS } from "./session-handoff-body.js";
import { STATIC_HANDOFF_BODY_MAX, STATIC_HANDOFF_REFUSALS } from "./routes/static-handoff.js";

/** The session writes on {@link CHECKED_WRITES}: session-state.ts reads an empty body of each as `{}`. */
const SESSION_WRITES = [
  "session.undo",
  "session.redo",
  "session.goto",
  "session.drop",
  "session.revert",
  "session.new",
  "session.rename",
  "session.fork",
  "session.switch",
  "session.checkpoint",
  "session.discard",
  "session.star",
  "session.addNote",
  "session.updateNote",
  "session.deleteNote",
  "session.syncNotes",
] as const;

/**
 * The writes whose bodies are checked. Each one's body reaches its handler's readBody as the stashed copy: either
 * directly (the project routes use http.ts `readJsonBody`), or through the edit routes' stand-in (source-rev.ts
 * `guardEditRoutes` takes the stash and feeds it on). Each has a limit at or under {@link MAX_CHECKED_BODY}, and
 * its schema accepts every body its tests send. A write whose route reads more than the cap is read up to that route's
 * own limit ({@link CHECKED_BODY_LIMITS}). Not yet here: areas whose schema is stricter than the route's own reply, which need a decision per
 * area (`handoff.fileTicket`, whose draft schema is stricter than core on purpose: core cuts a long field and keeps the
 * first 30 findings, so the check would refuse a ticket that files today; the proposals, whose PascalCase name would turn core's 422 `invalid-name` into this 400; the blank drafts, whose routes
 * answer `invalid-name`, `invalid-placement` and `too-many` themselves), and the writes whose schema has a record
 * keyed by what was sent, where a refusal would name a sent key (#1572): a blank draft's `props` and a new explore
 * draft's `files` (also up to 100 MB, over the cap). An explore pick's `reasons`, a shared selection's `revs`
 * (`presence.select`), an insert's `props` (`edit.insert`) and a take pick's `rejected` (`edit.pickPrototypeTake`) are
 * such records too; they are checked, and refused in
 * their route's words through {@link ROUTE_REFUSALS}, which never name a key.
 */
export const CHECKED_WRITES: ReadonlySet<string> = new Set([
  "project.saveSettings",
  "project.saveAgentProvider",
  "project.saveControls",
  "project.saveWorkspace",
  "tokens.rename",
  "components.swap",
  "components.editSlot",
  "edit.style",
  "edit.setAttr",
  "edit.replaceText",
  "edit.revertElement",
  "edit.selectionColours",
  "edit.intentional",
  "edit.markIntentional",
  "canvas.frame-status.report",
  // The routes that read their body with edit-routes/shared.ts `readBody`, which takes the stashed copy too (#12).
  "edit.textEdit",
  "edit.move",
  "edit.structure",
  "edit.wrap",
  "edit.unwrap",
  "edit.link",
  "components.setProp",
  "components.detach",
  "components.create",
  "tokens.setValue",
  // The routes whose private `for await` readers moved onto http.ts `readBody` (#12). Their schemas refuse a few
  // values the handlers used to drop or pass on: a `kind` outside `[a-z-]{1,32}`, a non-string `token`, `state` or
  // `direct`, and a whitespace-only tailwind `src` (core then answered 422). No client sends one.
  "edit.tailwindEdit",
  "edit.swapIcon",
  "tokens.create",
  // Add a route (SR-5, #1141): route-wire-api.ts reads with http.ts `readBody`, which takes the stash.
  "project.addRoute",
  // The live-frame lease (frame-snapshots.ts): its route reads with http.ts `readJsonBody` (4,000 bytes) and parses
  // with these same schemas, so only the error's wording changes (`<name>: invalid request: …`) (#12).
  "frames.live.acquire",
  "frames.live.renew",
  "frames.live.release",
  // Make it real for an explore draft (explore-drafts-api.ts reads with edit-routes/shared.ts `readBody`, which takes
  // the stash). An empty body is still the handler's `{ to: "draft" }`; a JSON `null`, which the handler read the
  // same way, is now refused. No client sends one (#12).
  "canvas.makeExploreDraftReal",
  // Starting a session from an issue (#12): its schema holds the same rules as routes/tickets.ts `start`, so the same
  // bodies are refused with the same 400 `invalid-request`. Only the words change, to the check's
  // `handoff.startFromTicket: invalid request: …`. The editor sends the issue's own number, title and url.
  "handoff.startFromTicket",
  // Home folders (#12): make one, rename one or file an item (home-api.ts reads with edit-routes/shared.ts `readBody`,
  // which takes the stash). A refusal is the route's own, through ROUTE_REFUSALS. The DELETE takes its `id` from the
  // query, so it is not here.
  "project.createHomeFolder",
  "project.updateHomeFolder",
  // Saving a recipe and where drafts live (#12): routes/recipes.ts and routes/drafts-location.ts read with http.ts
  // `readJsonBody`. A refusal is the route's own, through ROUTE_REFUSALS, so the bodies drafts-sync.test.ts and
  // recipes-api.integration.test.ts send get the same replies. POST to drafts-location, the route's alias, is no command.
  "project.saveRecipe",
  "project.saveDraftsLocation",
  // The design session's history actions and notes writes (session-state.ts `readJson`, now on http.ts `readBody`)
  // (#12). Their schemas hold the handlers' rules, so the same bodies are refused with the same 400
  // `invalid-request`; the words become the check's (`session.goto: invalid request: …`). A few values the handlers
  // used to ignore are refused now: a non-string `name` on new and fork, `id` on rename and fork, and `component` on
  // a note. No client sends one. A range the schema can't know (a step past the last one) is still the handler's.
  ...SESSION_WRITES,
  // Saying where you are in the presence room (routes/presence.ts reads with http.ts `readJsonBody`, 20,000 bytes,
  // empty as `{}`) (#12). The schema is stricter than the relay on purpose (protocol's presence.ts): a malformed
  // `cursor`, `view` or `focus`, which the relay passed on for Cloud to ignore, is now refused 400; and a body without
  // a `relay` string (an empty one, `{}`, `null`), which the relay answered 410 "reconnect", is now the check's 400.
  // The UI posts only once `hello` gave it a relay, with the shapes the schema describes. An unknown relay is still
  // the relay's 410.
  "presence.update",
  // Publishing a share-link snapshot (share-snapshot-api.ts reads with http.ts `readJsonBody`, 256 KiB, then parses
  // with this same schema), so only the words change, from `share.snapshot.publish: …` to the check's (#12).
  "share.snapshot.publish",
  // Sharing the selected element (selection-api.ts reads with http.ts `readJsonBody`, 64 KiB; an empty body is its
  // BAD_JSON_MESSAGE, so it is not on EMPTY_AS_OBJECT) (#12). Its schema's `revs` is keyed by the file names sent, so a
  // refusal is the route's own, through ROUTE_REFUSALS (`SELECTION_REFUSALS`): the same bodies get the same 400
  // `{ ok: false, error }` in one of the route's fixed sentences, and no sent file name. POST, the route's alias, is no command.
  "presence.select",
  // The run cards' verbs (#12): approve or reject a held run, answer a run's question, pick on a merge or failure card
  // (edit-api.ts reads all four with edit-routes/shared.ts `readBody`, which takes the stash; an empty body as `{}`).
  // A refusal is the route's own, through ROUTE_REFUSALS (RUN_REFUSALS below), so the bodies the routes' tests send get
  // the same replies. Only one kind of body gets other words: an approve or reject `id` that is a string but no run id
  // (RunIdSchema, the same rule as core held-runs.ts `ID_RE`). It is still 400 `invalid-request`, but in the check's
  // words, which name the rule, not core's `Not a run id: "<id>"`, which quoted the id sent (#1572).
  "runs.approve",
  "runs.reject",
  "runs.answer",
  "runs.resolve",
  // A run's question to the designer (MCP `ask_designer`; edit-api.ts reads it with the run cards' verbs, an empty body
  // as `{}`, and parses it with this same schema), so a refusal is the route's own, through RUN_REFUSALS (#12).
  "runs.ask",
  // A guest's command, relayed by Cloud (guest-runs.ts reads with edit-routes/shared.ts `readBody`, up to
  // MAX_EDIT_BODY for a run's reference images, an empty body as `{}`, and parses with this same schema). A refusal is
  // the route's own 400 `bad-envelope`, through ROUTE_REFUSALS (`GUEST_REFUSALS`), and its body is read up to the
  // route's own limit ({@link CHECKED_BODY_LIMITS}) (#12). Not here: `runs.guestHostLeft`, whose route reads no body
  // (checking it would only refuse bodies it ignores), and `runs.followUp`, which has no route yet (not in COMMANDS).
  "runs.guestCommand",
  // Storing a Scratch reference image (routes/scratch-images.ts reads with http.ts `readJsonBody`, up to
  // SCRATCH_IMAGE_BODY_MAX for an 8 MB image in base64, an empty body as `{}`). Its body is read up to the route's own
  // limit ({@link CHECKED_BODY_LIMITS}). A refusal is the route's own, through ROUTE_REFUSALS (`SCRATCH_IMAGE_REFUSALS`):
  // no `data` string is its 400 `{ error }`; a `data` string the schema refuses (not plain base64, over 8 MB) is still
  // the route's to judge, so core keeps saying what is wrong with the image (#12).
  "canvas.addScratchImage",
  // Replace image (replace-image-api.ts reads with http.ts `readJsonBody`, up to REPLACE_IMAGE_BODY_MAX for a 2 MB
  // upload in base64; an empty body is its BAD_JSON_MESSAGE, so it is not on EMPTY_AS_OBJECT). Its body is read up to
  // the route's own limit ({@link CHECKED_BODY_LIMITS}). A refusal is the route's own, through ROUTE_REFUSALS
  // (`REPLACE_IMAGE_REFUSALS`, the same reader the route uses): no `target`, both or neither of `asset` and `upload`
  // get the route's 400 sentence. An `asset` that is no image path, or an `upload` the schema refuses, is still the
  // route's and core's to judge (core's 422 says what is wrong with the image), and a bad `route` is still dropped (#12).
  "edit.replaceImage",
  // Add font (edit-routes/assets.ts reads with edit-routes/shared.ts `readBody`, up to ADD_FONT_BODY_MAX for a 5 MB
  // font file in base64; an empty body is its "Body must be JSON" 400, so it is not on EMPTY_AS_OBJECT). Its body is
  // read up to the route's own limit ({@link CHECKED_BODY_LIMITS}). A refusal is the route's own, through
  // ROUTE_REFUSALS (`ADD_FONT_REFUSALS`, core's `parseAddFont`, the reader the route uses): a body core refuses gets
  // the route's 400 sentence; one core takes (an unknown `category` it drops) is still the route's (#12).
  "tokens.addFont",
  // Add asset, asset drop's "Add to <folder>" (edit-routes/assets.ts reads with edit-routes/shared.ts `readBody`, up to
  // MAX_EDIT_BODY; an empty body is its "Body must be JSON" 400, so it is not on EMPTY_AS_OBJECT). Its body is read up
  // to the route's own limit ({@link CHECKED_BODY_LIMITS}). A refusal is the route's own, through ROUTE_REFUSALS
  // (`ADD_ASSET_REFUSALS`, core's `parseAssetUpload`, the reader the route uses): a body core refuses gets the route's
  // 400 sentence; one core takes (a `name` that is not a string) is still the route's, as is what only `prepareAsset`
  // judges (an empty file, an unsafe SVG) (#12).
  "edit.addAsset",
  // The older Pick and hand off (#12): api.ts reads its body with `readJson` (http.ts `readBody`, 1,000,000 bytes, an
  // empty body is `{}`). A refusal is the route's own, through ROUTE_REFUSALS (`HANDOFF_REFUSALS`, handoff-body.ts,
  // the rule the route uses): a missing or non-string `id` gets the route's 400 `{ error }`. Anything else the schema
  // refuses (a `null` note the route reads as none, a non-string `prompt` the route refuses after its 404 for an
  // unknown option) is still the route's to answer. One order changes: a bad `id` sent while another hand-off or a
  // regenerate runs now gets the 400 before the route's 409; the editor always sends the option's id.
  "handoff.variant",
  // Send to engineers, an HTML/CSS project's hand-off (routes/static-handoff.ts reads with http.ts `readJsonBody`, up to
  // STATIC_HANDOFF_BODY_MAX, an empty body as `{}`). Its body is read up to the route's own limit
  // ({@link CHECKED_BODY_LIMITS}), so a body over it is still the route's 413. A refusal is the route's own, through
  // ROUTE_REFUSALS (`STATIC_HANDOFF_REFUSALS`, the rule the route itself runs): no title, then a `to` that is no
  // `owner/name`, get its 400 `{ error }`. What the schema refuses but the route drops (an unknown `mode`, a `notes`, page
  // note or `noSend` of another type) is still the route's, so a page note's path is never quoted back (#1572). The check
  // runs before the route looks at the project, so a refused body sent to a project that is not HTML/CSS now gets the
  // 400 instead of the route's 409; the editor shows Send to engineers only on an HTML/CSS project (#12).
  "handoff.sendStatic",
  // Hand off the design session (api.ts reads its body with `readJson`, http.ts `readBody`, 1,000,000 bytes, an empty
  // body as `{}`). A refusal is the route's own, through ROUTE_REFUSALS (`SESSION_HANDOFF_REFUSALS`,
  // session-handoff-body.ts, the rules the route itself runs): a bad `exclude`, `commitPerStep`, `notes`,
  // `flowReports`, `prototypes` shape or `excludeNotes` gets its 400 `{ error }`. What the schema refuses but the route
  // takes (a `null` note, a report `summary` that is no object, a malformed report past the ones the route keeps) is
  // still the route's, as is a prototype whose path or route the route refuses in words that quote it (#1572). The
  // check runs before the route looks at the session, so a refused body now gets the 400 before the route's 501 (no
  // sessions) or 409 (no step yet, an edit running); the editor sends the shapes the schema describes. The route now
  // reads the whole body before it asks whether each excluded step is one of the session's, so a body with both an
  // unknown step and a bad field gets the field's 400, not "No step n" (#12).
  "handoff.session",
  // Picking one explore draft over the others and bringing several back (explore-drafts-api.ts reads both with
  // edit-routes/shared.ts `readBody`, which takes the stash). A refusal is the route's own, through ROUTE_REFUSALS
  // (`EXPLORE_REFUSALS`, the route's own `parsePickRequest` and `parseRestoreRequest`): the same bodies get the same 400
  // `{ ok: false, error, reason: "invalid-request" }`, in fixed sentences, so a pick's `reasons`, keyed by the drafts
  // sent, never has a key quoted back (#1572). An empty pick body is still the route's "Body must be a JSON object";
  // an empty restore body is read as `{}`, which the route refuses in the same words it gave an empty body. One order
  // changes: a refused pick body sent to a path that names no explore draft now gets the 400 before the route's 404;
  // the editor picks only a draft it lists (#12).
  "canvas.pickExploreDraft",
  "canvas.restoreExploreDrafts",
  // Insert from the Library (edit-routes/insert-move.ts reads with edit-routes/shared.ts `readBody`, which takes the
  // stash, up to MAX_BODY, the check's own cap; an empty body is its "Body must be JSON: …" 400, so it is not on
  // EMPTY_AS_OBJECT). A refusal is the route's own, through ROUTE_REFUSALS (`INSERT_REFUSALS`,
  // edit-routes/insert-body.ts, the reader the route itself runs): a body without a `target`, a `where`, a
  // `component: { name, file }`, or with `props` or `children` of another type gets the route's 400 sentence, which
  // never names a sent prop (#1572). A `route` that is no same-origin path, which the schema refuses and the route
  // drops, is still the route's. The route judged the body before its 409 busy, so no order changes (#12).
  "edit.insert",
  // The agent edit, `POST /api/edit` (edit-api.ts `handleEdit` reads with edit-routes/shared.ts `readBody`, which takes
  // the stash, up to MAX_EDIT_BODY for a prompt's reference images; an empty body is its "Body must be JSON: …" 400, so
  // it is not on EMPTY_AS_OBJECT). Its body is read up to the route's own limit ({@link CHECKED_BODY_LIMITS}). A refusal
  // is the route's own, through ROUTE_REFUSALS (`EDIT_RUN_REFUSALS`, edit-routes/request.ts `parseEditBody`, the reader
  // the route itself runs): a body without a `selection.src`, a `prompt`, or with bad images, marks, plan, token or
  // asset gets the route's 400 sentence. What the schema refuses but the route takes or drops (a `route` that is no
  // same-origin path, a selection's extra fields) is still the route's. The parse is the first thing the route does,
  // so no reply order changes (#12).
  "edit.run",
  // Pick a take of a screen draft (proposals-api.ts reads with edit-routes/shared.ts `readBody`, which takes the stash,
  // up to MAX_BODY, the check's own cap; an empty body is its "Body must be JSON" 400, so it is not on EMPTY_AS_OBJECT).
  // A refusal is the route's own, through ROUTE_REFUSALS (`PICK_TAKE_REFUSALS`, pick-take-body.ts, the reader the route
  // itself runs): a body that is no object, or a bad `why`, `rejected`, `criteria` or `votes`, gets the route's 400
  // sentence, which never names a sent `rejected` key (#1572). A `slug` or `take` the schema refuses is still the
  // route's (prototypes.ts `pickTakeRefusal`, which judges them against the drafts on disk). The route judged the body
  // before its 409 busy, so no order changes (#12).
  "edit.pickPrototypeTake",
  // Show, pin or unpin a frame's state (frame-states-api.ts), the proxy's fixtures mode and recording (fixtures-api.ts)
  // and making or remaking sample data (data-api.ts) (#12). Each route reads with http.ts `readJsonBody` (64 KiB, 4 KiB
  // and 64 KiB; data reads an empty body as `{}`) and parses with this same schema, so a refusal is the route's own,
  // through ROUTE_REFUSALS (SAME_SCHEMA_REFUSALS below): the same 400 `{ ok: false, reason: "invalid-request", error:
  // "<command>: <issues>" }`. Each route judged the body before anything else (its 404s and 409s come after), so no
  // order changes.
  frameStateShowCommand.name,
  frameStatePinCommand.name,
  frameStateUnpinCommand.name,
  setFixturesModeCommand.name,
  startFixturesRecordCommand.name,
  stopFixturesRecordCommand.name,
  dataGenerateCommand.name,
  dataRegenerateCommand.name,
]);

/** The route's refusal of an approve or reject body without an `id` (edit-api.ts `handleHeld`). */
export const HELD_ID_REQUIRED = "id is required";
/** The route's refusal of an answer or resolve body that is not an object (edit-api.ts `runsRoute`). */
export const RUN_BODY_NOT_OBJECT = "Body must be a JSON object";

const invalid = (error: string) => ({
  status: 400 as const,
  body: { ok: false, error, reason: "invalid-request" },
});

/** Approve or reject: no `id` string is the route's "id is required"; a string that is no run id names the rule. */
function heldRefusal(command: Command): RouteRefusal {
  return (body) => {
    const id = body && typeof body === "object" ? (body as { id?: unknown }).id : undefined;
    if (typeof id !== "string" || !id) return invalid(HELD_ID_REQUIRED);
    const parsed = command.request.safeParse(body);
    return parsed.success ? undefined : invalid(`${command.name}: invalid request: ${describeIssues(parsed.error)}`);
  };
}

/** Ask, answer or resolve: the route parses with the same schema and refuses in describeIssues' words. */
function runsRouteRefusal(schema: typeof AskRunRequestSchema | typeof AnswerRunRequestSchema | typeof ResolveRunRequestSchema): RouteRefusal {
  return (body) => {
    if (!body || typeof body !== "object") return invalid(RUN_BODY_NOT_OBJECT);
    const parsed = schema.safeParse(body);
    return parsed.success ? undefined : invalid(describeIssues(parsed.error));
  };
}

/**
 * The run cards' refusals, in edit-api.ts's words: 400 `{ ok: false, error, reason: "invalid-request" }`. Kept here,
 * not in edit-api.ts, because edit-api.ts imports this module (describeIssues) and ROUTE_REFUSALS is built on load.
 */
export const RUN_REFUSALS: ReadonlyMap<string, RouteRefusal> = new Map([
  [approveRunCommand.name, heldRefusal(approveRunCommand)],
  [rejectRunCommand.name, heldRefusal(rejectRunCommand)],
  ["runs.answer", runsRouteRefusal(AnswerRunRequestSchema)],
  ["runs.resolve", runsRouteRefusal(ResolveRunRequestSchema)],
  ["runs.ask", runsRouteRefusal(AskRunRequestSchema)],
]);

/** What a {@link sameSchemaRefusal}'s `prepare` returns for a body the route reads in a way the check can't know. */
const HAND_ON = Symbol("hand on");

/**
 * A route that parses its body with its command's own schema and refuses with 400 `{ ok: false, reason:
 * "invalid-request", error: "<command>: <issues>" }` (frame-states-api.ts, fixtures-api.ts, data-api.ts). `prepare` is
 * what the route does to the body before it parses it.
 */
function sameSchemaRefusal(command: Command, prepare: (body: unknown) => unknown = (body) => body): RouteRefusal {
  return (body) => {
    const value = prepare(body);
    if (value === HAND_ON) return undefined;
    const parsed = command.request.safeParse(value);
    if (parsed.success) return undefined;
    return {
      status: 400,
      body: {
        ok: false,
        reason: "invalid-request",
        error: `${command.name}: ${describeIssues(parsed.error)}`,
      },
    };
  };
}

/**
 * fixtures-api.ts parses `body ?? {}`, and gives a body without a `name` the file this run opened, which only it knows
 * (an array body gets one too), so an array is the route's to judge.
 */
const fixturesBody = (body: unknown): unknown => (Array.isArray(body) ? HAND_ON : (body ?? {}));

/**
 * The checked writes whose route parses with the same schema ({@link sameSchemaRefusal}): a frame's states, the proxy's
 * fixtures, sample data. Kept here, not in their route modules, because those import this module (describeIssues) and
 * ROUTE_REFUSALS is built on load.
 */
export const SAME_SCHEMA_REFUSALS: ReadonlyMap<string, RouteRefusal> = new Map([
  ...[frameStateShowCommand, frameStatePinCommand, frameStateUnpinCommand, dataGenerateCommand, dataRegenerateCommand].map(
    (command) => [command.name, sameSchemaRefusal(command)] as const,
  ),
  ...[setFixturesModeCommand, startFixturesRecordCommand, stopFixturesRecordCommand].map(
    (command) => [command.name, sameSchemaRefusal(command, fixturesBody)] as const,
  ),
]);

/**
 * A route's own refusal of a body its command's schema refused: the reply to give, or `undefined` when the route
 * answers that body itself (the check then hands it on like a valid one). For the routes that already refuse in their
 * own words, which their clients and tests read: with an entry here, a checked write refuses the same bodies with the
 * same reply as before the check.
 */
export type RouteRefusal = (body: unknown) => { status: ContentfulStatusCode; body: unknown } | undefined;

/**
 * The checked writes that refuse in their route's words: Home folders (home-api.ts `HOME_FOLDER_REFUSALS`: 400
 * `{ ok: false, error: "invalid-request", reason: <sentence> }`, and a body with `context` left to the route's 422
 * `context-on-folder`), recipes (routes/recipes.ts `RECIPE_REFUSALS`: 400 `{ error: '"name" is required' }` or the
 * prompt's, and a bad `scope` or `checks` left to core's words) and where drafts live (routes/drafts-location.ts
 * `DRAFTS_LOCATION_REFUSALS`: 400 `{ error: "Pick where drafts live: …" }`) and sharing a selection (selection-api.ts
 * `SELECTION_REFUSALS`: 400 `{ ok: false, error: <the route's sentence> }`) and the run cards' verbs ({@link RUN_REFUSALS}:
 * 400 `{ ok: false, error, reason: "invalid-request" }` in edit-api.ts's words) and a guest's command (guest-runs.ts
 * `GUEST_REFUSALS`: 400 `{ ok: false, code: "bad-envelope", error: "Not a guest command: …", reason: "invalid-request" }`)
 * and storing a Scratch image (routes/scratch-images.ts `SCRATCH_IMAGE_REFUSALS`: 400 `{ error: <the route's sentence> }`)
 * and Replace image (replace-image-body.ts `REPLACE_IMAGE_REFUSALS`: 400 `{ ok: false, error, reason: "invalid-request" }`)
 * and Add font (edit-routes/font-body.ts `ADD_FONT_REFUSALS`: the same 400, in core's `parseAddFont` words)
 * and Add asset (edit-routes/asset-body.ts `ADD_ASSET_REFUSALS`: 400 `{ ok: false, error }`, in core's `parseAssetUpload` words)
 * and the older Pick and hand off (handoff-body.ts `HANDOFF_REFUSALS`: 400 `{ error }` for a bad `id`, the route's words)
 * and Send to engineers (routes/static-handoff.ts `STATIC_HANDOFF_REFUSALS`: 400 `{ error: <the route's sentence> }`)
 * and the session hand-off (session-handoff-body.ts `SESSION_HANDOFF_REFUSALS`: 400 `{ error: <the route's sentence> }`)
 * and an explore pick or restore (explore-drafts-api.ts `EXPLORE_REFUSALS`: 400 `{ ok: false, error, reason: "invalid-request" }`)
 * and Insert from the Library (edit-routes/insert-body.ts `INSERT_REFUSALS`: 400 `{ ok: false, error, reason: "invalid-request" }`)
 * and the agent edit (edit-routes/request.ts `EDIT_RUN_REFUSALS`: the same 400, in the route's `parseEditBody` words)
 * and picking a screen draft's take (pick-take-body.ts `PICK_TAKE_REFUSALS`: the same 400, in the route's words)
 * and a frame's states, the proxy's fixtures and sample data ({@link SAME_SCHEMA_REFUSALS}: 400 `{ ok: false, reason:
 * "invalid-request", error: "<command>: <issues>" }`, the words of the routes, which parse with the same schemas).
 */
export const ROUTE_REFUSALS: ReadonlyMap<string, RouteRefusal> = new Map([
  ...HOME_FOLDER_REFUSALS,
  ...RECIPE_REFUSALS,
  ...DRAFTS_LOCATION_REFUSALS,
  ...SELECTION_REFUSALS,
  ...RUN_REFUSALS,
  ...GUEST_REFUSALS,
  ...SCRATCH_IMAGE_REFUSALS,
  ...REPLACE_IMAGE_REFUSALS,
  ...ADD_FONT_REFUSALS,
  ...ADD_ASSET_REFUSALS,
  ...HANDOFF_REFUSALS,
  ...STATIC_HANDOFF_REFUSALS,
  ...SESSION_HANDOFF_REFUSALS,
  ...EXPLORE_REFUSALS,
  ...INSERT_REFUSALS,
  ...EDIT_RUN_REFUSALS,
  ...PICK_TAKE_REFUSALS,
  ...SAME_SCHEMA_REFUSALS,
]);

/**
 * The checked writes whose handlers read an empty (or whitespace-only) body as `{}` (http.ts `readJsonBody` with
 * `empty: {}`: command-routes.ts's project writes, routes/tickets.ts, routes/presence.ts;
 * session-state.ts `readJson` for the session writes). The check judges their
 * empty body as `{}`, so an empty `PUT /api/workspace` is refused like any body without `screens`. A command whose
 * handler starts or stops reading an empty body as `{}` joins or leaves this list in the same change.
 */
export const EMPTY_AS_OBJECT: ReadonlySet<string> = new Set([
  "project.saveSettings",
  "project.saveControls",
  "project.saveWorkspace",
  "handoff.startFromTicket",
  // home-api.ts `jsonBody` reads an empty body as `{}`.
  "project.createHomeFolder",
  "project.updateHomeFolder",
  // routes/recipes.ts and routes/drafts-location.ts read with `readJsonBody(…, { empty: {} })`.
  "project.saveRecipe",
  "project.saveDraftsLocation",
  ...SESSION_WRITES,
  "presence.update",
  // edit-api.ts reads the run cards' bodies as `JSON.parse(raw || "{}")`.
  "runs.approve",
  "runs.reject",
  "runs.answer",
  "runs.resolve",
  "runs.ask",
  // guest-runs.ts reads the envelope as `JSON.parse(raw || "{}")`.
  "runs.guestCommand",
  // routes/scratch-images.ts reads with `readJsonBody(…, { empty: {} })`.
  "canvas.addScratchImage",
  // api.ts `readJson` reads an empty body as `{}`.
  "handoff.variant",
  // routes/static-handoff.ts reads with `readJsonBody(…, { empty: {} })`.
  "handoff.sendStatic",
  // api.ts `readJson` reads an empty body as `{}`.
  "handoff.session",
  // explore-drafts-api.ts reads an empty restore body as nothing, which its reader refuses as it refuses `{}`.
  "canvas.restoreExploreDrafts",
  // data-api.ts reads with `readJsonBody(…, { empty: {} })`.
  dataGenerateCommand.name,
  dataRegenerateCommand.name,
]);

/**
 * The most the check reads into memory for a checked write not on {@link CHECKED_BODY_LIMITS}: the largest limit
 * among the rest of {@link CHECKED_WRITES} (the edit routes' `MAX_BODY`, 1 MiB). A handler with a smaller limit still
 * applies it to the stashed bytes.
 */
export const MAX_CHECKED_BODY = 1024 * 1024;

/**
 * The checked writes whose route reads more than {@link MAX_CHECKED_BODY}: the check reads their body up to the
 * route's own limit, so a body the route takes is never cut short by the check. A guest envelope carries an
 * `/api/edit` body, reference images included (MAX_EDIT_BODY); edit-api.ts reads a run's question and the run cards'
 * verbs (approve, reject, answer, resolve) with the same limit; a Scratch reference image is up to 8 MB in base64;
 * Replace image's upload is up to 2 MB in base64; Add font's local file is up to 5 MB in base64; Add asset's file (up to
 * 2 MB, in base64) is read up to MAX_EDIT_BODY, as is an agent edit's body with its reference images.
 * A checked write whose route reads more than the cap joins this map in the same change. A route with a smaller limit
 * may join it too, so a body over its limit is handed on unjudged and gets the route's own 413 (Send to engineers, the
 * session hand-off).
 */
export const CHECKED_BODY_LIMITS: ReadonlyMap<string, number> = new Map([
  ["runs.guestCommand", MAX_EDIT_BODY],
  ["runs.ask", MAX_EDIT_BODY],
  ["runs.approve", MAX_EDIT_BODY],
  ["runs.reject", MAX_EDIT_BODY],
  ["runs.answer", MAX_EDIT_BODY],
  ["runs.resolve", MAX_EDIT_BODY],
  ["canvas.addScratchImage", SCRATCH_IMAGE_BODY_MAX],
  ["edit.replaceImage", REPLACE_IMAGE_BODY_MAX],
  ["tokens.addFont", ADD_FONT_BODY_MAX],
  ["edit.addAsset", ADD_ASSET_BODY_MAX],
  ["handoff.sendStatic", STATIC_HANDOFF_BODY_MAX],
  ["handoff.session", SESSION_HANDOFF_BODY_MAX],
  ["edit.run", MAX_EDIT_BODY],
]);

/** The query string as the handlers see it: one string per name, the first one given. */
export function queryObject(search: URLSearchParams): Record<string, string> {
  const seen = new Set<string>();
  const first: [string, string][] = [];
  for (const [name, value] of search) {
    if (seen.has(name)) continue;
    seen.add(name);
    first.push([name, value]);
  }
  // fromEntries makes every name an own property, `__proto__` and `constructor` included.
  return Object.fromEntries(first);
}

/** The pathname the handlers match on (server.ts decodes it), or undefined when it does not decode. */
function decodedPath(url: URL): string | undefined {
  try {
    return decodeURIComponent(url.pathname);
  } catch {
    return undefined;
  }
}

/**
 * One line naming what the schema refused, `"name": Too small: …`. A strict schema's unknown keys are not named: they
 * are what was sent (#1572).
 */
export function describeIssues(error: {
  issues: ReadonlyArray<{
    path: readonly PropertyKey[];
    message: string;
    code?: string;
  }>;
}): string {
  return error.issues
    .map((issue) => {
      const message = issue.code === "unrecognized_keys" ? "An unknown key" : issue.message;
      return issue.path.length ? `"${issue.path.map(String).join(".")}": ${message}` : message;
    })
    .join("; ");
}

/**
 * Check one read against the commands. Returns `undefined` when it may proceed (described and valid, or not
 * described), else the refusal to answer with.
 */
export function checkQuery(method: string, url: URL): { command: Command; error: string } | undefined {
  const m = method.toUpperCase();
  if (m !== "GET" && m !== "HEAD") return undefined;
  const path = decodedPath(url);
  if (path === undefined) return undefined;
  const command = findCommand(m, path);
  if (!command) return undefined;
  const query = queryObject(url.searchParams);
  const parsed = command.request.safeParse(query);
  if (parsed.success) return undefined;
  // The handlers read an empty value as no value (`params.get("theme") || null`), so `?theme=` is as good as no
  // theme: the query also passes when it does with its empty values left out.
  const given = Object.entries(query).filter(([, v]) => v !== "");
  if (given.length < Object.keys(query).length && command.request.safeParse(Object.fromEntries(given)).success) return undefined;
  return {
    command,
    error: `${command.name}: invalid query: ${describeIssues(parsed.error)}`,
  };
}

/** The checked write for one request, or undefined when its body is not checked. */
export function checkedWrite(method: string, url: URL, checked: ReadonlySet<string> = CHECKED_WRITES): Command | undefined {
  const m = method.toUpperCase();
  if (m === "GET" || m === "HEAD") return undefined;
  const path = decodedPath(url);
  if (path === undefined) return undefined;
  const command = findCommand(m as HttpMethod, path);
  return command && checked.has(command.name) ? command : undefined;
}

/** The whole body as bytes, or `{ over: true }` once more than `cap` bytes arrive (the rest is drained). */
export function collectBody(req: IncomingMessage, cap: number): Promise<StashedBody> {
  // Read already, by the daemon that passed the request on to a design (designs-api.ts).
  const passed = takeStashedBody(req);
  if (passed) return Promise.resolve(passed);
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on("data", (chunk: Buffer | string) => {
      if (over) return;
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      size += buf.length;
      if (size > cap) {
        over = true;
        chunks.length = 0;
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => resolve(over ? { over: true } : { over: false, bytes: Buffer.concat(chunks, size) }));
    req.on("error", reject);
  });
}

/**
 * Check one write's body. Returns the refusal, or undefined when the handler should judge it: valid, not JSON (the
 * handler gives its own `BAD_JSON_MESSAGE`), over the cap (the handler gives its 413), or empty for a command whose
 * handler refuses an empty body itself. An empty body for a command on `emptyAsObject` is checked as `{}`.
 */
export function checkBody(command: Command, body: StashedBody, emptyAsObject: ReadonlySet<string> = EMPTY_AS_OBJECT): string | undefined {
  if (body.over) return undefined;
  const text = body.bytes.toString("utf8");
  let value: unknown;
  if (!text.trim()) {
    if (!emptyAsObject.has(command.name)) return undefined;
    value = {};
  } else {
    try {
      value = JSON.parse(text);
    } catch {
      return undefined;
    }
  }
  const parsed = command.request.safeParse(value);
  if (parsed.success) return undefined;
  // The routes drop a `route` that isn't a same-origin path rather than refuse the request (edit-routes/request.ts
  // `parseRoute`; protocol's PageRouteSchema says so), so a body that passes without its `route` goes on to the handler.
  if (value && typeof value === "object" && !Array.isArray(value) && Object.hasOwn(value, "route")) {
    const { route: _dropped, ...rest } = value as Record<string, unknown>;
    if (command.request.safeParse(rest).success) return undefined;
  }
  // Never quote the body back (#1572): describeIssues names paths and rules, not the values sent.
  return `${command.name}: invalid request: ${describeIssues(parsed.error)}`;
}

export interface CommandCheckOptions {
  /** The writes whose bodies are checked; {@link CHECKED_WRITES} by default. */
  writes?: ReadonlySet<string>;
  /** The largest body read for the check; {@link MAX_CHECKED_BODY} by default. */
  maxBody?: number;
  /** Per-command limits over `maxBody`; {@link CHECKED_BODY_LIMITS} by default. */
  bodyLimits?: ReadonlyMap<string, number>;
  /** The writes whose empty body is checked as `{}`; {@link EMPTY_AS_OBJECT} by default. */
  emptyAsObject?: ReadonlySet<string>;
  /** The writes that refuse in their route's words; {@link ROUTE_REFUSALS} by default. */
  refusals?: ReadonlyMap<string, RouteRefusal>;
}

/** The body as {@link checkBody} judged it: empty as `{}`, else its JSON (only called for a body it refused). */
function judgedValue(body: StashedBody): unknown {
  if (body.over) return undefined;
  const text = body.bytes.toString("utf8");
  if (!text.trim()) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

const refusal = (error: string): string => JSON.stringify({ ok: false, error, reason: "invalid-request" });

/** The check as a router middleware: a refused read or write is answered `400 { ok: false, error, reason: "invalid-request" }`. */
export function commandCheck(opts: CommandCheckOptions = {}): MiddlewareHandler<NodeEnv> {
  const writes = opts.writes ?? CHECKED_WRITES;
  const maxBody = opts.maxBody ?? MAX_CHECKED_BODY;
  const bodyLimits = opts.bodyLimits ?? CHECKED_BODY_LIMITS;
  const emptyAsObject = opts.emptyAsObject ?? EMPTY_AS_OBJECT;
  const refusals = opts.refusals ?? ROUTE_REFUSALS;
  return async (c, next) => {
    const url = new URL(c.req.url);
    const refused = checkQuery(c.req.method, url);
    if (refused) return c.body(refusal(refused.error), 400, JSON_HEADERS);
    const command = checkedWrite(c.req.method, url, writes);
    if (command) {
      const body = await collectBody(c.env.incoming, bodyLimits.get(command.name) ?? maxBody);
      const error = checkBody(command, body, emptyAsObject);
      if (error) {
        const own = refusals.get(command.name);
        if (!own) return c.body(refusal(error), 400, JSON_HEADERS);
        const reply = own(judgedValue(body));
        // undefined: the route answers this body itself, so it gets the bytes like any other.
        if (reply) return c.body(JSON.stringify(reply.body), reply.status, JSON_HEADERS);
      }
      stashBody(c.env.incoming, body);
    }
    await next();
  };
}
