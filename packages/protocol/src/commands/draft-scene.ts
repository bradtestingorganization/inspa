/**
 * Commands: a draft's drawing (cli `draft-scene-api.ts` over core `draft-scene.ts`, #1150; master doc › E16 › DR-1,
 * DR-7 "Stored", Terms › Draft). The scene is kept in the draft's canvas document, `inspa/canvas.json`: in the draft's
 * own folder for a draft with no repo, on `refs/inspa/explore/<session>` for drawn frames in a repo design, so the
 * working tree stays clean. No `frame` is the canvas-level scene; a `frame` is one draft frame's own scene.
 *
 * Refusals are {@link ErrorReplySchema} with `ok: false`, a plain sentence: 400 for a body that isn't a drawing, a
 * frame id that isn't one or a repo with no design open, 413 for a drawing over 8 MB, 405 for another method, 500
 * when the drawing couldn't be read or saved.
 *
 * Schemas only, no exported types: `@inspa/ui` re-exports this package's types next to its own names (#60).
 */

import { z } from "zod";
import { SceneJsonSchema } from "../scene.js";
import { defineCommand } from "./command.js";

/** Core `FRAME_ID`: the editor's frame id. */
const DraftFrameIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);

/** Where the drawing is kept: the draft's own folder (no repo) or the session's explore ref (a repo design). */
const DraftSceneWhereSchema = z.enum(["folder", "explore"]);

export const readDraftSceneCommand = defineCommand({
  name: "canvas.draftScene",
  group: "canvas",
  method: "GET",
  path: "/api/draft-scene",
  summary:
    "A draft's drawing from its canvas document: the canvas-level scene, or one draft frame's with ?frame=<id>. Null when nothing is drawn yet; a warning when the saved copy couldn't be read and was set aside.",
  request: z.object({ frame: DraftFrameIdSchema.optional() }),
  response: z.object({ scene: SceneJsonSchema.nullable(), where: DraftSceneWhereSchema, warning: z.string().optional() }),
});

export const saveDraftSceneCommand = defineCommand({
  name: "canvas.saveDraftScene",
  group: "canvas",
  method: "PUT",
  path: "/api/draft-scene",
  summary:
    "Save a draft's drawing (the canvas-level scene, or one draft frame's with `frame`) in its canvas document, keeping the rest of the document. A repo design saves it on the explore ref, never in the working tree.",
  request: z.object({ scene: SceneJsonSchema, frame: DraftFrameIdSchema.optional() }),
  response: z.object({ ok: z.literal(true), where: DraftSceneWhereSchema }),
});

/** The draft scene commands, for `COMMANDS`. */
export const draftSceneCommands = [readDraftSceneCommand, saveDraftSceneCommand];
